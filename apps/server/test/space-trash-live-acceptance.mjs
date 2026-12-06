import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const serverRequire = createRequire(
  new URL('../package.json', import.meta.url),
);
const clientRequire = createRequire(
  new URL('../../client/package.json', import.meta.url),
);
const { chromium, expect } = clientRequire('@playwright/test');
const { HocuspocusProvider, HocuspocusProviderWebsocket } = serverRequire(
  '@hocuspocus/provider',
);
const { WebSocket } = serverRequire('ws');
const { Kysely, sql: query } = serverRequire('kysely');
const { PostgresJSDialect } = serverRequire('kysely-postgres-js');

async function eventually(check, timeout = 20_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await delay(250);
  }
  assert.fail('Expected state did not arrive before the test deadline');
}

export async function runSpaceTrashAcceptance({
  api,
  fetchApi,
  actors,
  workspaceId,
  sql,
  test,
  baseURL,
  collabURL,
  output,
  exactSecrets,
}) {
  const { admin: owner, editor, reader } = actors;
  const provision = (name) =>
    api(owner, '/spaces', 'POST', {
      name,
      slug: `trashqa${randomUUID().replaceAll('-', '').slice(0, 10)}`,
    });
  const createPage = (space, title) =>
    api(owner, '/pages', 'POST', { spaceId: space.id, title });
  const trash = (space) => api(owner, `/spaces/${space.id}`, 'DELETE');
  const list = (actor, status) =>
    api(actor, `/spaces/administration?status=${status}`);
  const entry = async (space) =>
    (await list(owner, 'trash')).items.find((row) => row.id === space.id);
  const action = (actor, space, verb, deletedAt) =>
    fetchApi(actor, `/spaces/${space.id}/actions/${verb}`, 'POST', {
      deletedAt,
    });
  const denied = async (response) => {
    const result = await response;
    const status =
      typeof result.status === 'function' ? result.status() : result.status;
    assert(
      [401, 403, 404].includes(status),
      `Unexpected access status ${status}`,
    );
  };
  const fixtureText = 'Synthetic retained space file';
  const upload = async (page) => {
    const file = await api(
      owner,
      `/attachments/actions/upload-file?pageId=${page.id}`,
      'POST',
      undefined,
      {
        multipart: {
          pageId: page.id,
          file: {
            name: 'retained.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from(fixtureText),
          },
        },
      },
    );
    const [{ file_path: relative }] =
      await sql`select file_path from attachments where id=${file.id}`;
    return {
      ...file,
      path: path.resolve(output, 'runtime/data/storage', relative),
    };
  };
  const assertPurged = async (space, file) => {
    await eventually(
      async () =>
        !(await sql`select id from spaces where id=${space.id}`).length,
      85_000,
    );
    await eventually(async () => {
      const batches = await sql`
        select i.status from attachment_cleanup_batches b
        join attachment_cleanup_items i on i.batch_id=b.id
        where b.scope_type='space' and b.scope_id=${space.id} and i.attachment_id=${file.id}
      `;
      assert(batches.length <= 1);
      return batches[0]?.status === 'completed';
    });
    assert.equal(
      (await sql`select id from attachments where id=${file.id}`).length,
      0,
    );
    assert.equal(
      (await sql`select id from pages where space_id=${space.id}`).length,
      0,
    );
    await assert.rejects(stat(file.path), { code: 'ENOENT' });
  };

  await test('Space trash migration preserves legacy data and guards downgrade', async () => {
    const migration = serverRequire(
      path.join(
        output,
        'runtime/apps/server/dist/apps/server/src/database/migrations/20261206T160000-space-trash.js',
      ),
    );
    const db = new Kysely({
      dialect: new PostgresJSDialect({ postgres: sql }),
    });
    await db.transaction().execute(async (trx) => {
      await query`create temporary table spaces (
        id uuid primary key, workspace_id uuid not null, slug text, logo text,
        archived_at timestamptz, deleted_at timestamptz
      ) on commit drop`.execute(trx);
      await query`create temporary table attachments (
        id uuid primary key, workspace_id uuid not null, space_id uuid,
        type text, file_path text
      ) on commit drop`.execute(trx);
      const legacy = randomUUID();
      const active = randomUUID();
      const logo = `${randomUUID()}.png`;
      const attachment = randomUUID();
      await query`insert into spaces values
        (${legacy},${workspaceId},'legacy',${logo},'2025-01-01','2025-01-02'),
        (${active},${workspaceId},'active',null,null,null)`.execute(trx);
      await query`insert into attachments values
        (${attachment},${workspaceId},null,'space-icon',${`${workspaceId}/space-logos/${logo}`})`.execute(
        trx,
      );
      await migration.up(trx);
      const retained = await trx
        .selectFrom('spaces')
        .selectAll()
        .where('id', '=', legacy)
        .executeTakeFirstOrThrow();
      assert.equal(retained.slug, 'legacy');
      assert.equal(
        retained.archived_at.toISOString(),
        '2025-01-01T00:00:00.000Z',
      );
      assert(Date.now() - retained.deleted_at.getTime() < 60_000);
      assert.equal(
        (
          await trx
            .selectFrom('spaces')
            .select('deleted_at')
            .where('id', '=', active)
            .executeTakeFirst()
        ).deleted_at,
        null,
      );
      assert.equal(
        (
          await trx
            .selectFrom('attachments')
            .select('space_id')
            .where('id', '=', attachment)
            .executeTakeFirst()
        ).space_id,
        legacy,
      );
      await assert.rejects(migration.down(trx), /Empty space trash/);
      await trx
        .updateTable('spaces')
        .set({ deleted_at: null })
        .where('id', '=', legacy)
        .execute();
      await migration.down(trx);
      assert.equal(
        (await trx.selectFrom('spaces').selectAll().execute()).length,
        2,
      );
    });
  });

  await test('Space trash respects RAG Sync cleanup and active import guards', async () => {
    const guarded = await provision('Cleanup guard acceptance');
    const binding = randomUUID();
    const claim = randomUUID();
    await sql.begin(async (transaction) => {
      await transaction`insert into rag_sync_bindings (id,workspace_id,space_id)
        values (${binding},${workspaceId},${guarded.id})`;
      await transaction`insert into rag_sync_target_claims (id,workspace_id,space_id,binding_id,target_fingerprint)
        values (${claim},${workspaceId},${guarded.id},${binding},encode(digest('https://qa.example.test' || chr(10) || 'fixture','sha256'),'hex'))`;
      await transaction`update rag_sync_bindings
        set state='enabled',base_url='https://qa.example.test',knowledge_id='fixture',
            writer_api_key_encrypted='enc:v1:fixture',target_claim_id=${claim}
        where id=${binding}`;
    });
    const blocked = async (code) => {
      const response = await fetchApi(owner, `/spaces/${guarded.id}`, 'DELETE');
      assert.equal(response.status(), 409);
      assert.equal((await response.json()).code, code);
      assert.equal((await api(owner, `/spaces/${guarded.id}`)).id, guarded.id);
    };
    await blocked('rag_sync_cleanup_required');
    await sql`update rag_sync_bindings set state='disabled',cleanup_required=true where id=${binding}`;
    await blocked('rag_sync_cleanup_required');
    await sql`update rag_sync_bindings set cleanup_required=false where id=${binding}`;
    const task = randomUUID();
    await sql`insert into file_tasks (id,type,source,status,file_name,file_path,creator_id,space_id,workspace_id)
      values (${task},'import','generic','processing','fixture.zip','synthetic/fixture.zip',${owner.id},${guarded.id},${workspaceId})`;
    await blocked('space_import_cleanup_required');
    await sql`update file_tasks set status='failed' where id=${task}`;
    await trash(guarded);
    const queued = await entry(guarded);
    const purged = await action(owner, guarded, 'purge', queued.deletedAt);
    assert.equal(purged.status(), 200);
    assert.equal(
      (await sql`select id from file_tasks where id=${task}`).length,
      0,
    );
  });

  const space = await provision('Space trash acceptance');
  const archive = await provision('Archived trash acceptance');
  const root = await createPage(space, 'Trashspaceacceptanceword');
  const pageTrash = await createPage(space, 'Existing page trash');
  const file = await upload(root);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=',
    'base64',
  );
  await api(owner, '/attachments/actions/upload-image', 'POST', undefined, {
    multipart: {
      type: 'space-icon',
      spaceId: space.id,
      file: { name: 'fixture.png', mimeType: 'image/png', buffer: png },
    },
  });
  const [logo] = await sql`select a.file_path,a.file_name from attachments a
    join spaces s on s.id=a.space_id and s.logo=a.file_name
    where s.id=${space.id} and a.type='space-icon'`;
  const logoUrl = `${baseURL}/api/attachments/img/space-icon/${logo.file_name}`;
  assert.equal((await fetch(logoUrl)).status, 200);
  const share = await api(owner, '/shares/actions/create', 'POST', {
    pageId: root.id,
    includeSubPages: true,
  });
  const group = await api(owner, '/groups/actions/create', 'POST', {
    name: 'Trash fixture administrators',
    userIds: [reader.id],
  });
  await api(owner, '/spaces/members/add', 'POST', {
    spaceId: space.id,
    groupIds: [group.id],
    userIds: [],
    role: 'admin',
  });
  await api(owner, '/spaces/members/remove', 'POST', {
    spaceId: space.id,
    userId: owner.id,
  });
  await api(owner, '/pages/actions/delete', 'POST', { pageId: pageTrash.id });
  await api(owner, `/spaces/${archive.id}/actions/archive`, 'POST');
  const [{ archived_at: archivedAt }] =
    await sql`select archived_at from spaces where id=${archive.id}`;
  const [{ deleted_at: pageDeletedAt }] =
    await sql`select deleted_at from pages where id=${pageTrash.id}`;
  assert(pageDeletedAt);
  await sql`insert into page_history (page_id,space_id,workspace_id,title,version,content)
    values (${root.id},${space.id},${workspaceId},'Retained revision',7,${sql.json({ type: 'doc', content: [] })})`;
  const shareUrl = `${baseURL}/api/shares/page-info?shareId=${share.key}`;
  assert.equal((await fetch(shareUrl)).status, 200);
  const keys = {};
  for (const keyType of ['rag', 'mcp']) {
    const key = await api(owner, '/api-keys/create', 'POST', {
      spaceId: space.id,
      keyType,
      name: `Trash fixture ${keyType}`,
    });
    keys[keyType] = key.token;
    exactSecrets.add(key.token);
  }
  const rag = () =>
    fetch(`${baseURL}/api/rag/scope`, {
      headers: { Authorization: `Bearer ${keys.rag}` },
    });
  const mcp = () =>
    fetch(`${baseURL}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.mcp}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    });
  assert.equal((await rag()).status, 200);
  assert.equal((await mcp()).status, 200);

  const token = (await api(reader, `/auth/collab-token?pageId=${root.id}`))
    .token;
  exactSecrets.add(token);
  const socket = new HocuspocusProviderWebsocket({
    url: `${collabURL.replace(/^http/, 'ws')}/collab`,
    WebSocketPolyfill: WebSocket,
  });
  let synced = false;
  let closed = false;
  const collab = new HocuspocusProvider({
    websocketProvider: socket,
    name: `page.${root.id}`,
    token,
    onSynced: ({ state }) => {
      synced ||= state;
    },
    onClose: () => {
      closed = true;
    },
  });
  collab.attach();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      storageState: await owner.api.storageState(),
      viewport: { width: 1440, height: 900 },
      timezoneId: 'Europe/Moscow',
      locale: 'en-US',
    });
    const tab = await context.newPage();
    const screenshot = (name) =>
      tab.screenshot({
        path: path.join(output, `space-trash-${name}.png`),
        animations: 'disabled',
      });
    const spaceRow = tab.getByRole('row').filter({ hasText: space.name });
    const archiveRow = tab.getByRole('row').filter({ hasText: archive.name });
    await test('Space trash suspends old routes, public links, search, RAG, MCP and open collaboration', async () => {
      await eventually(() => synced);
      await tab.goto(`${baseURL}/settings/spaces`);
      await expect(spaceRow).toBeVisible();
      await screenshot('01-active');
      await tab.goto(`${baseURL}/settings/spaces/${space.slug}/maintenance`);
      await tab
        .getByRole('button', { name: 'Move to trash', exact: true })
        .click();
      const modal = tab.getByRole('dialog', {
        name: 'Move this space to trash?',
      });
      await expect(
        modal.getByText(
          'The space and its contents can be restored for 30 days.',
        ),
      ).toBeVisible();
      await modal.getByRole('textbox').fill(space.name);
      await screenshot('02-move-confirmation');
      await modal.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(tab).toHaveURL(/\/settings\/spaces$/);
      await eventually(() => closed);
      await denied(fetchApi(owner, `/spaces/${space.slug}`));
      await denied(fetchApi(owner, `/pages/info?pageId=${root.slugId}`));
      await denied(
        fetchApi(owner, '/pages/actions/update', 'POST', {
          pageId: root.id,
          title: 'Denied write',
        }),
      );
      await denied(fetchApi(owner, `/pages/trash?spaceId=${space.id}`));
      await denied(
        fetchApi(owner, `/attachments/files/${file.id}/${file.fileName}`),
      );
      await denied(fetch(logoUrl));
      await denied(fetchApi(owner, `/auth/collab-token?pageId=${root.id}`));
      await denied(fetch(shareUrl));
      await denied(rag());
      await denied(mcp());
      const search = await api(owner, '/search', 'POST', { query: root.title });
      assert(!JSON.stringify(search).includes(root.id));
      assert.equal(
        (
          await fetchApi(owner, '/spaces', 'POST', {
            name: 'Duplicate slug',
            slug: space.slug,
          })
        ).status(),
        400,
      );
      assert.equal(await readFile(file.path, 'utf8'), fixtureText);
    });

    await test('Workspace restore preserves page trash, public link, attachment, archive and current group revocations', async () => {
      await trash(archive);
      const queued = await entry(space);
      assert.equal(
        Date.parse(queued.purgeAt) - Date.parse(queued.deletedAt),
        30 * 24 * 60 * 60 * 1000,
      );
      await denied(fetchApi(reader, '/spaces/administration?status=trash'));
      await denied(action(reader, space, 'restore', queued.deletedAt));
      await denied(action(reader, space, 'purge', queued.deletedAt));
      await sql`update spaces set settings='{"security":{"enforceMfa":true}}' where id=${space.id}`;
      assert.deepEqual((await entry(space)).missingRequirements, ['mfa']);
      assert.equal(
        (await action(owner, space, 'restore', queued.deletedAt)).status(),
        428,
      );
      assert.equal(
        (await action(owner, space, 'purge', queued.deletedAt)).status(),
        428,
      );
      await sql`update spaces set settings='{}' where id=${space.id}`;
      await api(owner, '/groups/members/remove', 'POST', {
        groupId: group.id,
        userId: reader.id,
      });
      await tab.goto(`${baseURL}/settings/spaces?status=trash`);
      await expect(spaceRow.locator('time')).toHaveAttribute(
        'datetime',
        queued.purgeAt,
      );
      await expect(
        archiveRow.getByText('Archived', { exact: true }),
      ).toBeVisible();
      await screenshot('03-trash-desktop');
      await tab.setViewportSize({ width: 390, height: 844 });
      await expect(
        spaceRow.getByRole('button', { name: 'Restore', exact: true }),
      ).toBeVisible();
      const identity = await spaceRow
        .getByText(space.name, { exact: true })
        .boundingBox();
      assert(
        identity?.width >= 140 && identity.height < 50,
        'Space name must retain its row width on mobile',
      );
      const address = await spaceRow
        .getByText(`/s/${space.slug}`, { exact: true })
        .boundingBox();
      assert(
        address && Math.abs(address.x - identity.x) < 1 &&
          address.y >= identity.y + identity.height,
        'Space address must fit below the name on mobile',
      );
      await screenshot('04-trash-mobile');
      await tab.setViewportSize({ width: 1440, height: 900 });
      await spaceRow
        .getByRole('button', { name: 'Restore', exact: true })
        .click();
      await expect(spaceRow).toHaveCount(0);
      const archivedEntry = await entry(archive);
      assert.equal(
        (
          await action(owner, archive, 'restore', archivedEntry.deletedAt)
        ).status(),
        200,
      );
      assert(
        (await list(owner, 'archived')).items.some(
          (row) => row.id === archive.id,
        ),
      );
      assert(
        !(await list(owner, 'active')).items.some(
          (row) => row.id === archive.id,
        ),
      );
      assert.deepEqual(
        (await sql`select archived_at from spaces where id=${archive.id}`)[0]
          .archived_at,
        archivedAt,
      );
      assert.deepEqual(
        (await sql`select deleted_at from pages where id=${pageTrash.id}`)[0]
          .deleted_at,
        pageDeletedAt,
      );
      assert.equal(
        (
          await sql`select title from page_history where page_id=${root.id} and version=7`
        )[0].title,
        'Retained revision',
      );
      assert.equal(
        (await api(owner, `/pages/info?pageId=${root.id}`)).title,
        root.title,
      );
      assert.equal(
        await (
          await fetchApi(
            owner,
            `/attachments/files/${file.id}/${file.fileName}`,
          )
        ).text(),
        fixtureText,
      );
      assert.equal((await fetch(logoUrl)).status, 200);
      assert.equal((await fetch(shareUrl)).status, 200);
      assert.equal((await rag()).status, 200);
      assert.equal((await mcp()).status, 200);
      await denied(fetchApi(reader, `/pages/info?pageId=${root.id}`));
      assert(
        (await list(owner, 'active')).items.find((row) => row.id === space.id)
          ?.canManage,
      );
      await api(owner, `/spaces/${space.id}`, 'PATCH', {
        description: 'Owner can manage after the final group admin was revoked',
      });
      await tab.goto(`${baseURL}/settings/spaces`);
      await expect(spaceRow).toBeVisible();
      await screenshot('05-restored');
    });

    const expiring = await provision('Expired space acceptance');
    const expiredFile = await upload(
      await createPage(expiring, 'Expired page acceptance'),
    );
    await trash(expiring);
    const [{ deleted_at: expiredAt }] = await sql`
      update spaces set deleted_at=now()-interval '31 days'
      where id=${expiring.id} returning deleted_at
    `;
    await test('Manual purge and restore race use the same trash generation and durable cleanup', async () => {
      await sql`update users set role='admin' where id=${editor.id}`;
      await trash(space);
      const current = await entry(space);
      await tab.goto(`${baseURL}/settings/spaces?status=trash`);
      await spaceRow
        .getByRole('button', { name: 'Delete permanently', exact: true })
        .click();
      const modal = tab.getByRole('dialog', {
        name: 'Permanently delete this space?',
      });
      await expect(modal.getByRole('textbox')).toBeVisible();
      await screenshot('06-purge-confirmation');
      await modal.getByRole('button', { name: 'Cancel' }).click();
      const stale = new Date(
        Date.parse(current.deletedAt) - 1000,
      ).toISOString();
      assert.equal((await action(editor, space, 'purge', stale)).status(), 409);
      const responses = await Promise.all([
        action(owner, space, 'restore', current.deletedAt),
        action(editor, space, 'purge', current.deletedAt),
      ]);
      assert.deepEqual(
        responses.map((response) => response.status()).sort(),
        [200, 404],
      );
      if (responses[0].ok()) {
        await trash(space);
        const fresh = await entry(space);
        assert.equal(
          (await action(editor, space, 'purge', fresh.deletedAt)).status(),
          200,
        );
      }
      await assertPurged(space, file);
      await eventually(async () => {
        try {
          await stat(
            path.resolve(output, 'runtime/data/storage', logo.file_path),
          );
          return false;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          return true;
        }
      });
      assert.equal(
        (await action(editor, space, 'purge', current.deletedAt)).status(),
        404,
      );
      assert.equal(
        (
          await api(owner, '/spaces', 'POST', {
            name: 'Reused after purge',
            slug: space.slug,
          })
        ).slug,
        space.slug,
      );
    });
    await test('Expired space is purged by the running scheduler and its storage is removed', async () => {
      const restore = await action(
        owner,
        expiring,
        'restore',
        expiredAt.toISOString(),
      );
      assert([404, 409].includes(restore.status()));
      await assertPurged(expiring, expiredFile);
    });
  } finally {
    collab.destroy();
    socket.destroy();
    await browser.close();
  }
}
