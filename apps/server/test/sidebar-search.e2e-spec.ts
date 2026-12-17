import { randomUUID } from 'node:crypto';
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { postgres } from '../src/database/postgres-client';
import { PageAccessService } from '../src/core/page-access/page-access.service';
import { SearchService } from '../src/core/search/search.service';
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
      workspace_id uuid, deleted_at timestamptz, template_kind text, title text, slug_id text)`.execute(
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
});
