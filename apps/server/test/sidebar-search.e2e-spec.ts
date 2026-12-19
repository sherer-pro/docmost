jest.mock('lib0/decoding.js', () => ({ readVarString: jest.fn() }));

import { randomUUID } from 'node:crypto';
import { PageService } from '../src/core/page/services/page.service';
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { postgres } from '../src/database/postgres-client';
import { PageAccessService } from '../src/core/page-access/page-access.service';
import { SearchService } from '../src/core/search/search.service';
import { TypesenseSearchService } from '../src/core/search/typesense-search.service';
import { LabelService } from '../src/core/label/label.service';
import { LabelRepo, LabelType } from '@docmost/db/repos/label/label.repo';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { User } from '@docmost/db/types/entity.types';

const databaseUrl = process.env.DATABASE_TABLES_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite('Large sidebar and attachment search PostgreSQL acceptance', () => {
  let db: Kysely<any>;
  const schema = `sidebar_${randomUUID().replace(/-/g, '')}`;
  const workspaceId = randomUUID();
  const spaceId = randomUUID();
  const groupId = randomUUID();
  const user = { id: randomUUID(), role: 'member', workspaceId } as User;
  let access: PageAccessService;

  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(target.hostname) ||
      !target.pathname.endsWith('_test')
    ) {
      throw new Error('A dedicated local test database is required');
    }
    db = new Kysely<any>({
      dialect: new PostgresJSDialect({
        postgres: postgres(databaseUrl!, {
          max: 1,
          onnotice: () => {},
          connection: { search_path: schema },
        }),
      }),
      plugins: [new CamelCasePlugin()],
    });
    await db.schema.createSchema(schema).execute();
    await sql`create function f_unaccent(text) returns text language sql immutable as 'select $1'`.execute(
      db,
    );
    await sql`create table spaces(id uuid primary key, workspace_id uuid, archived_at timestamptz,
      deleted_at timestamptz, name text, slug text, logo text)`.execute(db);
    await sql`create table pages(id uuid primary key, parent_page_id uuid, space_id uuid,
      workspace_id uuid, deleted_at timestamptz, template_kind text, title text, slug_id text,
      creator_id uuid, icon text, position text, settings jsonb, content jsonb,
      created_at timestamptz, updated_at timestamptz default date_trunc('milliseconds', now()))`.execute(
      db,
    );
    await sql`create table users(id uuid primary key, name text, avatar_url text)`.execute(
      db,
    );
    await sql`create table labels(id uuid primary key, name text, type text, workspace_id uuid,
      space_id uuid, created_at timestamptz, updated_at timestamptz)`.execute(
      db,
    );
    await sql`create table page_labels(id serial primary key, page_id uuid, label_id uuid)`.execute(
      db,
    );
    await sql`create table page_access_rules(page_id uuid, effect text, role text,
      principal_type text, user_id uuid, group_id uuid)`.execute(db);
    await sql`create table attachments(id uuid primary key, file_name text, page_id uuid,
      creator_id uuid, created_at timestamptz, updated_at timestamptz, text_content text,
      tsv tsvector, space_id uuid, workspace_id uuid, deleted_at timestamptz)`.execute(
      db,
    );
    await sql`insert into spaces(id, workspace_id) values (${spaceId}, ${workspaceId})`.execute(
      db,
    );
    await sql`insert into pages(id, space_id, workspace_id)
      select md5(i::text)::uuid, ${spaceId}, ${workspaceId} from generate_series(1,100000) i`.execute(
      db,
    );
    await sql`update pages set parent_page_id = md5('2')::uuid where id = md5('1')::uuid`.execute(
      db,
    );
    await sql`insert into page_access_rules values
      (md5('2')::uuid, 'deny', null, 'user', ${user.id}, null),
      (md5('3')::uuid, 'deny', null, 'group', null, ${groupId})`.execute(db);
    access = new PageAccessService(
      db as any,
      {} as any,
      {} as any,
      { getGroupIdsByUserId: async () => [groupId] } as any,
      { getUserSpaceRoles: async () => [{ role: 'reader' }] } as any,
      { isDebugMode: () => false } as any,
    );
  }, 30000);

  afterAll(async () => {
    if (!db) return;
    try {
      await db.schema.dropSchema(schema).cascade().execute();
    } finally {
      await db.destroy();
    }
  });

  it('keeps individual and group denies and the visible parent at 100k pages', async () => {
    const snapshot = await access.getSidebarAccessSnapshot(user, spaceId);
    expect(snapshot.readablePageIds.size).toBe(99998);
    expect(snapshot.visiblePageIds.size).toBe(99999);
    const pages = await db
      .selectFrom('pages')
      .select(['id', 'spaceId', 'workspaceId'])
      .execute();
    const effective = await access.getEffectiveAccessForPages(pages, user);
    expect(effective.size).toBe(100000);
    const denied = [...effective].filter(
      ([, value]) => !value.capabilities.canRead,
    );
    expect(denied).toHaveLength(2);
    expect(denied.every(([id]) => !snapshot.readablePageIds.has(id))).toBe(
      true,
    );
    expect(
      denied.filter(
        ([id]) => snapshot.visibleChildrenCountByParentId.get(id) === 1,
      ),
    ).toHaveLength(1);
  }, 30000);

  it('orders a copy by depth without exposing the traversal level', async () => {
    const repo = new PageRepo(db as any, {} as any, {} as any);
    const {
      rows: [ids],
    } = await sql<{ root: string; child: string }>`
      select md5('2')::uuid as root, md5('1')::uuid as child`.execute(db);
    const pages = await repo.getPageAndDescendants(ids.root, {
      includeContent: true,
      parentFirst: true,
    });
    expect(pages.map((page) => page.id)).toEqual([ids.root, ids.child]);
    expect(pages[0]).not.toHaveProperty('level');
  });

  it('paginates labels and pages across 100k ACL entries without including denied pages', async () => {
    const visible = randomUUID();
    const hidden = randomUUID();
    await sql`insert into labels(id, name, type, workspace_id, space_id) values
      (${visible}, 'visible', 'page', ${workspaceId}, ${spaceId}),
      (${hidden}, 'hidden', 'page', ${workspaceId}, ${spaceId})`.execute(db);
    await sql`insert into page_labels(page_id, label_id) values
      (md5('1')::uuid, ${visible}), (md5('2')::uuid, ${visible}),
      (md5('3')::uuid, ${hidden}), (md5('4')::uuid, ${visible})`.execute(db);
    const repo = new LabelRepo(db as any, {} as any);
    const labels = new LabelService(repo, access, db as any);
    const pagination = new PaginationOptions();
    pagination.limit = 1;
    const list = await labels.getLabels(
      workspaceId,
      user,
      spaceId,
      LabelType.PAGE,
      pagination,
    );
    expect(list.items.map((row) => row.id)).toEqual([visible]);
    expect(list.meta.hasNextPage).toBe(false);
    const first = await labels.findPagesByLabel(visible, user, {
      spaceId,
      pagination,
    });
    expect(first.meta.nextCursor).toBeTruthy();
    pagination.cursor = first.meta.nextCursor!;
    const next = await labels.findPagesByLabel(visible, user, {
      spaceId,
      pagination,
    });
    expect(next.meta.hasNextPage).toBe(false);
    const expected = await sql<{ id: string }>`select id from pages
      where id in (md5('1')::uuid, md5('4')::uuid) order by updated_at desc, id desc`.execute(
      db,
    );
    expect([...first.items, ...next.items].map((row) => row.id)).toEqual(
      expected.rows.map((row) => row.id),
    );
    const none = await repo.findLabels(
      workspaceId,
      spaceId,
      LabelType.PAGE,
      new Set(),
      new PaginationOptions(),
    );
    expect(none.items).toEqual([]);
    const empty = await repo.findPagesByLabelId(visible, user.id, {
      workspaceId,
      spaceId,
      readablePageIds: new Set(),
      pagination: new PaginationOptions(),
    });
    expect(empty.items).toEqual([]);
  }, 30000);

  it('checks only matching pages for suggestions and indexed files, including user and group denies', async () => {
    const users = { findById: async () => user } as any;
    const search = new SearchService(
      db as any,
      null,
      null,
      null,
      users,
      access,
      null,
    );
    const { rows } = await sql<{ id: string }>`update pages set title = case
        when id = md5('1')::uuid then 'match-visible' else 'match-denied' end
      where id in (md5('1')::uuid, md5('2')::uuid, md5('3')::uuid) returning id`.execute(
      db,
    );
    const files = rows.map(({ id }) => ({
      id: randomUUID(),
      pageId: id,
      fileName: 'match.txt',
      workspaceId,
      spaceId,
    }));
    await db.insertInto('attachments').values(files).execute();
    const index = {
      searchAttachments: async () => ({
        hits: files.map(({ id }) => ({ document: { id } })),
      }),
    };
    const indexed = new TypesenseSearchService(
      db as any,
      index as any,
      null,
      null,
      null,
      users,
      access,
      search,
    );
    const full = jest.spyOn(access, 'getSidebarAccessSnapshot');
    const batch = jest.spyOn(access, 'getEffectiveAccessForPages');
    try {
      const { pages } = await search.searchSuggestions(
        { spaceId, query: 'match-', limit: 1, includePages: true },
        user,
        workspaceId,
      );
      expect(pages.map((page) => page.title)).toEqual(['match-visible']);
      const { items } = await indexed.searchAttachments(
        { spaceId, query: 'match', limit: 1 },
        { workspaceId, userId: user.id },
      );
      expect(items.map((file) => file.pageId)).toEqual([pages[0].id]);
      expect(full).not.toHaveBeenCalled();
      expect(batch.mock.calls.map(([pages]) => pages.length)).toEqual([3, 3]);
    } finally {
      batch.mockRestore();
      full.mockRestore();
      await db
        .deleteFrom('attachments')
        .where(
          'id',
          'in',
          files.map((file) => file.id),
        )
        .execute();
      await db
        .updateTable('pages')
        .set({ title: null })
        .where(
          'id',
          'in',
          rows.map((row) => row.id),
        )
        .execute();
    }
  });

  it('returns each readable file once across 12 pages of tied ranks and names', async () => {
    await sql`insert into attachments(id, file_name, page_id, text_content, tsv, space_id, workspace_id)
      select md5(i::text)::uuid, (i%7)::text || '.txt',
        md5(case when i <= 300 then '1' else '3' end)::uuid,
        'paper', to_tsvector('english','paper'), ${spaceId}, ${workspaceId}
      from generate_series(1,330) i`.execute(db);
    const search = new SearchService(
      db as any,
      {} as any,
      {} as any,
      {} as any,
      { findById: async () => user } as any,
      access,
      {} as any,
    );
    const ids: string[] = [];
    for (let offset = 0; offset <= 300; offset += 25) {
      const result = await search.searchAttachments(
        { spaceId, query: 'paper', limit: 25, offset },
        { userId: user.id, workspaceId },
      );
      expect(result.items).toHaveLength(offset < 300 ? 25 : 0);
      ids.push(...result.items.map((row) => row.id));
    }
    const expected = await sql<{ id: string }>`select id from attachments
      where page_id = md5('1')::uuid order by file_name, id`.execute(db);
    expect(new Set(ids).size).toBe(300);
    expect(ids).toEqual(expected.rows.map(({ id }) => id));
  }, 30000);

  it('paginates mixed sidebar siblings with tied positions and sub-millisecond dates', async () => {
    await sql`create table databases(id uuid, page_id uuid, name text, icon text,
      creator_id uuid, space_id uuid, deleted_at timestamptz)`.execute(db);
    await sql`create table database_rows(page_id uuid, archived_at timestamptz)`.execute(
      db,
    );
    await sql`create table page_template_instances(id uuid, child_page_id uuid,
      instance_kind text, status text)`.execute(db);
    await sql`create index on pages(parent_page_id)`.execute(db);
    const service: PageService = Object.assign(
      Object.create(PageService.prototype),
      { db },
    );
    const target = randomUUID();
    const parent = randomUUID();
    let count = 0;
    for (const limit of [249, 250, 251, 500, 501, 625]) {
      await sql`insert into pages (id, space_id, parent_page_id, title, position, updated_at)
        select md5('sibling' || i)::uuid, ${target}, ${parent}, 'Node', 'a0',
          timestamptz '2026-10-30 12:00:00.123456+00'
        from generate_series(${count + 1}::int, ${limit}::int) i`.execute(db);
      count = limit;
      if (limit === 249) {
        await sql`insert into databases (id, page_id, name, space_id)
          select gen_random_uuid(), id, title, space_id from pages where space_id = ${target} limit 5`.execute(
          db,
        );
      }
      const verify = async (sort: 'manual' | 'updated' | 'title') => {
        const ids: string[] = [];
        const pagination = new PaginationOptions();
        let databases = 0;
        do {
          const result = await service.getSidebarPages(
            target,
            pagination,
            parent,
            ['page', 'database', 'databaseRow'],
            sort,
          );
          databases += result.items.filter(
            (item) => item.nodeType === 'database',
          ).length;
          ids.push(...result.items.map((item) => item.id!));
          pagination.cursor = result.meta.nextCursor!;
          expect(ids.length).toBeLessThanOrEqual(count);
        } while (pagination.cursor);
        const expected = await db
          .selectFrom('pages')
          .select('id')
          .where('spaceId', '=', target)
          .$if(sort === 'updated', (q) => q.orderBy('updatedAt', 'desc'))
          .orderBy('id')
          .execute();
        expect(ids).toEqual(expected.map((row) => row.id));
        expect(databases).toBe(5);
      };
      await verify('manual');
      if (limit === 251 || limit === 501) {
        await verify('title');
        await verify('updated');
        await sql`update pages set updated_at = timestamptz '2026-10-30 12:00:00.123000+00'
          where space_id = ${target}`.execute(db);
        await verify('updated');
        await sql`update pages set updated_at = timestamptz '2026-10-30 12:00:00.123456+00'
          where space_id = ${target}`.execute(db);
      }
      if (limit === 625) {
        await sql`update pages set updated_at = updated_at +
          case when id::text < '1' then interval '1 second'
          when id::text < '8' then interval '1 microsecond' else interval '0' end
          where space_id = ${target}`.execute(db);
        await verify('updated');
      }
    }
  }, 30000);
});
