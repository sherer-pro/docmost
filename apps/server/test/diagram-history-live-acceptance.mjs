import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect } from '../../client/e2e/database/api-context.mjs';

const require = createRequire(import.meta.url);
const documentOf = (...content) => ({ type: 'doc', content });
const drawioModel = (label) =>
  '<mxfile><diagram id="a" name="Обзор"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  '<mxCell id="2" value="' +
  label +
  '" vertex="1" parent="1"><mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell>' +
  '</root></mxGraphModel></diagram><diagram id="b" name="Согласование"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

async function fixtureDrawio(page) {
  await page.route(
    (url) =>
      url.searchParams.get('proto') === 'json' &&
      url.searchParams.get('embed') === '1',
    (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body:
          '<button disabled>Save and Exit</button><script>' +
          'const button = document.querySelector("button");' +
          'const buildModel = ' +
          drawioModel.toString() +
          ';' +
          'const send = (payload) => parent.postMessage(JSON.stringify(payload), "*");' +
          'const model = () => buildModel(button.dataset.label || "Обзор");' +
          'const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(\'"\', "&quot;");' +
          'window.addEventListener("message", (event) => {' +
          '  if (event.source !== parent) return;' +
          '  const message = JSON.parse(event.data);' +
          '  if (message.action === "load") { button.disabled = false; send({ event: "load" }); }' +
          '  if (message.action !== "export" || message.format !== "xmlsvg") return;' +
          '  const svg = \'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="150" viewBox="0 0 320 150" content="\' + escape(model()) + \'"><rect x="10" y="10" width="300" height="130" rx="12" fill="#dbeafe" stroke="#1d4ed8"/><text x="160" y="83" text-anchor="middle" font-size="26" fill="#1e3a8a">\' + escape(button.dataset.label) + \'</text></svg>\';' +
          '  send({ event: "export", data: svg, message });' +
          '});' +
          'button.onclick = () => send({ event: "save", xml: model(), exit: true });' +
          'send({ event: "init" });</script>',
      }),
  );
}

async function editAndSave(page, type, label, index) {
  const image = page.getByRole('img', { name: label, exact: true });
  if (await image.count()) {
    await image.evaluate((img) =>
      img.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }),
      ),
    );
  } else {
    await page
      .getByText(
        'Double-click to edit ' +
          (type === 'drawio' ? 'Draw.io' : 'Excalidraw') +
          ' diagram',
        { exact: true },
      )
      .dblclick();
  }
  if (type === 'drawio') {
    const save = page
      .frameLocator('iframe.diagrams-iframe')
      .getByRole('button', { name: 'Save and Exit' });
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await save.evaluate(
      (button, value) => (button.dataset.label = value),
      ['Вход', 'Согласование', 'Копия'][index],
    );
    await save.click();
    await expect(page.locator('iframe.diagrams-iframe')).toHaveCount(0, {
      timeout: 20_000,
    });
  } else {
    const canvas = page.locator('.excalidraw canvas.interactive');
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    const shape = index === 1 ? 'ellipse' : 'rectangle';
    const tool = page.locator('label.ToolIcon').filter({
      has: page.locator(
        `input[name="editor-current-shape"][data-testid="toolbar-${shape}"]`,
      ),
    });
    await tool.click();
    await expect(tool.locator('input')).toBeChecked();
    const area = await canvas.boundingBox();
    await page.mouse.move(
      area.x + area.width * (index === 0 ? 0.32 : 0.58),
      area.y + area.height * 0.36,
    );
    await page.mouse.down();
    await page.mouse.move(
      area.x + area.width * (index === 0 ? 0.49 : 0.75),
      area.y + area.height * 0.58,
      { steps: 12 },
    );
    await page.mouse.up();
    await page
      .getByRole('button', { name: 'Save & Exit', exact: true })
      .click();
    await expect(canvas).toHaveCount(0, { timeout: 20_000 });
  }
}

