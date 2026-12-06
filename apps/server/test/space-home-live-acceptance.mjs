import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  chromium,
  expect,
  request,
} from '../../client/e2e/database/api-context.mjs';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');

export async function runSpaceHomeAcceptance({
  api,
  fetchApi,
  actors,
  space,
  sql,
  test,
  baseURL,
  exactSecrets,
  output,
}) {
  const { admin, reader, editor } = actors;
  const otherSpace = await api(admin, '/spaces', 'POST', {
    name: 'Another space',
    slug: 'spacehomeother',
  });
  const create = (title, overrides = {}) =>
    api(admin, '/pages', 'POST', {
      spaceId: space.id,
      title,
      ...overrides,
    });
  const hidden = await create('Hidden finance notes');
  const visible = await create('Approved briefing');
  const visibleSecond = await create('Customer checklist');
  const deleted = await create('Deleted briefing');
  const foreign = await create('Other space page', { spaceId: otherSpace.id });
  const [label] = await api(admin, '/pages/labels/add', 'POST', {
    pageId: visible.id,
    names: ['briefing'],
  });
  for (const page of [visibleSecond, hidden, deleted]) {
    await api(admin, '/pages/labels/add', 'POST', {
      pageId: page.id,
      names: ['briefing'],
    });
  }
  const [foreignLabel] = await api(admin, '/pages/labels/add', 'POST', {
    pageId: foreign.id,
    names: ['briefing'],
  });
  const content = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Start here for team updates and project references.',
          },
        ],
      },
      {
        type: 'pageList',
        attrs: { kind: 'labels', labelIds: [label.id], limit: 5 },
      },
      { type: 'pageList', attrs: { kind: 'recent', limit: 3 } },
    ],
  };
  const source = await create('Operations desk', { format: 'json', content });
  const empty = await create('Empty page list', {
    format: 'json',
    content: {
      type: 'doc',
      content: [
        {
          type: 'pageList',
          attrs: { kind: 'labels', labelIds: [randomUUID()] },
        },
      ],
    },
  });
  const editable = await create('Page list editor', {
    format: 'json',
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Insert a block below.' }],
        },
      ],
    },
  });
  const set = async (pageId) => {
    const response = await fetchApi(
      admin,
      `/spaces/${space.id}/home`,
      'PATCH',
      { pageId },
    );
    const payload = await response.json();
    assert(
      response.ok(),
      `Setting ${pageId ?? 'overview'} returned ${response.status()}: ${JSON.stringify(payload.message)}`,
    );
    return payload.data ?? payload;
  };
  const get = (actor) => api(actor, `/spaces/${space.id}/home`);
  const close = (page, user) =>
    api(admin, `/pages/${page.id}/actions/access/close-user`, 'POST', {
      userId: user.id,
    });
  const readEndpoint = (page) => `/pages/${page.id}/actions/resolve-page-list`;
  const read = (actor, page, config) =>
    api(actor, readEndpoint(page), 'POST', config);
  const labels = (labelIds, limit = 5) => ({ kind: 'labels', labelIds, limit });
  const recent = (limit) => ({ kind: 'recent', labelIds: [], limit });
  const deletePage = (page) =>
    api(admin, '/pages/actions/delete', 'POST', { pageId: page.id });
  await deletePage(deleted);
  await close(hidden, reader);
  await close(hidden, editor);
  await sql`update pages set updated_at='2030-01-03T00:00:00Z' where id=${hidden.id}`;
  await sql`update pages set updated_at='2030-01-02T00:00:00Z' where id in ${sql([visible.id, visibleSecond.id])}`;

  await test('Space start settings keep an empty default and validate permissions, scope and active pages', async () => {
    assert.deepEqual(await get(reader), { page: null });
    assert.equal(
      (await fetchApi(reader, `/spaces/${otherSpace.id}/home`)).status(),
      404,
    );
    assert.equal(
      (
        await fetchApi(reader, `/spaces/${space.id}/home`, 'PATCH', {
          pageId: source.id,
        })
      ).status(),
      403,
    );
    assert.equal(
      (await fetchApi(admin, `/spaces/${space.id}/home`, 'PATCH', {})).status(),
      400,
    );
    const database = await api(admin, '/databases', 'POST', {
      spaceId: space.id,
      name: 'Database landing page',
    });
    const template = await create('Reusable template');
    await sql`update pages set template_kind='regular' where id=${template.id}`;
    for (const page of [foreign, deleted, template, { id: database.pageId }]) {
      assert.equal(
        (
          await fetchApi(admin, `/spaces/${space.id}/home`, 'PATCH', {
            pageId: page.id,
          })
        ).status(),
        400,
      );
    }
    const browse = `/spaces/${space.id}/home/candidates?query=`;
    assert.equal((await fetchApi(reader, browse)).status(), 403);
    assert.deepEqual(
      (await api(admin, browse + 'Operations')).map((page) => page.id),
      [source.id],
    );
    assert.equal((await set(hidden.id)).page.id, hidden.id);
    assert.deepEqual(await get(reader), { page: null });
    assert(
      !JSON.stringify(await api(reader, `/spaces/${space.id}`)).includes(
        hidden.id,
      ),
    );
    assert.equal((await set(source.id)).page.id, source.id);
    assert.equal((await get(reader)).page.id, source.id);
    const moved = await create('Moving start page');
    await set(moved.id);
    await api(admin, '/pages/move-to-space', 'POST', {
      pageId: moved.id,
      spaceId: otherSpace.id,
    });
    assert.deepEqual(await get(reader), { page: null });
    const disposable = await create('Disposable start page');
    await set(disposable.id);
    await deletePage(disposable);
    assert.deepEqual(await get(reader), { page: null });
    assert.deepEqual(await set(null), { page: null });
  });

  await test('Dynamic lists filter before the limit and derive scope from an authorized source page', async () => {
    const expected = [visible.id, visibleSecond.id].sort();
    const readerLabels = await read(reader, source, labels([label.id]));
    assert.deepEqual(
      readerLabels.pages.map((page) => page.id),
      expected,
    );
    assert.deepEqual(readerLabels.selectedLabels, []);
    assert.deepEqual(
      (await read(editor, source, labels([label.id, foreignLabel.id])))
        .selectedLabels,
      [{ id: label.id, name: 'briefing' }],
    );
    assert.deepEqual(
      (await read(reader, source, recent(1))).pages.map((page) => page.id),
      expected.slice(0, 1),
    );
    assert.deepEqual(
      (await read(admin, source, recent(1))).pages.map((page) => page.id),
      [hidden.id],
    );
    assert.deepEqual(
      (await read(reader, source, labels([foreignLabel.id]))).pages,
      [],
    );
    assert.deepEqual((await read(reader, source, labels([]))).pages, []);
    assert.deepEqual(
      (await read(reader, source, labels([label.id, label.id]))).pages.map(
        (page) => page.id,
      ),
      expected,
    );
    assert.equal(
      (
        await fetchApi(reader, readEndpoint(hidden), 'POST', recent(5))
      ).status(),
      403,
    );
    assert.equal(
      (
        await fetchApi(reader, readEndpoint(source), 'POST', recent(21))
      ).status(),
      400,
    );
    assert.deepEqual(
      Object.keys((await read(reader, source, recent(1))).pages[0]).sort(),
      ['id', 'slugId', 'title'],
    );
  });

  const share = await api(admin, '/shares/actions/create', 'POST', {
    pageId: source.id,
    includeSubPages: false,
    searchIndexing: false,
  });

  await test('Public shares, exports and RAG omit dynamic targets and label configuration', async () => {
    const publicActor = {
      api: await request.newContext({
        baseURL,
        extraHTTPHeaders: { Origin: baseURL },
      }),
    };
    try {
      const shared = await api(
        publicActor,
        `/shares/page-info?shareId=${share.id}`,
      );
      const blocks = shared.page.content.content.filter(
        (node) => node.type === 'pageList',
      );
      assert.deepEqual(
        blocks.map((node) => node.attrs.kind),
        ['labels', 'recent'],
      );
      assert(blocks.every((node) => Object.keys(node.attrs).join() === 'kind'));
      assert(
        [401, 403].includes(
          (
            await fetchApi(publicActor, readEndpoint(source), 'POST', recent(5))
          ).status(),
        ),
      );
    } finally {
      await publicActor.api.dispose();
    }
    const check = (text) => {
      assert(text.includes('Dynamic page list'));
      for (const forbidden of [
        hidden.title,
        visible.title,
        visibleSecond.title,
        hidden.id,
        label.id,
      ]) {
        assert(
          !text.includes(forbidden),
          'Snapshot exposed a dynamic target or its selection rule',
        );
      }
    };
    for (const [format, extension] of [
      ['markdown', '.md'],
      ['html', '.html'],
      ['docmost', 'docmost-data.json'],
      ['docx', '.docx'],
    ]) {
      const response = await fetchApi(admin, '/pages/actions/export', 'POST', {
        pageId: source.id,
        format,
        includeChildren: false,
        includeAttachments: false,
      });
      assert.equal(response.status(), 200);
      const zip = await JSZip.loadAsync(await response.body());
      const entry = Object.values(zip.files).find(
        (file) => !file.dir && file.name.endsWith(extension),
      );
      assert(entry, `Missing ${format} export`);
      const text =
        format === 'docx'
          ? await (await JSZip.loadAsync(await entry.async('nodebuffer')))
              .file('word/document.xml')
              .async('string')
          : await entry.async('string');
      check(text);
      await writeFile(
        path.join(output, `space-home-export-${format}.txt`),
        text,
      );
    }
    const pdf = await fetchApi(admin, '/pages/actions/export', 'POST', {
      pageId: source.id,
      format: 'pdf',
      includeChildren: false,
      includeAttachments: false,
    });
    assert.equal(pdf.status(), 200);
    const pdfZip = await JSZip.loadAsync(await pdf.body());
    const pdfEntry = Object.values(pdfZip.files).find(
      (file) => !file.dir && file.name.endsWith('.pdf'),
    );
    assert(pdfEntry, 'Missing PDF export');
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdfTask = getDocument({
      data: await pdfEntry.async('uint8array'),
      useSystemFonts: true,
    });
    try {
      const document = await pdfTask.promise;
      const text = [];
      for (let index = 1; index <= document.numPages; index++) {
        const page = await document.getPage(index);
        const content = await page.getTextContent();
        text.push(...content.items.map((item) => item.str ?? ''));
      }
      check(text.join(' '));
      await writeFile(
        path.join(output, 'space-home-export-pdf.txt'),
        text.join('\n'),
      );
    } finally {
      await pdfTask.destroy();
    }
    const key = await api(admin, '/api-keys/create', 'POST', {
      name: 'Synthetic space home RAG',
      spaceId: space.id,
      keyType: 'rag',
    });
    exactSecrets.add(key.token);
    const response = await fetch(
      `${baseURL}/api/rag/pages/${source.id}?includeContent=true`,
      {
        headers: { Authorization: `Bearer ${key.token}` },
      },
    );
    assert.equal(response.status, 200);
    const text = await response.text();
    check(text);
    await writeFile(path.join(output, 'space-home-rag.json'), text);
  });

  await runSpaceHomeBrowser({
    api,
    actors,
    baseURL,
    close,
    editable,
    empty,
    get,
    label,
    output,
    read,
    recent,
    set,
    share,
    source,
    space,
    test,
    visible,
  });
}