export async function runDiagramHistoryAcceptance({
  api,
  fetchApi,
  actors,
  space,
  workspaceId,
  sql,
  test,
  baseURL,
  output,
}) {
  const { admin, editor, reader } = actors;
  const browser = await chromium.launch();
  const writerBrowser = await browser.newContext({
    baseURL,
    storageState: await editor.api.storageState(),
    locale: 'en-US',
    viewport: { width: 1360, height: 900 },
  });
  const readerBrowser = await browser.newContext({
    baseURL,
    storageState: await reader.api.storageState(),
    locale: 'en-US',
  });
  const retentionInputs = [];
  const content = async (id) =>
    (await api(editor, '/pages/info?pageId=' + id)).content;
  const putContent = (id, model) =>
    api(editor, '/pages/actions/update', 'POST', {
      pageId: id,
      operation: 'replace',
      format: 'json',
      content: model,
    });
  const browserUrl = (page) => '/s/' + space.slug + '/p/' + page.slugId;
  const raw = async (actor, version) => {
    const response = await fetchApi(actor, version.src.replace(/^\/api/, ''));
    assert(
      response.ok(),
      'Version file could not be read: ' + response.status(),
    );
    return response.body();
  };
  try {
    for (const type of ['drawio', 'excalidraw']) {
      await test(
        type +
          ' editor saves, compares, restores and forks a copy with real files',
        async () => {
          const name = type === 'drawio' ? 'Draw.io' : 'Excalidraw';
          const title = 'Versioned ' + name;
          const fileName = 'diagram.' + type + '.svg';
          const nodeId = randomUUID();
          const pageRecord = await api(editor, '/pages', 'POST', {
            spaceId: space.id,
            title,
          });
          const { id } = pageRecord;
          const firstAttrs = {
            id: nodeId,
            title,
            width: '72%',
            align: 'left',
            widthMode: 'normal',
          };
          await putContent(
            id,
            documentOf({ type: 'paragraph' }, { type, attrs: firstAttrs }),
          );
          const me = await api(editor, '/users/me');
          await api(editor, '/users/update', 'POST', {
            pageEditModeByPageId: {
              ...me.user.settings?.preferences?.pageEditModeByPageId,
              [id]: 'edit',
            },
          });
          const versionsPath =
            '/pages/' + id + '/diagrams/' + nodeId + '/versions';
          const list = (actor = editor, endpoint = versionsPath) =>
            api(actor, endpoint);
          const writerPage = await writerBrowser.newPage();
          const readerPage = await readerBrowser.newPage();
          try {
            if (type === 'drawio') await fixtureDrawio(writerPage);
            await writerPage.goto(browserUrl(pageRecord));
            await expect(
              writerPage.locator('.tiptap[contenteditable=true]').last(),
            ).toBeVisible({ timeout: 25_000 });
            await editAndSave(writerPage, type, title, 0);
            const first = await list();
            assert.equal(first.versions.length, 1);
            assert.equal(first.versions[0].author, 'QA Editor');
            assert(!Number.isNaN(Date.parse(first.versions[0].createdAt)));
            const firstFile = await raw(editor, first.versions[0]);
            await writeFile(
              path.join(output, type + '-original.svg'),
              firstFile,
            );

            await editAndSave(writerPage, type, title, 1);
            const second = await list();
            assert.equal(second.versions.length, 2);
            assert.notEqual(second.currentId, first.currentId);
            const secondFile = await raw(editor, second.versions[0]);
            assert(
              !secondFile.equals(firstFile),
              'The renderer did not save changed bytes',
            );
            if (type === 'drawio') {
              assert(
                firstFile.toString().includes('Обзор') &&
                  firstFile.toString().includes('Согласование'),
              );
              assert(firstFile.toString().includes('Вход'));
            } else {
              assert(
                firstFile
                  .toString()
                  .includes('application/vnd.excalidraw+json'),
              );
            }
            await writeFile(
              path.join(output, type + '-second.svg'),
              secondFile,
            );

            const historyButton = writerPage
              .getByRole('button', { name: 'Diagram version history' })
              .first();
            await historyButton.click();
            const dialog = writerPage.getByRole('dialog', {
              name: 'Diagram version history',
            });
            await expect(
              dialog.getByRole('img', { name: 'Selected version' }),
            ).toBeVisible();
            for (const preview of ['Current version', 'Selected version']) {
              await dialog
                .locator(`img[alt="${preview}"]`)
                .evaluate((image) => image.decode());
            }
            await dialog
              .getByRole('textbox', { name: 'Diagram version' })
              .click();
            await expect(dialog.getByRole('option')).toHaveCount(2);
            await writerPage.screenshot({
              path: path.join(output, type + '-01-selection.png'),
            });
            await dialog.getByRole('option').nth(1).click();
            await writerPage.screenshot({
              path: path.join(output, type + '-02-comparison.png'),
            });
            const downloadPromise = writerPage.waitForEvent('download');
            await dialog.getByRole('link', { name: 'Download' }).click();
            const downloaded = await downloadPromise;
            const downloadPath = path.join(output, type + '-downloaded.svg');
            await downloaded.saveAs(downloadPath);
            assert.deepEqual(await readFile(downloadPath), firstFile);

            await readerPage.goto(browserUrl(pageRecord));
            await readerPage
              .getByRole('button', { name: 'Diagram version history' })
              .first()
              .click();
            const readerDialog = readerPage.getByRole('dialog', {
              name: 'Diagram version history',
            });
            await expect(
              readerDialog.getByRole('img', { name: 'Selected version' }),
            ).toBeVisible();
            await expect(
              readerDialog.getByRole('button', { name: 'Restore version' }),
            ).toHaveCount(0);
            const readerHistory = await list(reader);
            assert.equal(readerHistory.canWrite, false);
            assert.deepEqual(
              await raw(
                reader,
                readerHistory.versions.find(
                  (item) => item.id === first.currentId,
                ),
              ),
              firstFile,
            );
            const restoreBody = {
              type,
              versionId: first.currentId,
              baseAttachmentId: second.currentId,
            };
            const forbidden = await fetchApi(
              reader,
              versionsPath + '/restore',
              'POST',
              restoreBody,
            );
            assert.equal(forbidden.status(), 403);
            const forbiddenSave = await fetchApi(
              reader,
              versionsPath +
                '/save?type=' +
                type +
                '&baseAttachmentId=' +
                second.currentId,
              'POST',
              undefined,
              {
                multipart: {
                  file: {
                    name: fileName,
                    mimeType: 'image/svg+xml',
                    buffer: firstFile,
                  },
                },
              },
            );
            assert.equal(forbiddenSave.status(), 403);

            await dialog
              .getByRole('button', { name: 'Restore version' })
              .click();
            await expect(
              dialog.getByText('Restore this diagram as a new version?'),
            ).toBeVisible();
            await writerPage.screenshot({
              path: path.join(output, type + '-03-restore.png'),
            });
            await dialog
              .getByRole('button', { name: 'Restore version' })
              .click();
            await expect(dialog).toHaveCount(0);
            const restored = await list();
            assert.equal(restored.versions.length, 3);
            assert.notEqual(restored.currentId, first.currentId);
            const restoredFile = await raw(reader, restored.versions[0]);
            assert.deepEqual(restoredFile, firstFile);
            assert.deepEqual(await raw(editor, second.versions[0]), secondFile);
            await writeFile(
              path.join(output, type + '-restored.svg'),
              restoredFile,
            );

            const exported = await fetchApi(
              admin,
              '/pages/actions/export',
              'POST',
              {
                pageId: id,
                format: 'html',
                includeChildren: false,
                includeAttachments: true,
              },
            );
            assert.equal(exported.status(), 200);
            const archive = await exported.body();
            const zip = await require('jszip').loadAsync(archive);
            const exportedDiagram = zip.file(
              `files/${restored.currentId}/${fileName}`,
            );
            assert(exportedDiagram);
            assert.deepEqual(
              await exportedDiagram.async('nodebuffer'),
              firstFile,
            );
            assert.equal(
              zip.file(`files/${second.currentId}/${fileName}`),
              null,
            );
            await writeFile(
              path.join(output, type + '-restored-export.zip'),
              archive,
            );

            const [original] = (await content(id)).content.filter(
              (node) => node.type === type,
            );
            assert.equal(original.attrs.id, nodeId);
            assert.equal(original.attrs.title, title);
            assert.equal(original.attrs.width, '72%');
            assert.equal(original.attrs.align, 'left');

            const copyId = randomUUID();
            const copyTitle = 'Copy of ' + title;
            const copy = {
              type,
              attrs: { ...original.attrs, id: copyId, title: copyTitle },
            };
            await putContent(
              id,
              documentOf({ type: 'paragraph' }, original, copy),
            );
            await expect(
              writerPage.getByRole('img', { name: copyTitle }),
            ).toBeVisible({ timeout: 20_000 });
            await editAndSave(writerPage, type, copyTitle, 2);
            const copyHistoryPath =
              '/pages/' + id + '/diagrams/' + copyId + '/versions';
            const copyHistory = await list(editor, copyHistoryPath);
            assert.equal(copyHistory.versions.length, 2);
            assert.notEqual(copyHistory.currentId, restored.currentId);
            assert.equal(copyHistory.versions[1].id, restored.currentId);
            assert.equal((await list()).currentId, restored.currentId);
            assert.equal((await list()).versions.length, 3);
            assert.deepEqual(
              await raw(editor, restored.versions[0]),
              firstFile,
            );

            const parallel = await Promise.all(
              [0, 1].map(() =>
                fetchApi(editor, versionsPath + '/restore', 'POST', {
                  type,
                  versionId: second.currentId,
                  baseAttachmentId: restored.currentId,
                }),
              ),
            );
            assert.deepEqual(
              parallel.map((response) => response.status()).sort(),
              [200, 409],
            );
            assert.equal((await list()).versions.length, 4);

            const replacement = await fetchApi(
              editor,
              '/attachments/actions/upload-file?pageId=' + id,
              'POST',
              undefined,
              {
                multipart: {
                  pageId: id,
                  attachmentId: first.currentId,
                  file: {
                    name: fileName,
                    mimeType: 'image/svg+xml',
                    buffer: secondFile,
                  },
                },
              },
            );
            assert.equal(replacement.status(), 409);
            assert.deepEqual(await raw(editor, first.versions[0]), firstFile);

            retentionInputs.push({
              pageRecord,
              type,
              original,
              firstId: first.currentId,
              secondId: second.currentId,
              copyFile: copyHistory.currentId,
            });
          } catch (error) {
            await writerPage
              .screenshot({ path: path.join(output, type + '-failure.png') })
              .catch(() => undefined);
            throw error;
          } finally {
            await writerPage.close();
            await readerPage.close();
          }
        },
      );
    }
    const visualFailures = await testRussianDiagramHistory({
      api,
      editor,
      browser,
      browserUrl,
      baseURL,
      output,
      test,
      diagrams: retentionInputs,
    });
    await test('A legacy Draw.io file survives save and restoration in an independent page copy', async () => {
      const source = await api(editor, '/pages', 'POST', {
        spaceId: space.id,
        title: 'Legacy diagram source',
      });
      const copy = await api(editor, '/pages', 'POST', {
        spaceId: space.id,
        title: 'Legacy diagram copy',
      });
      const model = Buffer.from(drawioModel('Исходная схема'));
      const legacy = await api(
        editor,
        '/attachments/actions/upload-file?pageId=' + source.id,
        'POST',
        undefined,
        {
          multipart: {
            pageId: source.id,
            file: {
              name: 'legacy.drawio',
              mimeType: 'application/xml',
              buffer: model,
            },
          },
        },
      );
      const attrs = {
        id: randomUUID(),
        attachmentId: legacy.id,
        src: '/api/attachments/files/' + legacy.id + '/legacy.drawio',
      };
      await putContent(source.id, documentOf({ type: 'drawio', attrs }));
      const copyAttrs = { ...attrs, id: randomUUID() };
      await putContent(
        copy.id,
        documentOf({ type: 'drawio', attrs: copyAttrs }),
      );
      const copyVersions =
        '/pages/' + copy.id + '/diagrams/' + copyAttrs.id + '/versions';
      const svg = await readFile(path.join(output, 'drawio-original.svg'));
      await api(
        editor,
        copyVersions + '/save?type=drawio&baseAttachmentId=' + legacy.id,
        'POST',
        undefined,
        {
          multipart: {
            file: {
              name: 'diagram.drawio.svg',
              mimeType: 'image/svg+xml',
              buffer: svg,
            },
          },
        },
      );
      const copyHistory = await api(editor, copyVersions);
      const baseline = copyHistory.versions[1];
      assert.equal(copyHistory.versions.length, 2);
      assert.notEqual(baseline.id, legacy.id);
      assert.deepEqual(await raw(editor, baseline), model);
      assert.equal(
        (await content(source.id)).content[0].attrs.attachmentId,
        legacy.id,
      );
      const restored = await api(editor, copyVersions + '/restore', 'POST', {
        type: 'drawio',
        versionId: baseline.id,
        baseAttachmentId: copyHistory.currentId,
      });
      const restoredVersions = await api(editor, copyVersions);
      assert.equal(restoredVersions.currentId, restored.attachmentId);
      assert.match(restoredVersions.versions[0].fileName, /\.drawio$/);
      assert.deepEqual(await raw(reader, restoredVersions.versions[0]), model);
    });
    await test('Diagram retention protects active and saved files and skips a full batch from a trashed space', () =>
      testRetention({
        api,
        admin,
        sql,
        workspaceId,
        space,
        editor,
        content,
        output,
        input: retentionInputs[0],
      }));
    await test('Diagram restore rechecks an ordinary editor’s current write access', async () => {
      const { pageRecord, type, firstId, original } = retentionInputs[1];
      const base =
        '/pages/' +
        pageRecord.id +
        '/diagrams/' +
        original.attrs.id +
        '/versions';
      const history = await api(editor, base);
      await api(
        admin,
        '/pages/' + pageRecord.id + '/actions/access/grant-user',
        'POST',
        { userId: editor.id, role: 'reader' },
      );
      const response = await fetchApi(editor, base + '/restore', 'POST', {
        type,
        versionId: firstId,
        baseAttachmentId: history.currentId,
      });
      assert.equal(response.status(), 403);
      assert.equal((await api(editor, base)).currentId, history.currentId);
    });
    await test('Space trash hides diagram history, restores current access and purges every version through the outbox', () =>
      testDiagramSpaceTrash({
        api,
        fetchApi,
        actors,
        sql,
        workspaceId,
        output,
        putContent,
        raw,
      }));
    if (visualFailures.length) throw new Error(visualFailures.join('\n'));
  } finally {
    await browser.close();
  }
}

async function testRussianDiagramHistory({
  api,
  editor,
  browser,
  browserUrl,
  baseURL,
  output,
  test,
  diagrams,
}) {
  const { user } = await api(editor, '/users/me');
  const storageState = await editor.api.storageState();
  const failures = [];
  await api(editor, '/users/update', 'POST', { locale: 'ru-RU' });
  try {
    for (const theme of ['light', 'dark']) {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        const context = await browser.newContext({
          baseURL,
          storageState,
          viewport,
          locale: 'ru-RU',
          colorScheme: theme,
        });
        try {
          await context.addInitScript(
            (value) =>
              localStorage.setItem('mantine-color-scheme-value', value),
            theme,
          );
          for (const { type, pageRecord, original, firstId } of diagrams) {
            const dimensions = `${viewport.width}x${viewport.height}`;
            const prefix = `${type}-history-ru-${theme}-${dimensions}`;
            try {
              await test(`${type} Russian diagram comparison is keyboard-accessible in ${theme} at ${dimensions}`, async () => {
                const page = await context.newPage();
                try {
                  const history = await api(
                    editor,
                    `/pages/${pageRecord.id}/diagrams/${original.attrs.id}/versions`,
                  );
                  const currentIndex = history.versions.findIndex(
                    ({ id }) => id === history.currentId,
                  );
                  const previousIndex = history.versions.findIndex(
                    ({ id }) => id === firstId,
                  );
                  assert(
                    currentIndex >= 0 &&
                      previousIndex >= 0 &&
                      currentIndex !== previousIndex,
                  );
                  await page.goto(browserUrl(pageRecord));
                  const html = page.locator('html');
                  await expect(html).toHaveAttribute(
                    'data-mantine-color-scheme',
                    theme,
                  );
                  await expect(html).toHaveAttribute('lang', 'ru-RU');

                  const name = 'История версий схемы';
                  await page
                    .locator('[data-node-view-wrapper]')
                    .filter({
                      has: page.getByRole('img', {
                        name: original.attrs.title,
                        exact: true,
                      }),
                    })
                    .getByRole('button', { name, exact: true })
                    .press('Enter');
                  const dialog = page.getByRole('dialog', {
                    name,
                    exact: true,
                  });
                  const select = dialog.getByRole('textbox', {
                    name: 'Версия схемы',
                    exact: true,
                  });
                  const listbox = dialog.getByRole('listbox');
                  const download = dialog.getByRole('link', {
                    name: 'Скачать',
                    exact: true,
                  });
                  const restore = dialog.getByRole('button', {
                    name: 'Восстановить версию',
                    exact: true,
                  });
                  await expect(select).toBeVisible();
                  await select.press('ArrowDown');
                  await expect(listbox).toBeInViewport();
                  await expect(listbox.getByRole('option')).toHaveCount(
                    history.versions.length,
                  );
                  await assertHistoryFitsViewport(dialog);
                  await page.screenshot({
                    path: path.join(output, `${prefix}-selection.png`),
                    animations: 'disabled',
                  });
                  await selectHistoryOption(
                    select,
                    listbox,
                    currentIndex,
                    history.versions.length,
                  );
                  await expect(download).toHaveAttribute(
                    'href',
                    new RegExp(`/${history.currentId}/`),
                  );
                  await expect(
                    dialog.getByRole('img', {
                      name: 'Выбранная версия',
                      exact: true,
                    }),
                  ).toHaveCount(0);

                  await select.press('ArrowDown');
                  await selectHistoryOption(
                    select,
                    listbox,
                    previousIndex,
                    history.versions.length,
                  );
                  await expect(download).toHaveAttribute(
                    'href',
                    new RegExp(`/${firstId}/`),
                  );
                  for (const label of ['Текущая версия', 'Выбранная версия']) {
                    const preview = dialog.locator(`img[alt="${label}"]`);
                    await expect(preview).toBeVisible();
                    await preview.evaluate((image) => image.decode());
                  }
                  await assertHistoryFitsViewport(dialog);
                  await page.screenshot({
                    path: path.join(output, `${prefix}-comparison.png`),
                    animations: 'disabled',
                  });

                  await expect(select).toBeFocused();
                  await page.keyboard.press('Tab');
                  await expect(download).toBeFocused();
                  await page.keyboard.press('Tab');
                  await expect(restore).toBeFocused();
                  await expect(restore).toBeInViewport({ ratio: 1 });
                  await page.keyboard.press('Enter');
                  await expect(
                    dialog.getByText(
                      'Восстановить эту схему как новую версию?',
                      { exact: true },
                    ),
                  ).toBeVisible();
                  const cancel = dialog.getByRole('button', {
                    name: 'Отменить',
                    exact: true,
                  });
                  for (let step = 0; step < 5; step++) {
                    if (
                      await cancel.evaluate(
                        (button) => button === document.activeElement,
                      )
                    )
                      break;
                    await page.keyboard.press('Tab');
                  }
                  await expect(cancel).toBeFocused();
                  await page.keyboard.press('Tab');
                  await expect(restore).toBeFocused();
                  await expect(restore).toBeInViewport({ ratio: 1 });
                  await assertHistoryFitsViewport(dialog);
                  if (
                    await dialog.evaluate(
                      (modal) => modal.scrollHeight > modal.clientHeight + 1,
                    )
                  ) {
                    await page.keyboard.press('Home');
                    await expect
                      .poll(() => dialog.evaluate((modal) => modal.scrollTop))
                      .toBe(0);
                    await page.keyboard.press('End');
                    await expect
                      .poll(() => dialog.evaluate((modal) => modal.scrollTop))
                      .toBeGreaterThan(0);
                  }
                  await page.keyboard.press('Escape');
                  await expect(dialog).toHaveCount(0);
                } catch (error) {
                  await page
                    .screenshot({
                      path: path.join(output, `${prefix}-failure.png`),
                      animations: 'disabled',
                    })
                    .catch(() => undefined);
                  throw error;
                } finally {
                  await page.close();
                }
              });
            } catch (error) {
              failures.push(error.message);
            }
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await api(editor, '/users/update', 'POST', { locale: user.locale });
  }
  return failures;
}

async function selectHistoryOption(select, listbox, index, optionCount) {
  const option = listbox.getByRole('option').nth(index);
  const id = await option.getAttribute('id');
  assert(id, 'The version option must have a keyboard focus target');
  for (let step = 0; step < optionCount; step++) {
    if ((await select.getAttribute('aria-activedescendant')) === id) break;
    await select.press('ArrowDown');
  }
  await expect(select).toHaveAttribute('aria-activedescendant', id);
  await select.press('Enter');
  await expect(listbox).toBeHidden();
}

async function assertHistoryFitsViewport(dialog) {
  await expect
    .poll(() =>
      dialog.evaluate((modal) => {
        const { left, right } = modal.getBoundingClientRect();
        const menu = modal.querySelector('[role="listbox"]');
        return Math.max(
          document.documentElement.scrollWidth - window.innerWidth,
          modal.scrollWidth - modal.clientWidth,
          -left,
          right - window.innerWidth,
          menu ? menu.scrollWidth - menu.clientWidth : 0,
        );
      }),
    )
    .toBeLessThanOrEqual(1);
}

async function testDiagramSpaceTrash({
  api,
  fetchApi,
  actors,
  sql,
  workspaceId,
  output,
  putContent,
  raw,
}) {
  const { admin, editor, reader } = actors;
  const space = await api(admin, '/spaces', 'POST', {
    name: 'Diagram history trash acceptance',
    slug: `diagramtrash${randomUUID().replaceAll('-', '').slice(0, 10)}`,
  });
  const group = await api(admin, '/groups/actions/create', 'POST', {
    name: 'Diagram history trash writers',
    userIds: [reader.id],
  });
  for (const [userIds, groupIds] of [
    [[editor.id], []],
    [[], [group.id]],
  ]) {
    await api(admin, '/spaces/members/add', 'POST', {
      spaceId: space.id,
      userIds,
      groupIds,
      role: 'writer',
    });
  }
  const page = await api(editor, '/pages', 'POST', {
    spaceId: space.id,
    title: 'Versioned diagram in a recoverable space',
  });
  const nodeId = randomUUID();
  const versionsPath = `/pages/${page.id}/diagrams/${nodeId}/versions`;
  await putContent(
    page.id,
    documentOf({ type: 'drawio', attrs: { id: nodeId } }),
  );

  const [firstFile, secondFile] = await Promise.all([
    readFile(path.join(output, 'drawio-original.svg')),
    readFile(path.join(output, 'drawio-second.svg')),
  ]);
  const savePath = (baseId) =>
    `${versionsPath}/save?type=drawio${baseId ? `&baseAttachmentId=${baseId}` : ''}`;
  const svgUpload = (buffer) => ({
    multipart: {
      file: { name: 'diagram.drawio.svg', mimeType: 'image/svg+xml', buffer },
    },
  });
  const first = await api(
    editor,
    savePath(),
    'POST',
    undefined,
    svgUpload(firstFile),
  );
  const second = await api(
    editor,
    savePath(first.attachmentId),
    'POST',
    undefined,
    svgUpload(secondFile),
  );
  const restore = {
    type: 'drawio',
    versionId: first.attachmentId,
    baseAttachmentId: second.attachmentId,
  };
  const originalHistory = await api(editor, versionsPath);
  assert.equal(originalHistory.currentId, second.attachmentId);
  assert.deepEqual(
    originalHistory.versions.map(({ id }) => id),
    [second.attachmentId, first.attachmentId],
  );
  assert.deepEqual(await api(reader, versionsPath), originalHistory);
  const previous = originalHistory.versions[1];
  assert.deepEqual(await raw(reader, previous), firstFile);

  const denied = async (label, response) => {
    const status = (await response).status();
    assert([403, 404].includes(status), `${label} returned ${status}`);
  };
  const trash = async () => {
    assert.equal(
      (await fetchApi(admin, `/spaces/${space.id}`, 'DELETE')).status(),
      200,
    );
    const { items } = await api(admin, '/spaces/administration?status=trash');
    const entry = items.find(({ id }) => id === space.id);
    assert(entry?.deletedAt, 'Space has no trash generation');
    return { deletedAt: entry.deletedAt };
  };
  const getVersionRows = () => sql`
    select attachment_id from diagram_versions where page_id=${page.id} and node_id=${nodeId}
    order by attachment_id
  `;

  const initialRows = await getVersionRows();
  assert.equal(initialRows.length, 2);
  const trashEntry = await trash();
  for (const actor of [editor, reader]) {
    await denied('History list in space trash', fetchApi(actor, versionsPath));
    for (const version of originalHistory.versions) {
      await denied(
        'Version file in space trash',
        fetchApi(actor, version.src.replace(/^\/api/, '')),
      );
    }
  }
  await denied(
    'Diagram save in space trash',
    fetchApi(
      editor,
      savePath(second.attachmentId),
      'POST',
      undefined,
      svgUpload(firstFile),
    ),
  );
  await denied(
    'Diagram restore in space trash',
    fetchApi(editor, versionsPath + '/restore', 'POST', restore),
  );
  assert.deepEqual(await getVersionRows(), initialRows);

  await api(admin, '/groups/members/remove', 'POST', {
    groupId: group.id,
    userId: reader.id,
  });
  assert.equal(
    (
      await fetchApi(
        admin,
        `/spaces/${space.id}/actions/restore`,
        'POST',
        trashEntry,
      )
    ).status(),
    200,
  );
  assert.deepEqual(await api(editor, versionsPath), originalHistory);
  assert.deepEqual(await raw(editor, previous), firstFile);
  assert.equal((await api(reader, '/users/me')).user.id, reader.id);
  await denied(
    'History list for a former group member',
    fetchApi(reader, versionsPath),
  );
  await denied(
    'Version file for a former group member',
    fetchApi(reader, previous.src.replace(/^\/api/, '')),
  );
  await denied(
    'Diagram restore for a former group member',
    fetchApi(reader, versionsPath + '/restore', 'POST', restore),
  );

  const restored = await api(
    editor,
    versionsPath + '/restore',
    'POST',
    restore,
  );
  const expectedFiles = new Map([
    [first.attachmentId, firstFile],
    [second.attachmentId, secondFile],
    [restored.attachmentId, firstFile],
  ]);
  assert.equal(expectedFiles.size, 3);
  const files = await sql`
    select id, file_path from attachments
    where page_id=${page.id} and space_id=${space.id} and workspace_id=${workspaceId}
    order by id
  `;
  const fileIds = files.map(({ id }) => id);
  assert.deepEqual(fileIds, [...expectedFiles.keys()].sort());
  assert.deepEqual(
    (await getVersionRows()).map(({ attachment_id }) => attachment_id),
    fileIds,
  );
  const storagePath = (relative) =>
    path.join(output, 'runtime/data/storage', relative);
  for (const { id, file_path } of files) {
    assert.deepEqual(
      await readFile(storagePath(file_path)),
      expectedFiles.get(id),
    );
  }

  const purgeEntry = await trash();
  assert.equal(
    (
      await fetchApi(
        admin,
        `/spaces/${space.id}/actions/purge`,
        'POST',
        purgeEntry,
      )
    ).status(),
    200,
  );
  assert.equal((await getVersionRows()).length, 0);
  assert.equal(
    (await sql`select id from attachments where id in ${sql(fileIds)}`).length,
    0,
  );
  await expect
    .poll(
      async () => sql`
    select i.attachment_id as id, i.file_path, i.status as item_status,
      b.status as batch_status, q.status as outbox_status
    from attachment_cleanup_batches b
    join attachment_cleanup_items i on i.batch_id=b.id
    join queue_outbox q on q.dedupe_key='attachment-cleanup:' || b.id::text and q.kind='attachment_cleanup'
    where b.scope_type='space' and b.scope_id=${space.id} and b.workspace_id=${workspaceId}
    order by i.attachment_id
  `,
      { timeout: 30_000 },
    )
    .toEqual(
      files.map(({ id, file_path }) => ({
        id,
        file_path,
        item_status: 'completed',
        batch_status: 'completed',
        outbox_status: 'completed',
      })),
    );
  for (const { file_path } of files) {
    await assert.rejects(stat(storagePath(file_path)), { code: 'ENOENT' });
  }
}

async function testRetention({
  api,
  admin,
  sql,
  workspaceId,
  space,
  editor,
  content,
  output,
  input,
}) {
  const current = await content(input.pageRecord.id);
  const { pageRecord, original, firstId, secondId, copyFile } = input;
  const saved = documentOf({
    ...original,
    attrs: {
      ...original.attrs,
      attachmentId: firstId,
      src: '/api/attachments/files/' + firstId + '/diagram.drawio.svg',
    },
  });
  await sql.unsafe('delete from page_history where page_id = $1', [
    pageRecord.id,
  ]);
  await sql.unsafe(
    'insert into page_history (page_id, slug_id, title, content, space_id, workspace_id, last_updated_by_id) values ($1, $2, $3, $4::jsonb, $5, $6, $7)',
    [
      pageRecord.id,
      pageRecord.slugId,
      'Protected diagram snapshot',
      JSON.stringify(saved),
      space.id,
      workspaceId,
      editor.id,
    ],
  );
  const oldIds = [firstId, secondId, copyFile];
  await sql.unsafe(
    "update diagram_versions set created_at = now() - interval '100 days' where attachment_id = any($1::uuid[])",
    [oldIds],
  );
  await sql.unsafe(
    'update workspaces set page_history_retention_days = null where id = $1',
    [workspaceId],
  );
  const { Kysely, CamelCasePlugin } = require('kysely');
  const { PostgresJSDialect } = require('kysely-postgres-js');
  const postgres = require('postgres');
  const server = path.join(output, 'runtime/apps/server/dist/apps/server/src');
  const { DiagramRetentionService } = require(
    path.join(server, 'core/attachment/services/diagram-retention.service.js'),
  );
  const { QueueOutboxService } = require(
    path.join(server, 'integrations/queue/outbox/queue-outbox.service.js'),
  );
  const { QueueOutboxRepo } = require(
    path.join(server, 'database/repos/queue-outbox/queue-outbox.repo.js'),
  );
  const { SpaceRepo } = require(
    path.join(server, 'database/repos/space/space.repo.js'),
  );
  const connection = postgres({
    host: sql.options.host[0],
    port: sql.options.port[0],
    database: sql.options.database,
    user: sql.options.user,
  });
  const db = new Kysely({
    dialect: new PostgresJSDialect({ postgres: connection }),
    plugins: [new CamelCasePlugin()],
  });
  try {
    const outbox = new QueueOutboxService(
      db,
      new QueueOutboxRepo(db),
      undefined,
      undefined,
      undefined,
      undefined,
      { add: async () => undefined },
    );
    const retention = new DiagramRetentionService(
      db,
      outbox,
      new SpaceRepo(db),
    );
    await retention.run();
    const retained = () =>
      sql.unsafe('select id from attachments where id = any($1::uuid[])', [
        oldIds,
      ]);
    assert.equal((await retained()).length, 3);
    await sql.unsafe(
      'update workspaces set page_history_retention_days = 30 where id = $1',
      [workspaceId],
    );
    const trashedSpace = await api(admin, '/spaces', 'POST', {
      name: 'Diagram retention ordering fixture',
      slug: `retentiontrash${randomUUID().replaceAll('-', '').slice(0, 10)}`,
    });
    const trashedPage = await api(admin, '/pages', 'POST', {
      spaceId: trashedSpace.id,
      title: 'Unreferenced diagram snapshots in trash',
    });
    const fixtureNodeId = randomUUID();
    const fixturePath = `synthetic/diagram-retention/${trashedSpace.id}/`;
    try {
      // Fill the candidate limit with snapshots older than the active-space file.
      const fixtures = await sql`
        with files as (
          insert into attachments (
            file_name, file_path, file_ext, mime_type, type, creator_id, page_id,
            space_id, workspace_id, diagram_state, created_at
          )
          select 'diagram.drawio.svg', ${fixturePath} || n::text || '.svg',
            '.svg', 'image/svg+xml', 'file', ${admin.id}, ${trashedPage.id},
            ${trashedSpace.id}, ${workspaceId}, 'immutable', now() - interval '200 days'
          from generate_series(1, 100) as fixture(n)
          returning id, created_at
        )
        insert into diagram_versions (page_id, node_id, attachment_id, created_at, author_id)
        select ${trashedPage.id}, ${fixtureNodeId}, id, created_at, ${admin.id} from files
        returning attachment_id
      `;
      assert.equal(fixtures.length, 100);
      await api(admin, `/spaces/${trashedSpace.id}`, 'DELETE');
      assert(
        (
          await sql`select deleted_at from spaces where id=${trashedSpace.id}`
        )[0]?.deleted_at,
      );

      await retention.run();
      assert.deepEqual(
        new Set((await retained()).map((row) => row.id)),
        new Set([firstId, copyFile]),
        'Trashed snapshots must not block eviction of an expired file in an active space',
      );
      assert.equal(
        (
          await sql`
        select attachment_id from diagram_versions where page_id=${trashedPage.id} and node_id=${fixtureNodeId}
      `
        ).length,
        fixtures.length,
      );
    } finally {
      await sql`delete from attachments where page_id=${trashedPage.id} and space_id=${trashedSpace.id} and workspace_id=${workspaceId}`;
    }
    assert.equal(
      (
        await sql.unsafe(
          'select attachment_id from attachment_cleanup_items where attachment_id = $1',
          [secondId],
        )
      ).length,
      1,
    );
    assert.equal(
      (await content(pageRecord.id)).content[1].attrs.attachmentId,
      current.content[1].attrs.attachmentId,
    );
  } finally {
    await db.destroy();
  }
}