async function runSpaceHomeBrowser({
  api,
  actors,
  baseURL,
  close,
  editable,
  empty,
  get,
  label,
  output,
  read,
  recent,
  set,
  share,
  source,
  space,
  test,
  visible,
}) {
  const browser = await chromium.launch();
  const spacePath = `/s/${space.slug}`;
  const settingsPath = `/settings/spaces/${space.slug}/general`;
  const pagePath = (page) => `${spacePath}/p/${page.slugId}`;
  const startLabel = 'Space start page';
  const byLabels = 'Pages by label';
  const recentlyUpdated = 'Recently updated pages';
  const open = async (actor, theme, mobile) => {
    const context = await browser.newContext({
      baseURL,
      locale: 'en-US',
      colorScheme: theme,
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      isMobile: mobile,
      hasTouch: mobile,
      ...(actor ? { storageState: await actor.api.storageState() } : {}),
    });
    await context.addInitScript(
      (value) => localStorage.setItem('mantine-color-scheme-value', value),
      theme,
    );
    return context;
  };
  const shot = (page, kind, theme, mobile) =>
    page.screenshot({
      path: path.join(
        output,
        `space-home-${kind}-${theme}-${mobile ? 'mobile' : 'desktop'}.png`,
      ),
      animations: 'disabled',
      fullPage: true,
    });
  try {
    await test('A keyboard user selects and saves the start page in the real settings UI', async () => {
      const context = await open(actors.admin, 'light', false);
      try {
        const page = await context.newPage();
        await page.goto(settingsPath);
        const input = page.getByRole('textbox', { name: startLabel });
        await input.click();
        await input.fill('Operations');
        await expect(
          page.getByRole('option', { name: source.title, exact: true }),
        ).toBeVisible();
        await input.press('ArrowDown');
        await input.press('Enter');
        await expect(input).toHaveValue(source.title);
        await page
          .getByRole('form', { name: startLabel })
          .getByRole('button', { name: 'Save', exact: true })
          .press('Enter');
        await expect
          .poll(async () => (await get(actors.reader)).page?.id)
          .toBe(source.id);
      } finally {
        await context.close();
      }
    });

    await test('Chromium renders settings, populated lists and empty lists in both themes and viewport sizes', async () => {
      for (const theme of ['light', 'dark']) {
        for (const mobile of [false, true]) {
          const settings = await open(actors.admin, theme, mobile);
          const viewing = await open(actors.reader, theme, mobile);
          try {
            const settingsPage = await settings.newPage();
            await settingsPage.goto(settingsPath);
            await expect(
              settingsPage.getByRole('textbox', { name: startLabel }),
            ).toHaveValue(source.title);
            await expect(settingsPage.locator('html')).toHaveAttribute(
              'data-mantine-color-scheme',
              theme,
            );
            await settingsPage
              .getByRole('textbox', { name: startLabel })
              .scrollIntoViewIfNeeded();
            await shot(settingsPage, 'settings', theme, mobile);
            await settingsPage.goto(pagePath(source));
            await settingsPage
              .getByRole('region', { name: byLabels, exact: true })
              .getByRole('button', { name: 'Configure page list' })
              .click();
            await expect(
              settingsPage.getByRole('dialog', { name: 'Configure page list' }),
            ).toContainText('briefing');
            await shot(settingsPage, 'block-settings', theme, mobile);
            const page = await viewing.newPage();
            await page.goto(spacePath);
            await expect(page).toHaveURL(
              new RegExp(`/p/[^/]*${source.slugId}$`),
            );
            const labelled = page.getByRole('region', {
              name: byLabels,
              exact: true,
            });
            await expect(
              labelled.getByRole('link', { name: visible.title, exact: true }),
            ).toBeVisible();
            await expect(
              page
                .getByRole('region', { name: recentlyUpdated, exact: true })
                .getByRole('link')
                .first(),
            ).toBeVisible();
            await expect(
              labelled.getByRole('link', { name: 'Hidden finance notes' }),
            ).toHaveCount(0);
            await expect(
              page.getByRole('button', { name: 'Configure page list' }),
            ).toHaveCount(0);
            await shot(page, 'blocks', theme, mobile);
            await page.goto(pagePath(empty));
            await expect(page.getByText('No pages to show.')).toBeVisible();
            await shot(page, 'empty', theme, mobile);
          } finally {
            await Promise.all([settings.close(), viewing.close()]);
          }
        }
      }
    });

    await test('Public page renders inert lists and sends no private list requests', async () => {
      const context = await open(null, 'light', false);
      try {
        const page = await context.newPage();
        const lookups = [];
        page.on('request', (req) => {
          if (req.url().includes('resolve-page-list')) lookups.push(req.url());
        });
        await page.goto(`/share/${share.id}/p/${source.slugId}`);
        await expect(
          page.getByText('This list is available in the space.'),
        ).toHaveCount(2);
        await expect(
          page.getByText(visible.title, { exact: true }),
        ).toHaveCount(0);
        assert.deepEqual(lookups, []);
        await shot(page, 'public', 'light', false);
      } finally {
        await context.close();
      }
    });

    await test('Editors insert and configure page lists through the slash menu and save collaborative attributes', async () => {
      const context = await open(actors.editor, 'dark', false);
      try {
        const page = await context.newPage();
        await page.goto(pagePath(editable));
        await page
          .getByTestId('page-state-segmented-control')
          .locator('label')
          .filter({ hasText: /^Edit$/ })
          .click();
        const body = page.getByRole('textbox', { name: 'Editor', exact: true });
        await expect(body).toHaveAttribute('contenteditable', 'true');
        await body.locator(':scope > p').last().click();
        await expect(body).toBeFocused();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('/bylabel');
        await expect(
          page
            .locator('#slash-command')
            .getByRole('button', { name: /^Pages by label/ }),
        ).toBeVisible();
        await page.keyboard.press('Enter');
        const block = page.getByRole('region', { name: byLabels, exact: true });
        await block
          .getByRole('button', { name: 'Configure page list' })
          .click();
        const dialog = page.getByRole('dialog', {
          name: 'Configure page list',
        });
        const labelInput = dialog.getByRole('textbox', { name: 'Labels' });
        const labelSearch = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/labels' &&
            response.request().postDataJSON()?.query === 'briefing',
        );
        await labelInput.fill('briefing');
        const labelResponse = await labelSearch;
        assert(
          labelResponse.ok(),
          `Label search failed with ${labelResponse.status()}`,
        );
        const labelOption = dialog.getByRole('option', {
          name: 'briefing',
          exact: true,
        });
        await expect(labelOption).toBeVisible();
        await labelOption.click();
        await dialog.getByLabel('Maximum pages').fill('1');
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(block.getByRole('link')).toHaveCount(1);
        await page.close();
        await expect
          .poll(
            async () => {
              const saved = await api(
                actors.editor,
                `/pages/info?pageId=${editable.id}`,
              );
              return saved.content?.content?.find(
                (node) => node.type === 'pageList',
              )?.attrs;
            },
            { timeout: 15_000 },
          )
          .toMatchObject({ kind: 'labels', labelIds: [label.id], limit: 1 });

        const recentPage = await context.newPage();
        await recentPage.goto(pagePath(source));
        await recentPage
          .getByTestId('page-state-segmented-control')
          .locator('label')
          .filter({ hasText: /^Edit$/ })
          .click();
        const recentBlock = recentPage.getByRole('region', {
          name: recentlyUpdated,
          exact: true,
        });
        await recentBlock
          .getByRole('button', { name: 'Configure page list' })
          .click();
        const recentSettings = recentPage.getByRole('dialog', {
          name: 'Configure page list',
        });
        await recentSettings.getByLabel('Maximum pages').fill('2');
        await recentSettings
          .getByRole('button', { name: 'Save', exact: true })
          .click();
        await expect(recentBlock.getByRole('link')).toHaveCount(2);
        await recentPage.close();
        await expect
          .poll(
            async () => {
              const saved = await api(
                actors.editor,
                `/pages/info?pageId=${source.id}`,
              );
              return saved.content?.content?.find(
                (node) =>
                  node.type === 'pageList' && node.attrs?.kind === 'recent',
              )?.attrs?.limit;
            },
            { timeout: 15_000 },
          )
          .toBe(2);
      } finally {
        await context.close();
      }
    });

    await test('Revocation removes live results and falls back to the overview in both themes and viewport sizes', async () => {
      await close(visible, actors.reader);
      assert(
        !(await read(actors.reader, source, recent(20))).pages.some(
          (page) => page.id === visible.id,
        ),
      );
      await close(source, actors.reader);
      assert.deepEqual(await get(actors.reader), { page: null });
      for (const theme of ['light', 'dark']) {
        for (const mobile of [false, true]) {
          const context = await open(actors.reader, theme, mobile);
          try {
            const page = await context.newPage();
            await page.goto(spacePath);
            await expect(
              page.getByRole('heading', { name: space.name, exact: true }),
            ).toBeVisible();
            await expect(
              page.getByRole('tab', { name: 'Recently updated', exact: true }),
            ).toBeVisible();
            await expect(page).toHaveURL(new RegExp(`${spacePath}$`));
            await expect(
              page.getByText(source.title, { exact: true }),
            ).toHaveCount(0);
            await shot(page, 'no-access', theme, mobile);
          } finally {
            await context.close();
          }
        }
      }
      await set(null);
    });
  } finally {
    await browser.close();
  }
}
