jest.mock('lib0/decoding.js', () => ({ readVarString: jest.fn() }));
jest.mock('../src/common/helpers/prosemirror/utils', () => ({
  ...jest.requireActual('../src/common/helpers/prosemirror/utils'),
  getAttachmentIds: () => [],
}));
import { randomUUID } from 'crypto';
import { mkdirSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { postgres } from '../src/database/postgres-client';
import { up as createDatabaseTables } from '../src/database/migrations/20260301T120000-databases';
import { up as addViewRowOrder } from '../src/database/migrations/20261030T190000-database-view-row-order';
import { up as addKeyProperties } from '../src/database/migrations/20261225T220000-database-key-properties';
import { up as addComputedProperties } from '../src/database/migrations/20261031T130000-database-computed-and-file-properties';
import {
  up as addRevisions,
  down as removeRevisions,
} from '../src/database/migrations/20261013T120000-database-revisions';
import { DatabaseRepo } from '../src/database/repos/database/database.repo';
import { DatabaseRowRepo } from '../src/database/repos/database/database-row.repo';
import { DatabaseCellRepo } from '../src/database/repos/database/database-cell.repo';
import { DatabasePropertyRepo } from '../src/database/repos/database/database-property.repo';
import { DatabaseViewRepo } from '../src/database/repos/database/database-view.repo';
import { DatabaseViewQueryService } from '../src/core/database/services/database-view-query.service';
import { DatabaseService } from '../src/core/database/services/database.service';
import { AiDatabaseService } from '../src/core/ai/services/ai-database.service';
import { AiToolRegistryService } from '../src/core/ai/tools/ai-tool-registry.service';
import { AiRunStepService } from '../src/core/ai/services/ai-run-step.service';
import { normalizeDatabaseViewState } from '@docmost/api-contract';
import { ExportService } from '../src/integrations/export/export.service';
import { materializeDatabaseEmbeds } from '../src/integrations/export/database-embed-export';
import { DocmostArchiveImportService } from '../src/integrations/import/services/docmost-archive-import.service';
import * as JSZip from 'jszip';
import { ForbiddenException } from '@nestjs/common';
import { QueueOutboxRepo } from '../src/database/repos/queue-outbox/queue-outbox.repo';
import { QueueOutboxService } from '../src/integrations/queue/outbox/queue-outbox.service';
import { up as createOutbox } from '../src/database/migrations/20260805T130000-queue-outbox';
import { up as allowNotificationDispatch } from '../src/database/migrations/20260809T140000-notification-dispatch-outbox';

const databaseUrl = process.env.DATABASE_TABLES_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
suite('Database tables PostgreSQL acceptance', () => {
  const schema = `database_tables_${randomUUID().replace(/-/g, '')}`;
  const workspaceId = randomUUID();
  const spaceId = randomUUID();
  const databaseId = randomUUID();
  const actorId = randomUUID();
  const assignedId = randomUUID();
  const ids = Array.from({ length: 1000 }, () => randomUUID());
  const propertyIds = Array.from({ length: 20 }, () => randomUUID());
  let db: Kysely<any>;
  let queryService: DatabaseViewQueryService;
  let service: DatabaseService;
  let cells: DatabaseCellRepo;
  let properties: DatabasePropertyRepo;
  let views: DatabaseViewRepo;
  let rowRepo: DatabaseRowRepo;
  const recordPageEvents = jest.fn(async (input: any) => {
    for (const pageId of input.pageIds) {
      await input.trx
        .insertInto('historyReceipts')
        .values({ pageId, changeData: input.changeData })
        .execute();
    }
  });
  const readable = new Set(ids.slice(100));
  let queryCount = 0;
  let baseline: { ms: number; queries: number };
  const actor = { id: actorId, workspaceId, locale: 'en-US' } as any;
  const input = () => ({
    databaseId,
    workspaceId,
    spaceId,
    readablePageIds: [...readable],
    properties: [
      { id: propertyIds[0], type: 'number' },
      {
        id: propertyIds[1],
        type: 'multi_select',
        settings: {
          options: [
            { value: 'a', label: 'Alpha' },
            { value: 'b', label: 'Beta' },
          ],
        },
      },
      { id: propertyIds[2], type: 'date' },
    ],
    state: normalizeDatabaseViewState({}),
  });

  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(target.hostname) ||
      !target.pathname.endsWith('_test')
    )
      throw new Error('An isolated localhost test database is required');
    const connection = postgres(databaseUrl!, {
      max: 4,
      onnotice: () => {},
      connection: { search_path: schema },
    });
    db = new Kysely<any>({
      dialect: new PostgresJSDialect({ postgres: connection }),
      plugins: [new CamelCasePlugin()],
      log: (event) => {
        if (event.level === 'query') queryCount += 1;
      },
    });
    await db.schema.createSchema(schema).execute();
    await sql`create function gen_uuid_v7() returns uuid language sql as 'select gen_random_uuid()'`.execute(
      db,
    );
    await sql`create table workspaces(id uuid primary key)`.execute(db);
    await sql`create table users(id uuid primary key, workspace_id uuid, name text, email text, deleted_at timestamptz, deactivated_at timestamptz)`.execute(
      db,
    );
    await sql`create table spaces(id uuid primary key, workspace_id uuid, name text, slug text, description text, settings jsonb default '{}')`.execute(
      db,
    );
    await sql`create table pages(id uuid primary key, title text, slug_id text, icon text, content jsonb, parent_page_id uuid, position text, workspace_id uuid, space_id uuid, settings jsonb default '{}', deleted_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now(), last_updated_by_id uuid)`.execute(
      db,
    );
    await sql`create table labels(id uuid primary key, space_id uuid, name text)`.execute(
      db,
    );
    await sql`create table page_labels(page_id uuid, label_id uuid)`.execute(
      db,
    );
    await sql`create table attachments(id uuid primary key, workspace_id uuid, page_id uuid, deleted_at timestamptz, file_name text, mime_type text, file_size bigint)`.execute(
      db,
    );
    await sql`create table history_receipts(page_id uuid, change_data jsonb)`.execute(
      db,
    );
    await createDatabaseTables(db);
    await sql`alter table databases add column page_id uuid, add column description_content jsonb`.execute(
      db,
    );
    await addRevisions(db);
    await addViewRowOrder(db);
    await addComputedProperties(db);
    await addKeyProperties(db);
    await sql`create table ai_runs(id uuid primary key, user_id uuid, workspace_id uuid, space_id uuid, page_id uuid, database_context jsonb, status text, sequence integer default 1, heartbeat_at timestamptz, enqueued_at timestamptz, updated_at timestamptz)`.execute(
      db,
    );
    await sql`create table ai_run_steps(id uuid primary key, run_id uuid, tool_name text, status text, arguments jsonb, result jsonb, target_page_id uuid, decided_by_id uuid, error_code text, error_message text, updated_at timestamptz)`.execute(
      db,
    );
    await createOutbox(db);
    await allowNotificationDispatch(db);
    await db.insertInto('workspaces').values({ id: workspaceId }).execute();
    await db
      .insertInto('spaces')
      .values({
        id: spaceId,
        workspaceId,
        name: 'Synthetic space',
        slug: 'synthetic',
      })
      .execute();
    await db
      .insertInto('users')
      .values([
        { id: actorId, workspaceId, name: 'Synthetic actor' },
        { id: assignedId, workspaceId, name: 'Synthetic assignee' },
      ])
      .execute();
    await db
      .insertInto('pages')
      .values(
        ids.map((id, index) => ({
          id,
          title: `Row ${index}`,
          slugId: id,
          position: String(index).padStart(5, '0'),
          workspaceId,
          spaceId,
        })),
      )
      .execute();
    await db
      .insertInto('databases')
      .values({
        id: databaseId,
        name: 'Synthetic database',
        workspaceId,
        spaceId,
      })
      .execute();
    await db
      .insertInto('databaseProperties')
      .values(
        propertyIds.map((id, index) => ({
          id,
          databaseId,
          workspaceId,
          name: `Field ${index}`,
          position: index,
          type:
            index === 0
              ? 'number'
              : index === 1
                ? 'multi_select'
                : index === 2
                  ? 'date'
                  : index === 3
                    ? 'user'
                    : index === 4
                      ? 'url'
                      : index === 5
                        ? 'email'
                        : index === 6
                          ? 'phone'
                          : 'multiline_text',
          settings:
            index === 1
              ? {
                  options: [
                    { value: 'a', label: 'Alpha' },
                    { value: 'b', label: 'Beta' },
                  ],
                }
              : null,
        })),
      )
      .execute();
    await db
      .insertInto('databaseRows')
      .values(ids.map((pageId) => ({ pageId, databaseId, workspaceId })))
      .execute();
    const records = ids.flatMap((pageId, index) =>
      propertyIds.map((propertyId, field) => ({
        pageId,
        propertyId,
        databaseId,
        workspaceId,
        value: sql`${JSON.stringify(field === 0 ? index : field === 1 ? (index % 2 ? ['a', 'b'] : ['a']) : field === 2 ? { start: index % 2 ? '2026-10-13' : '2026-10-12' } : field === 3 ? null : field === 4 ? 'https://example.test' : field === 5 ? 'synthetic@example.test' : field === 6 ? '+1 555 0100' : `Value ${index}`)}::text::jsonb`,
      })),
    );
    for (let index = 0; index < records.length; index += 1000)
      await db
        .insertInto('databaseCells')
        .values(records.slice(index, index + 1000))
        .execute();
    const databaseRepo = new DatabaseRepo(db as any);
    rowRepo = new DatabaseRowRepo(db as any);
    cells = new DatabaseCellRepo(db as any);
    properties = new DatabasePropertyRepo(db as any);
    views = new DatabaseViewRepo(db as any);
    queryService = new DatabaseViewQueryService(db as any, rowRepo);
    service = new DatabaseService(
      databaseRepo,
      rowRepo,
      cells,
      properties,
      views,
      {
        findById: async (id) =>
          db
            .selectFrom('pages')
            .selectAll()
            .where('id', '=', id)
            .executeTakeFirst(),
      } as any,
      {} as any,
      {} as any,
      {
        findById: async (id) => ({
          id,
          name: 'Synthetic assignee',
          workspaceId,
        }),
      } as any,
      { createForUser: async () => ({ cannot: () => false }) } as any,
      {
        assertCanReadPage: async () => {},
        assertCanWritePage: async (page) => {
          if (!readable.has(page.id)) throw new ForbiddenException();
        },
        getSidebarAccessSnapshot: async () => ({
          readablePageIds: readable,
          writablePageIds: readable,
        }),
        getAssignableSpaceUserIds: async () => new Set([actorId, assignedId]),
      } as any,
      {
        enqueuePageEvents: async () => {},
        recordPageEvents,
      } as any,
      {} as any,
      db as any,
      queryService,
      undefined,
      undefined,
      new QueueOutboxService(
        db as any,
        new QueueOutboxRepo(db as any),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      ),
    );
    queryCount = 0;
    const start = performance.now();
    await rowRepo.findByDatabaseIdPaginated(databaseId, workspaceId, spaceId, {
      limit: 100,
      readablePageIds: [...readable],
    });
    baseline = { ms: performance.now() - start, queries: queryCount };
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await db.schema.dropSchema(schema).cascade().execute();
      await db.destroy();
    }
  });

  it('applies ACL before pagination and computes global totals over 900 accessible rows', async () => {
    const view = input();
    view.state.calculations = {
      [propertyIds[0]]: 'sum',
      [propertyIds[2]]: 'earliest',
    };
    const rowPageIds = await rowRepo.findReadableRowPageIds(
      databaseId,
      workspaceId,
      spaceId,
      [ids[101], ids[103], randomUUID()],
    );
    expect(rowPageIds.sort()).toEqual([ids[101], ids[103]].sort());
    const page = await queryService.list(view, { limit: 100 });
    expect(page.items).toHaveLength(100);
    expect(page.items[0].pageId).toBe(ids[100]);
    const summary = await queryService.summary(view);
    expect(summary.count).toBe(900);
    expect(summary.values[propertyIds[0]]).toBe(494550);
    expect(summary.values[propertyIds[2]]).toBe('2026-10-12');
  });

  it('returns the same authorized rows through legacy filters, view pagination and row context', async () => {
    const filter = { propertyId: propertyIds[0], operator: 'lt', value: 102 };
    const viewState = JSON.stringify({
      filter: { conjunction: 'and', conditions: [filter] },
    });
    const all = await service.listRows(databaseId, actor, workspaceId, {
      viewState,
    });
    expect(all).toMatchObject([
      { pageId: ids[100], canWrite: true },
      { pageId: ids[101], canWrite: true },
    ]);
    const first = await service.listRows(databaseId, actor, workspaceId, {
      limit: 1,
      viewState,
    });
    if (Array.isArray(first)) throw new Error('Expected paginated rows');
    expect(first.items).toMatchObject([{ pageId: ids[100], canWrite: true }]);
    expect(first.hasMore).toBe(true);
    const second = await service.listRows(databaseId, actor, workspaceId, {
      limit: 1,
      cursor: first.nextCursor,
      viewState,
    });
    expect(second).toMatchObject({
      items: [{ pageId: ids[101] }],
      hasMore: false,
    });
    const legacy = await service.listRows(databaseId, actor, workspaceId, {
      filters: JSON.stringify([
        { propertyId: propertyIds[7], operator: 'equals', value: 'Value 100' },
      ]),
    });
    expect(legacy).toMatchObject([{ pageId: ids[100], canWrite: true }]);
    const context = await service.getRowContextByPage(
      ids[100],
      actor,
      workspaceId,
    );
    expect(context.row.pageId).toBe(ids[100]);
    const keyPropertyIds = [propertyIds[2], propertyIds[0]];
    await service.updateDatabase(
      databaseId,
      { keyPropertyIds, expectedKeyPropertyIds: null },
      actor,
      workspaceId,
    );
    expect(
      (await service.getRowContextByPage(ids[100], actor, workspaceId)).database
        .keyPropertyIds,
    ).toEqual(keyPropertyIds);
    await expect(
      service.updateDatabase(
        databaseId,
        { keyPropertyIds: [randomUUID()] },
        actor,
        workspaceId,
      ),
    ).rejects.toThrow('Invalid key properties');
    await service.updateDatabase(
      databaseId,
      { keyPropertyIds: null },
      actor,
      workspaceId,
    );
    expect(context.cells).toContainEqual(
      expect.objectContaining({ propertyId: propertyIds[0] }),
    );
  });

  it('keeps denied and AI-excluded row identifiers out of legacy AI pagination', async () => {
    const cursorDatabaseId = randomUUID();
    const rootId = randomUUID();
    const pageIds = Array.from({ length: 4 }, () => randomUUID());
    const rowIds = Array.from({ length: 4 }, () => randomUUID());
    const allowed = new Set([rootId, ...pageIds.slice(1)]);
    const excluded = new Set([pageIds[1]]);
    const pageAccess = {
      getSidebarAccessSnapshot: jest.fn(async () => ({
        readablePageIds: allowed,
      })),
    };
    const registry = new AiToolRegistryService(
      db as any,
      pageAccess as any,
      null as any,
      { getExcludedPageIds: async () => excluded } as any,
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
    );
    jest.spyOn(registry as any, 'getReadableDatabase').mockResolvedValue({
      id: cursorDatabaseId,
      pageId: rootId,
      spaceId,
      workspaceId,
    });
    jest.spyOn(registry as any, 'pageRootCitations').mockResolvedValue([]);
    try {
      await db
        .insertInto('pages')
        .values(
          [rootId, ...pageIds].map((id) => ({
            id,
            workspaceId,
            spaceId,
            title: 'Cursor fixture',
            slugId: id,
          })),
        )
        .execute();
      await db
        .insertInto('databases')
        .values({
          id: cursorDatabaseId,
          workspaceId,
          spaceId,
          pageId: rootId,
          name: 'Cursor fixture',
        })
        .execute();
      await db
        .insertInto('databaseRows')
        .values(
          pageIds.map((pageId, index) => ({
            id: rowIds[index],
            pageId,
            databaseId: cursorDatabaseId,
            workspaceId,
            updatedAt: new Date(`2026-10-01T0${4 - index}:00:00Z`),
          })),
        )
        .execute();
      for (const source of ['agent', 'mcp'] as const) {
        const context = { user: actor, workspaceId, spaceId, source } as any;
        const first = (
          await registry.execute(
            'listDatabaseRows',
            {
              databaseId: cursorDatabaseId,
              limit: 1,
            },
            context,
          )
        ).content as any;
        const anchor = first.nextCursor
          ? JSON.parse(
              Buffer.from(first.nextCursor, 'base64url').toString('utf8'),
            )
          : null;
        expect(anchor?.id).not.toBe(rowIds[0]);
        expect(anchor?.id).not.toBe(rowIds[1]);
        expect(first.items.map((row: any) => row.pageId)).toEqual([pageIds[2]]);
        expect(anchor?.id).toBe(rowIds[2]);
        const second = (
          await registry.execute(
            'listDatabaseRows',
            {
              databaseId: cursorDatabaseId,
              limit: 1,
              cursor: first.nextCursor,
            },
            context,
          )
        ).content as any;
        expect(second.items.map((row: any) => row.pageId)).toEqual([
          pageIds[3],
        ]);
        expect(second.nextCursor).toBeNull();
        expect(second.truncated).toBe(false);
      }
      allowed.clear();
      allowed.add(rootId);
      const empty = (
        await registry.execute(
          'listDatabaseRows',
          {
            databaseId: cursorDatabaseId,
            limit: 1,
          },
          { user: actor, workspaceId, spaceId, source: 'mcp' } as any,
        )
      ).content as any;
      expect(empty.items).toEqual([]);
      expect(empty.nextCursor).toBeNull();
      expect(empty.truncated).toBe(false);
    } finally {
      await db
        .deleteFrom('databaseRows')
        .where('databaseId', '=', cursorDatabaseId)
        .execute();
      await db
        .deleteFrom('databases')
        .where('id', '=', cursorDatabaseId)
        .execute();
      await db
        .deleteFrom('pages')
        .where('id', 'in', [rootId, ...pageIds])
        .execute();
    }
  });

  it('queries complete AI-allowed views and rolls approved cell batches back with their transaction', async () => {
    const root = await db
      .selectFrom('databases')
      .select('pageId')
      .where('id', '=', databaseId)
      .executeTakeFirstOrThrow();
    await db
      .updateTable('databases')
      .set({ pageId: ids[100] })
      .where('id', '=', databaseId)
      .execute();
    const excluded = new Set([ids[101]]);
    const ai = new AiDatabaseService(
      db as any,
      {
        getSidebarAccessSnapshot: async () => ({
          readablePageIds: readable,
          writablePageIds: readable,
        }),
      } as any,
      { getExcludedPageIds: async () => excluded } as any,
      queryService,
      service,
    );
    const state = normalizeDatabaseViewState({
      calculations: { [propertyIds[0]]: 'sum' },
    });
    const context = {
      user: actor,
      workspaceId,
      spaceId,
      currentPageId: ids[100],
      databaseContext: { databaseId, viewState: state, selectedPageIds: [] },
    };
    try {
      const total: any = await ai.read({ databaseId }, context, true);
      expect(total.count).toBe(899);
      expect(total.values[propertyIds[0]]).toBe(494449);
      const selection = {
        ...context,
        databaseContext: {
          ...context.databaseContext,
          selectedPageIds: [ids[902], ids[903]],
        },
      };
      const before = await cells.findByDatabaseAndPage(databaseId, ids[902]);
      const current = before.find((cell) => cell.propertyId === propertyIds[0]);
      const proposal = await ai.propose(
        {
          databaseId,
          rows: [
            {
              pageId: ids[902],
              cells: [
                {
                  propertyId: propertyIds[0],
                  expectedRevision: current.revision,
                  value: 9999,
                },
              ],
            },
          ],
        },
        selection,
      );
      await expect(
        db.transaction().execute(async (trx) => {
          expect(
            (
              await ai.apply(
                proposal.writeProposal.operation,
                selection,
                trx as any,
              )
            ).updatedRows,
          ).toEqual([ids[902]]);
          throw new Error('synthetic pre-commit failure');
        }),
      ).rejects.toThrow('synthetic pre-commit failure');
      expect(
        (await cells.findByDatabaseAndPage(databaseId, ids[902])).find(
          (cell) => cell.propertyId === propertyIds[0],
        ),
      ).toMatchObject({ value: current.value, revision: current.revision });
      const applied = await db
        .transaction()
        .execute((trx) =>
          ai.apply(proposal.writeProposal.operation, selection, trx as any),
        );
      expect(applied.updatedRows).toEqual([ids[902]]);
      const replay = await db
        .transaction()
        .execute((trx) =>
          ai.apply(proposal.writeProposal.operation, selection, trx as any),
        );
      expect(replay.updatedRows).toEqual([]);
      expect(replay.failedRows).toEqual([
        { pageId: ids[902], code: 'conflict' },
      ]);
      await cells.upsertCell({
        databaseId,
        pageId: ids[902],
        propertyId: propertyIds[0],
        value: current.value,
        workspaceId,
        createdById: actorId,
        updatedById: actorId,
      });
    } finally {
      await db
        .updateTable('databases')
        .set({ pageId: root.pageId })
        .where('id', '=', databaseId)
        .execute();
    }
  });

  it('uses numerical multi-sort and has no duplicates across page boundaries', async () => {
    const view = input();
    view.state.sorts = [
      { propertyId: propertyIds[0], direction: 'desc' },
      { propertyId: 'title', direction: 'asc' },
    ];
    const first = await queryService.list(view, { limit: 100 });
    const second = await queryService.list(view, {
      limit: 100,
      cursor: first.nextCursor,
    });
    expect(first.items[0].pageId).toBe(ids[999]);
    expect(second.items[0].pageId).toBe(ids[899]);
    expect(
      new Set([...first.items, ...second.items].map((row) => row.pageId)).size,
    ).toBe(200);
  });

  it('seeks record neighbors outside loaded pages using the same sort, filter and ACL', async () => {
    const view = input();
    view.state.sorts = [{ propertyId: propertyIds[0], direction: 'desc' }];
    expect(
      (
        await queryService.list(view, {
          neighborOf: ids[800],
          neighborDirection: 'previous',
        })
      ).items[0].pageId,
    ).toBe(ids[801]);
    expect(
      (
        await queryService.list(view, {
          neighborOf: ids[800],
          neighborDirection: 'next',
        })
      ).items[0].pageId,
    ).toBe(ids[799]);
    expect(
      (
        await queryService.list(view, {
          neighborOf: ids[50],
          neighborDirection: 'next',
        })
      ).items,
    ).toEqual([]);
    view.state.filter = {
      conjunction: 'and',
      conditions: [{ propertyId: propertyIds[0], operator: 'gt', value: 850 }],
    };
    expect(
      (
        await queryService.list(view, {
          neighborOf: ids[800],
          neighborDirection: 'next',
        })
      ).items,
    ).toEqual([]);
    expect(
      (
        await queryService.list(view, {
          neighborOf: ids[851],
          neighborDirection: 'next',
        })
      ).items,
    ).toEqual([]);
  });

  it('supports nested OR filters and tag groups without double-counting global totals', async () => {
    const view = input();
    view.state.groupBy = propertyIds[1];
    view.state.filter = {
      conjunction: 'and',
      conditions: [
        {
          conjunction: 'or',
          conditions: [
            { propertyId: propertyIds[0], operator: 'equals', value: 102 },
            { propertyId: propertyIds[0], operator: 'equals', value: 103 },
          ],
        },
      ],
    };
    const summary = await queryService.summary(view);
    expect(summary.count).toBe(2);
    expect(summary.groups.map((group) => [group.label, group.count])).toEqual([
      ['Alpha', 2],
      ['Beta', 1],
    ]);
    const beta = await queryService.list(
      { ...view, groupKey: JSON.stringify('b') },
      { limit: 100 },
    );
    expect(beta.items.map((row) => row.pageId)).toEqual([ids[103]]);
  });

  it('filters legacy encoded text and references through read-only normalization', async () => {
    await cells.upsertCell({
      databaseId,
      workspaceId,
      pageId: ids[110],
      propertyId: propertyIds[7],
      value: JSON.stringify('legacy text'),
    });
    const view = input();
    view.properties.push({ id: propertyIds[7], type: 'multiline_text' });
    view.state.filter = {
      conjunction: 'and',
      conditions: [
        {
          propertyId: propertyIds[7],
          operator: 'equals',
          value: 'legacy text',
        },
      ],
    };
    expect(
      (await queryService.list(view, { limit: 100 })).items.map(
        (row) => row.pageId,
      ),
    ).toEqual([ids[110]]);
    expect(
      (await cells.findByDatabaseAndPage(databaseId, ids[110])).find(
        (cell) => cell.propertyId === propertyIds[7],
      ).value,
    ).toBe(JSON.stringify('legacy text'));
  });

  it('commits AI cells with their step receipt and never replays a committed approval', async () => {
    const root = await db
      .selectFrom('databases')
      .select('pageId')
      .where('id', '=', databaseId)
      .executeTakeFirstOrThrow();
    await db
      .updateTable('databases')
      .set({ pageId: ids[100] })
      .where('id', '=', databaseId)
      .execute();
    const selected = ids[970];
    const before = (
      await cells.findByDatabaseAndPage(databaseId, selected)
    ).find((cell) => cell.propertyId === propertyIds[0])!;
    const access = {
      getSidebarAccessSnapshot: async () => ({
        readablePageIds: readable,
        writablePageIds: readable,
      }),
    } as any;
    const databases = new AiDatabaseService(
      db as any,
      access,
      { getExcludedPageIds: async () => new Set() } as any,
      queryService,
      service,
    );
    const context = {
      user: actor,
      workspaceId,
      spaceId,
      currentPageId: ids[100],
      databaseContext: {
        databaseId,
        viewState: normalizeDatabaseViewState({}),
        selectedPageIds: [selected],
      },
    };
    const proposal = await databases.propose(
      {
        databaseId,
        rows: [
          {
            pageId: selected,
            cells: [
              {
                propertyId: propertyIds[0],
                value: 77,
                expectedRevision: before.revision,
              },
            ],
          },
        ],
      },
      context,
    );
    const runId = randomUUID(),
      stepId = randomUUID();
    const executor = new AiRunStepService(
      db as any,
      {
        enqueue: async () => true,
        assertRunSourcesAccessible: async () => {},
      } as any,
      { emitStep: () => {}, emitStatus: () => {} } as any,
      {} as any,
      access,
      {} as any,
      {} as any,
      {
        assertRunToolAllowed: async () => ({
          writeClass: 'write',
          targetScope: 'current_database',
          approvalMode: 'database_cell_revisions',
        }),
      } as any,
      { assertRunProfileCurrent: async () => {} } as any,
      databases,
    );
    try {
      await db
        .insertInto('aiRuns')
        .values({
          id: runId,
          userId: actorId,
          workspaceId,
          spaceId,
          pageId: ids[100],
          databaseContext: sql`${JSON.stringify(context.databaseContext)}::text::jsonb`,
          status: 'awaiting_approval',
        })
        .execute();
      await db
        .insertInto('aiRunSteps')
        .values({
          id: stepId,
          runId,
          toolName: 'proposeDatabaseCells',
          status: 'approved',
          arguments: sql`${JSON.stringify({ ...proposal.writeProposal.operation, pageId: ids[100] })}::text::jsonb`,
          result: sql`${JSON.stringify(proposal.content)}::text::jsonb`,
          targetPageId: ids[100],
          decidedById: actorId,
        })
        .execute();
      const transaction = db.transaction.bind(db);
      const injection = jest.spyOn(db, 'transaction').mockImplementationOnce(
        () =>
          ({
            execute: (fn) =>
              transaction().execute(async (trx) => {
                const update = trx.updateTable.bind(trx);
                (trx as any).updateTable = (table) => {
                  if (table === 'aiRunSteps')
                    throw new Error('Synthetic crash before receipt commit');
                  return update(table);
                };
                return fn(trx);
              }),
          }) as any,
      );
      await expect(
        (executor as any).recoverApprovedStep(runId, stepId),
      ).rejects.toThrow('Synthetic crash before receipt commit');
      injection.mockRestore();
      expect(
        (await cells.findByDatabaseAndPage(databaseId, selected)).find(
          (cell) => cell.propertyId === propertyIds[0],
        ),
      ).toMatchObject({ value: before.value, revision: before.revision });
      await (executor as any).recoverApprovedStep(runId, stepId);
      const after = (
        await cells.findByDatabaseAndPage(databaseId, selected)
      ).find((cell) => cell.propertyId === propertyIds[0]);
      expect(after).toMatchObject({ value: 77, revision: before.revision + 1 });
      const receipt = await db
        .selectFrom('aiRunSteps')
        .selectAll()
        .where('id', '=', stepId)
        .executeTakeFirstOrThrow();
      expect(receipt.result).toMatchObject({
        applied: true,
        updatedRows: [selected],
        failedRows: [],
      });
      expect(
        await (executor as any).recoverApprovedStep(runId, stepId),
      ).toBeUndefined();
      await db
        .updateTable('aiRuns')
        .set({ status: 'awaiting_approval' })
        .where('id', '=', runId)
        .execute();
      expect(
        await (executor as any).recoverApprovedStep(runId, stepId),
      ).toBeUndefined();
      expect(
        (
          await db
            .selectFrom('aiRuns')
            .selectAll()
            .where('id', '=', runId)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe('awaiting_approval');
      expect(
        (await cells.findByDatabaseAndPage(databaseId, selected)).find(
          (cell) => cell.propertyId === propertyIds[0],
        )?.revision,
      ).toBe(before.revision + 1);
    } finally {
      await db
        .updateTable('databases')
        .set({ pageId: root.pageId })
        .where('id', '=', databaseId)
        .execute();
      await db
        .updateTable('databaseCells')
        .set({ value: before.value, revision: before.revision })
        .where('id', '=', before.id)
        .execute();
      await db.deleteFrom('aiRunSteps').where('runId', '=', runId).execute();
      await db.deleteFrom('aiRuns').where('id', '=', runId).execute();
    }
  });

  it('exports complete linked views with independent source access and hides them publicly', async () => {
    const content = {
      type: 'doc',
      content: [{ type: 'databaseEmbed', attrs: { databaseId } }],
    };
    const access = {
      getSidebarAccessSnapshot: async () => ({ readablePageIds: readable }),
    } as any;
    const original = await db
      .selectFrom('databases')
      .select('pageId')
      .where('id', '=', databaseId)
      .executeTakeFirstOrThrow();
    await db
      .updateTable('databases')
      .set({ pageId: ids[100] })
      .where('id', '=', databaseId)
      .execute();
    try {
      const publicSnapshot = await materializeDatabaseEmbeds(
        content,
        db as any,
        access,
      );
      expect(JSON.stringify(publicSnapshot)).not.toContain(
        'Synthetic database',
      );
      const denied = await materializeDatabaseEmbeds(
        content,
        db as any,
        {
          getSidebarAccessSnapshot: async () => ({
            readablePageIds: new Set(),
          }),
        } as any,
        actor,
      );
      expect(JSON.stringify(denied)).not.toContain('Row 100');
      const snapshot = await materializeDatabaseEmbeds(
        content,
        db as any,
        access,
        actor,
      );
      const table = snapshot.content.find((n) => n.type === 'table');
      expect(table.content).toHaveLength(901);
      expect(
        table.content
          .slice(1)
          .map((row) => row.content[0].content[0].content[0].text),
      ).not.toContain('Row 0');
    } finally {
      await db
        .updateTable('databases')
        .set({ pageId: original.pageId })
        .where('id', '=', databaseId)
        .execute();
    }
  });

  it('keeps a view-specific order across pages, rejects stale moves and protects format 3', async () => {
    const selected = ids.slice(930, 933);
    const previous = await db
      .selectFrom('pages')
      .select(['id', 'position', 'title'])
      .where('id', 'in', selected)
      .execute();
    for (const [index, id] of selected.entries())
      await db
        .updateTable('pages')
        .set({ title: `Orderable ${index}`, position: `a${index}` })
        .where('id', '=', id)
        .execute();
    const config = normalizeDatabaseViewState({
      version: 3,
      columnOrder: [propertyIds[0]],
      columnWidths: { [propertyIds[0]]: 310 },
      filter: {
        conjunction: 'and',
        conditions: [
          { propertyId: 'title', operator: 'contains', value: 'Orderable' },
        ],
      },
    });
    const view = await service.createView(
      databaseId,
      { name: 'Ordered', type: 'table', config },
      actor,
      workspaceId,
    );
    try {
      await service.moveViewRow(
        databaseId,
        view.id,
        {
          pageId: selected[2],
          beforePageId: selected[1],
          expectedPosition: 'a2',
          expectedViewRevision: view.revision,
        },
        actor,
        workspaceId,
      );
      const request = { ...input(), state: config, viewId: view.id };
      const first = await queryService.list(request, { limit: 2 });
      const next = await queryService.list(request, {
        limit: 2,
        cursor: first.nextCursor,
      });
      expect([...first.items, ...next.items].map((r: any) => r.pageId)).toEqual(
        [selected[0], selected[2], selected[1]],
      );
      await expect(
        service.moveViewRow(
          databaseId,
          view.id,
          {
            pageId: selected[2],
            beforePageId: selected[0],
            expectedPosition: 'a2',
            expectedViewRevision: view.revision,
          },
          actor,
          workspaceId,
        ),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.updateView(
          databaseId,
          view.id,
          {
            config: normalizeDatabaseViewState({}),
            expectedRevision: view.revision,
          },
          actor,
          workspaceId,
        ),
      ).rejects.toMatchObject({ status: 409 });
      await service.updateView(
        databaseId,
        view.id,
        {
          config: {
            ...config,
            sorts: [{ propertyId: 'title', direction: 'asc' }],
          },
          expectedRevision: view.revision,
        },
        actor,
        workspaceId,
      );
      await expect(
        service.moveViewRow(
          databaseId,
          view.id,
          {
            pageId: selected[1],
            expectedPosition: 'a1',
            expectedViewRevision: view.revision + 1,
          },
          actor,
          workspaceId,
        ),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await db
        .deleteFrom('databaseViewRowPositions')
        .where('viewId', '=', view.id)
        .execute();
      await db.deleteFrom('databaseViews').where('id', '=', view.id).execute();
      for (const page of previous)
        await db
          .updateTable('pages')
          .set({ position: page.position, title: page.title })
          .where('id', '=', page.id)
          .execute();
    }
  });

  it('rejects stale cell and view revisions', async () => {
    const payload = {
      cells: [{ propertyId: propertyIds[0], value: 1234, expectedRevision: 1 }],
    };
    await service.batchUpdateRowCells(
      databaseId,
      ids[100],
      payload,
      actor,
      workspaceId,
    );
    expect(
      (await cells.findByDatabaseAndPage(databaseId, ids[100])).find(
        (cell) => cell.propertyId === propertyIds[0],
      )?.value,
    ).toBe(1234);
    await expect(
      service.batchUpdateRowCells(
        databaseId,
        ids[100],
        payload,
        actor,
        workspaceId,
      ),
    ).rejects.toMatchObject({ status: 409 });
    const created = await views.insertView({
      databaseId,
      workspaceId,
      name: 'View',
      type: 'table',
      config: null,
    });
    const results = await Promise.allSettled([
      views.updateView(created.id, { name: 'First' }, undefined, 1),
      views.updateView(created.id, { name: 'Second' }, undefined, 1),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      (
        results.find(
          (result) => result.status === 'rejected',
        ) as PromiseRejectedResult
      ).reason.status,
    ).toBe(409);
  });

  it('rolls back cells and notifications together when a later cell is invalid', async () => {
    const before = await cells.findByDatabaseAndPage(databaseId, ids[101]);
    await expect(
      service.batchUpdateRowCells(
        databaseId,
        ids[101],
        {
          cells: [
            { propertyId: propertyIds[3], value: { id: assignedId } },
            { propertyId: propertyIds[0], value: 'invalid number' },
          ],
        },
        actor,
        workspaceId,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(await cells.findByDatabaseAndPage(databaseId, ids[101])).toEqual(
      before,
    );
    expect(await db.selectFrom('queueOutbox').selectAll().execute()).toEqual(
      [],
    );
  });

  it('rolls back property type and all cells if conversion fails', async () => {
    const initial = await properties.findById(propertyIds[0]);
    const originalUpdate = cells.updateCell.bind(cells);
    let writes = 0;
    const failure = jest
      .spyOn(cells, 'updateCell')
      .mockImplementation(async (...args) => {
        if (++writes === 2) throw new Error('Synthetic conversion failure');
        return originalUpdate(...args);
      });
    await expect(
      service.updateProperty(
        databaseId,
        propertyIds[0],
        { type: 'multiline_text' },
        actor,
        workspaceId,
      ),
    ).rejects.toThrow('Synthetic conversion failure');
    failure.mockRestore();
    expect(await properties.findById(propertyIds[0])).toEqual(initial);
    expect(
      (await cells.findByDatabaseAndPage(databaseId, ids[0])).find(
        (cell) => cell.propertyId === propertyIds[0],
      )?.value,
    ).toBe(0);
  });

  it('allows exactly one concurrent writer for the same cell revision', async () => {
    const results = await Promise.allSettled(
      [1, 2].map((value) =>
        service.batchUpdateRowCells(
          databaseId,
          ids[115],
          {
            cells: [{ propertyId: propertyIds[0], value, expectedRevision: 1 }],
          },
          actor,
          workspaceId,
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      (
        results.find(
          (result) => result.status === 'rejected',
        ) as PromiseRejectedResult
      ).reason.status,
    ).toBe(409);
  });

  it('rechecks row ACL and reports partial failures without leaking restricted values', async () => {
    const before = await cells.findByDatabaseAndPage(databaseId, ids[0]);
    const result = await service.batchUpdateRows(
      databaseId,
      {
        rows: [
          {
            pageId: ids[0],
            operation: 'upsert_cells',
            cells: [{ propertyId: propertyIds[0], value: 888 }],
          },
          {
            pageId: ids[116],
            operation: 'upsert_cells',
            cells: [{ propertyId: propertyIds[0], value: 888 }],
          },
          {
            pageId: ids[117],
            operation: 'upsert_cells',
            cells: [{ propertyId: propertyIds[0], value: 'bad' }],
          },
        ],
      },
      actor,
      workspaceId,
    );
    expect(result.updatedRows).toEqual([ids[116]]);
    expect(result.failures).toEqual([
      { pageId: ids[0], code: 'forbidden' },
      { pageId: ids[117], code: 'invalid_value' },
    ]);
    expect(await cells.findByDatabaseAndPage(databaseId, ids[0])).toEqual(
      before,
    );
  });

  it('persists assignment dispatch in the real transactional outbox', async () => {
    await service.batchUpdateRowCells(
      databaseId,
      ids[118],
      { cells: [{ propertyId: propertyIds[3], value: { id: assignedId } }] },
      actor,
      workspaceId,
    );
    const entries = await db.selectFrom('queueOutbox').selectAll().execute();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: 'notification_dispatch',
      status: 'pending',
    });
    expect(entries[0].payload.jobData.candidateUserIds).toEqual([assignedId]);
  });

  it('sorts 2, 10, 100 numerically and preserves ties across cursors', async () => {
    for (const [offset, value] of [2, 10, 100, 100].entries())
      await cells.upsertCell({
        databaseId,
        workspaceId,
        pageId: ids[120 + offset],
        propertyId: propertyIds[0],
        value,
      });
    const view = input();
    view.state.filter = {
      conjunction: 'and',
      conditions: [
        { propertyId: 'title', operator: 'contains', value: 'Row 12' },
      ],
    };
    view.state.sorts = [{ propertyId: propertyIds[0], direction: 'asc' }];
    const first = await queryService.list(view, { limit: 3 });
    const second = await queryService.list(view, {
      limit: 3,
      cursor: first.nextCursor,
    });
    expect(first.items.map((row) => row.pageId)).toEqual(ids.slice(120, 123));
    expect(second.items[0].pageId).toBe(ids[123]);
  });

  it('filters timed dates by their local calendar day and validates ranges', async () => {
    await cells.upsertCell({
      databaseId,
      workspaceId,
      pageId: ids[150],
      propertyId: propertyIds[2],
      value: {
        start: '2026-10-12T21:00:00.000Z',
        end: '2026-10-13T21:00:00.000Z',
        timeZone: 'Europe/Moscow',
      } as any,
    });
    const view = input();
    view.state.filter = {
      conjunction: 'and',
      conditions: [
        {
          conjunction: 'or',
          conditions: [150, 151].map((index) => ({
            propertyId: 'title',
            operator: 'equals',
            value: `Row ${index}`,
          })),
        },
        {
          propertyId: propertyIds[2],
          operator: 'between',
          value: ['2026-10-13', '2026-10-14'],
        },
      ],
    };
    expect(
      (await queryService.list(view, { limit: 100 })).items.map(
        (row) => row.pageId,
      ),
    ).toEqual([ids[150], ids[151]]);
    await expect(
      service.batchUpdateRowCells(
        databaseId,
        ids[152],
        {
          cells: [
            {
              propertyId: propertyIds[2],
              value: { start: '2026-10-14', end: '2026-10-13' },
            },
          ],
        },
        actor,
        workspaceId,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('keeps a cell save behind atomic property conversion', async () => {
    let entered!: () => void;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const update = cells.updateCell.bind(cells);
    let first = true;
    const interception = jest
      .spyOn(cells, 'updateCell')
      .mockImplementation(async (...args) => {
        if (first) {
          first = false;
          entered();
          await gate;
        }
        return update(...args);
      });
    try {
      const conversion = service.updateProperty(
        databaseId,
        propertyIds[9],
        { type: 'number' },
        actor,
        workspaceId,
      );
      await locked;
      const save = service.batchUpdateRowCells(
        databaseId,
        ids[160],
        {
          cells: [
            { propertyId: propertyIds[9], value: 300, expectedRevision: 1 },
          ],
        },
        actor,
        workspaceId,
      );
      release();
      await conversion;
      await expect(save).rejects.toMatchObject({ status: 409 });
      const cell = (
        await cells.findByDatabaseAndPage(databaseId, ids[160])
      ).find((cell) => cell.propertyId === propertyIds[9]);
      expect(cell.value).toMatchObject({
        value: null,
        rawValueBeforeTypeChange: 'Value 160',
      });
    } finally {
      release();
      interception.mockRestore();
    }
  });

  it('measures a bounded number of queries for 1000 rows and 20 fields', async () => {
    queryCount = 0;
    const start = performance.now();
    await queryService.list(input(), { limit: 100 });
    const after = { ms: performance.now() - start, queries: queryCount };
    expect(after.queries).toBeLessThanOrEqual(baseline.queries + 1);
    const directory = resolve(process.cwd(), '../../artifacts/database');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      resolve(directory, 'postgres-results.json'),
      JSON.stringify(
        { rows: 1000, fields: 20, accessibleRows: 900, baseline, after },
        null,
        2,
      ),
    );
  });

  it('exports and imports legacy and V2 views with canonical values and remapped property identities', async () => {
    const rootId = randomUUID();
    await db
      .insertInto('pages')
      .values({
        id: rootId,
        title: 'Database root',
        slugId: rootId,
        workspaceId,
        spaceId,
      })
      .execute();
    await db
      .updateTable('databases')
      .set({ pageId: rootId })
      .where('id', '=', databaseId)
      .execute();
    const config = normalizeDatabaseViewState({
      sorts: [{ propertyId: propertyIds[0], direction: 'asc' }],
      groupBy: propertyIds[1],
      calculations: { [propertyIds[0]]: 'sum' },
      visibleColumns: { [propertyIds[2]]: false },
    });
    await views.insertView({
      databaseId,
      workspaceId,
      name: 'Version 2',
      type: 'table',
      config: config as any,
    });
    await views.insertView({
      databaseId,
      workspaceId,
      name: 'Legacy',
      type: 'table',
      config: {
        sortState: { propertyId: propertyIds[0], direction: 'asc' },
      } as any,
    });
    const exporter = new ExportService(
      {
        getPageAndDescendants: async () =>
          db.selectFrom('pages').selectAll().execute(),
      } as any,
      db as any,
      {} as any,
      {
        getAppUrl: () => 'http://127.0.0.1',
        getStorageDriver: () => 'local',
      } as any,
      {} as any,
      {} as any,
      {
        assertCanReadPage: async () => {},
        getEffectiveAccessForPages: async (pages) =>
          new Map(
            pages.map((page) => [
              page.id,
              {
                capabilities: {
                  canRead: page.id === rootId || readable.has(page.id),
                },
              },
            ]),
          ),
        getSidebarAccessSnapshot: async () => ({
          readablePageIds: new Set([rootId, ...readable]),
        }),
      } as any,
      {} as any,
    );
    jest.spyOn(exporter as any, 'zipPages').mockResolvedValue(undefined);
    const exported = await exporter.exportDatabaseArchive(databaseId, actor);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      exported.fileStream.on('data', (chunk) =>
        chunks.push(Buffer.from(chunk)),
      );
      exported.fileStream.on('end', resolve);
      exported.fileStream.on('error', reject);
    });
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    const data = JSON.parse(
      await zip.file('docmost-data.json').async('string'),
    );
    expect(data.databaseRows).toHaveLength(900);
    expect(data.databaseCells.every((cell) => readable.has(cell.pageId))).toBe(
      true,
    );
    const pageMap = new Map<string, string>(
      data.pages.map((page) => [page.id, randomUUID()]),
    );
    const propertyMap = new Map<string, string>(
      data.databaseProperties.map((property) => [property.id, randomUUID()]),
    );
    const importedId = randomUUID();
    await db
      .insertInto('pages')
      .values(
        data.pages.map((page) => ({
          id: pageMap.get(page.id),
          title: page.title,
          slugId: pageMap.get(page.id),
          workspaceId,
          spaceId,
        })),
      )
      .execute();
    const importer = new DocmostArchiveImportService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertTask: jest.fn() } as any,
    );
    await db.transaction().execute(async (trx) =>
      (importer as any).insertDatabases({
        data,
        fileTask: {
          id: randomUUID(),
          workspaceId,
          spaceId,
          creatorId: actorId,
        },
        pageIdMap: pageMap,
        slugIdMap: pageMap,
        databaseIdMap: new Map([[databaseId, importedId]]),
        propertyIdMap: propertyMap,
        attachmentIdMap: new Map(),
        userIdMap: new Map([
          [actorId, actorId],
          [assignedId, assignedId],
        ]),
        report: { skipped: { pageReferences: 0, userReferences: 0 } },
        trx,
      }),
    );
    const importedViews = await views.findByDatabaseId(importedId);
    const importedConfig: any = importedViews.find(
      (view) => view.name === 'Version 2',
    ).config;
    expect(importedConfig.groupBy).toBe(propertyMap.get(propertyIds[1]));
    expect(importedConfig.sorts[0].propertyId).toBe(
      propertyMap.get(propertyIds[0]),
    );
    expect(
      (importedViews.find((view) => view.name === 'Legacy').config as any)
        .sortState.propertyId,
    ).toBe(propertyMap.get(propertyIds[0]));
    const importedCells = await db
      .selectFrom('databaseCells')
      .selectAll()
      .where('databaseId', '=', importedId)
      .execute();
    const importedByKey = new Map(
      importedCells.map((cell) => [
        `${cell.pageId}:${cell.propertyId}`,
        cell.value,
      ]),
    );
    expect(importedCells).toHaveLength(data.databaseCells.length);
    for (const original of data.databaseCells)
      expect(
        importedByKey.get(
          `${pageMap.get(original.pageId)}:${propertyMap.get(original.propertyId)}`,
        ),
      ).toEqual(original.value);
  }, 60_000);

  it('evaluates row formulas consistently in values, filters, cursor sorting and full-view totals', async () => {
    const selected = ids.slice(100, 115);
    const original = await db
      .selectFrom('databaseCells')
      .select(['pageId', 'value'])
      .where('databaseId', '=', databaseId)
      .where('propertyId', '=', propertyIds[0])
      .where('pageId', 'in', selected)
      .execute();
    const source = new Map(
      original.map((cell) => [cell.pageId, Number(cell.value)]),
    );
    const formulaId = randomUUID();
    const request: any = { ...input(), readablePageIds: selected };
    request.properties.push({
      id: formulaId,
      type: 'formula',
      settings: {
        languageVersion: 1,
        resultType: 'number',
        expression: `if(gt(prop("${propertyIds[0]}"), 103), multiply(prop("${propertyIds[0]}"), 2), add(prop("${propertyIds[0]}"), 1))`,
      },
    });
    request.state = queryService.validateState(
      {
        filter: {
          conjunction: 'and',
          conditions: [{ propertyId: formulaId, operator: 'gt', value: 104 }],
        },
        sorts: [{ propertyId: formulaId, direction: 'desc' }],
        calculations: { [formulaId]: 'sum' },
      },
      request.properties,
    );
    const calculate = (value: number) => (value > 103 ? value * 2 : value + 1);
    const expected = selected
      .map((pageId) => ({ pageId, value: calculate(source.get(pageId)!) }))
      .filter((row) => row.value > 104)
      .sort((a, b) => b.value - a.value || a.pageId.localeCompare(b.pageId));
    const first = await queryService.list(request, { limit: 4 });
    const next = await queryService.list(request, {
      limit: 4,
      cursor: first.nextCursor,
    });
    const observed = [...first.items, ...next.items];
    expect(observed.map((row) => row.pageId)).toEqual(
      expected.slice(0, 8).map((row) => row.pageId),
    );
    expect(
      observed.map(
        (row) => row.cells.find((cell) => cell.propertyId === formulaId).value,
      ),
    ).toEqual(expected.slice(0, 8).map((row) => row.value));
    const summary = await queryService.summary(request);
    expect(summary.count).toBe(expected.length);
    expect(summary.values[formulaId]).toBe(
      expected.reduce((total, row) => total + row.value, 0),
    );
  });

  it('reports formula errors separately from successful sums and keeps date and title operations bounded', async () => {
    const zero = randomUUID(),
      invalidDate = randomUUID(),
      title = randomUUID(),
      date = randomUUID();
    const request: any = { ...input(), readablePageIds: ids.slice(100, 103) };
    request.properties.push(
      {
        id: zero,
        type: 'formula',
        settings: {
          languageVersion: 1,
          resultType: 'number',
          expression: 'divide(1, 0)',
        },
      },
      {
        id: invalidDate,
        type: 'formula',
        settings: {
          languageVersion: 1,
          resultType: 'date',
          expression: 'date("2026-02-30")',
        },
      },
      {
        id: title,
        type: 'formula',
        settings: {
          languageVersion: 1,
          resultType: 'text',
          expression: 'concat(prop("title"), " value")',
        },
      },
      {
        id: date,
        type: 'formula',
        settings: {
          languageVersion: 1,
          resultType: 'date',
          expression: 'dateAdd(date("2026-10-31"), 1)',
        },
      },
    );
    request.state = queryService.validateState(
      { calculations: { [zero]: 'sum', [invalidDate]: 'latest' } },
      request.properties,
    );
    const result = await queryService.list(request, { limit: 10 });
    const values = new Map(
      result.items[0].cells.map((cell) => [cell.propertyId, cell.value]),
    );
    expect(values.get(zero)).toEqual({ error: 'division_by_zero' });
    expect(values.get(invalidDate)).toEqual({ error: 'invalid_date' });
    expect(values.get(title)).toBe(`${result.items[0].page.title} value`);
    expect(values.get(date)).toEqual({ start: '2026-11-01' });
    expect(await queryService.summary(request)).toMatchObject({
      count: 3,
      values: { [zero]: null, [invalidDate]: null },
      errors: { [zero]: 3, [invalidDate]: 3 },
    });
  });

  it('validates formula dependency changes and blocks writes to computed fields even when clearing a cell', async () => {
    await db
      .updateTable('databases')
      .set({ pageId: ids[100] })
      .where('id', '=', databaseId)
      .execute();
    const formula = await service.createProperty(
      databaseId,
      {
        name: 'Computed budget',
        type: 'formula',
        contractVersion: 4,
        settings: {
          languageVersion: 1,
          resultType: 'number',
          expression: `multiply(prop("${propertyIds[0]}"), 2)`,
        },
      },
      actor,
      workspaceId,
    );
    try {
      await expect(
        service.updateProperty(
          databaseId,
          propertyIds[0],
          { type: 'multiline_text' },
          actor,
          workspaceId,
        ),
      ).rejects.toThrow('type');
      await expect(
        service.deleteProperty(databaseId, propertyIds[0], actor, workspaceId),
      ).rejects.toThrow('missing');
      await expect(
        service.batchUpdateRowCells(
          databaseId,
          ids[995],
          {
            contractVersion: 4,
            cells: [
              { propertyId: formula.id, value: null, operation: 'delete' },
            ],
          },
          actor,
          workspaceId,
        ),
      ).rejects.toThrow('read-only');
      await expect(
        service.updateProperty(
          databaseId,
          formula.id,
          { name: 'Old client rename' },
          actor,
          workspaceId,
        ),
      ).rejects.toThrow('Refresh');
      expect((await properties.findById(propertyIds[0])).type).toBe('number');
    } finally {
      await service.deleteProperty(databaseId, formula.id, actor, workspaceId);
    }
  });

  it('preserves multiple participants, validates new assignments and computes membership groups without duplicate global counts', async () => {
    const original = await cells.findByDatabaseAndPage(databaseId, ids[996]);
    const before = original.find((cell) => cell.propertyId === propertyIds[3]);
    const payload = {
      contractVersion: 4 as const,
      cells: [
        {
          propertyId: propertyIds[3],
          value: [{ id: actorId }, { id: assignedId }],
          expectedRevision: before.revision,
        },
      ],
    };
    await service.batchUpdateRowCells(
      databaseId,
      ids[996],
      payload,
      actor,
      workspaceId,
    );
    const saved = (
      await cells.findByDatabaseAndPage(databaseId, ids[996])
    ).find((cell) => cell.propertyId === propertyIds[3]);
    expect(saved.value).toEqual(
      [{ id: actorId }, { id: assignedId }].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    );
    await expect(
      service.batchUpdateRowCells(
        databaseId,
        ids[996],
        { cells: [{ propertyId: propertyIds[3], operation: 'delete' }] },
        actor,
        workspaceId,
      ),
    ).rejects.toThrow('Refresh');
    await expect(
      service.batchUpdateRowCells(
        databaseId,
        ids[996],
        {
          contractVersion: 4,
          cells: [
            { propertyId: propertyIds[3], value: [{ id: randomUUID() }] },
          ],
        },
        actor,
        workspaceId,
      ),
    ).rejects.toThrow('active space member');
    const request: any = {
      ...input(),
      readablePageIds: [ids[996]],
      properties: await properties.findByDatabaseId(databaseId),
    };
    request.state = queryService.validateState(
      {
        groupBy: propertyIds[3],
        filter: {
          conjunction: 'and',
          conditions: [
            {
              propertyId: propertyIds[3],
              operator: 'equals',
              value: assignedId,
            },
          ],
        },
      },
      request.properties,
    );
    const summary = await queryService.summary(request);
    expect(summary.count).toBe(1);
    expect(summary.groups.map((group) => JSON.parse(group.key)).sort()).toEqual(
      [actorId, assignedId].sort(),
    );
    request.state.filter.conditions[0].operator = 'not_equals';
    expect((await queryService.summary(request)).count).toBe(0);
  });

  it('accepts only row-owned files, projects authoritative metadata and blocks legacy clients from clearing them', async () => {
    const file = await service.createProperty(
      databaseId,
      { name: 'Files', type: 'file', contractVersion: 4 },
      actor,
      workspaceId,
    );
    const owned = randomUUID(),
      foreign = randomUUID();
    await db
      .insertInto('attachments')
      .values([
        {
          id: owned,
          workspaceId,
          pageId: ids[997],
          fileName: 'Allowed document.txt',
          mimeType: 'text/plain',
          fileSize: 42,
        },
        {
          id: foreign,
          workspaceId,
          pageId: ids[998],
          fileName: 'Restricted document.txt',
          mimeType: 'text/plain',
          fileSize: 99,
        },
      ])
      .execute();
    try {
      await expect(
        service.batchUpdateRowCells(
          databaseId,
          ids[997],
          {
            contractVersion: 4,
            cells: [
              { propertyId: file.id, value: [{ attachmentId: foreign }] },
            ],
          },
          actor,
          workspaceId,
        ),
      ).rejects.toThrow('row page');
      await service.batchUpdateRowCells(
        databaseId,
        ids[997],
        {
          contractVersion: 4,
          cells: [{ propertyId: file.id, value: [{ attachmentId: owned }] }],
        },
        actor,
        workspaceId,
      );
      await expect(
        service.batchUpdateRowCells(
          databaseId,
          ids[997],
          { cells: [{ propertyId: file.id, operation: 'delete' }] },
          actor,
          workspaceId,
        ),
      ).rejects.toThrow('Refresh');
      const request: any = {
        ...input(),
        readablePageIds: [ids[997]],
        properties: await properties.findByDatabaseId(databaseId),
      };
      const result = await queryService.list(request, { limit: 1 });
      expect(
        result.items[0].cells.find((cell) => cell.propertyId === file.id).value,
      ).toEqual([
        {
          attachmentId: owned,
          name: 'Allowed document.txt',
          mimeType: 'text/plain',
          size: 42,
        },
      ]);
      await db
        .updateTable('attachments')
        .set({ deletedAt: new Date() })
        .where('id', '=', owned)
        .execute();
      request.state = queryService.validateState(
        {
          filter: {
            conjunction: 'and',
            conditions: [{ propertyId: file.id, operator: 'is_empty' }],
          },
        },
        request.properties,
      );
      expect((await queryService.summary(request)).count).toBe(1);
    } finally {
      await service.deleteProperty(databaseId, file.id, actor, workspaceId);
    }
  });

  it('derives system fields from current page and row mutations without persisted computed cells', async () => {
    const created = randomUUID(),
      modified = randomUUID(),
      modifiedBy = randomUUID();
    const before = Date.now();
    await service.batchUpdateRowCells(
      databaseId,
      ids[999],
      { cells: [{ propertyId: propertyIds[18], value: 'Metadata change' }] },
      actor,
      workspaceId,
    );
    const request: any = { ...input(), readablePageIds: [ids[999]] };
    request.properties.push(
      { id: created, type: 'created_at' },
      { id: modified, type: 'updated_at' },
      { id: modifiedBy, type: 'updated_by' },
    );
    const result = await queryService.list(request, { limit: 1 });
    const byId = new Map(
      result.items[0].cells.map((cell) => [cell.propertyId, cell]),
    );
    expect(
      Date.parse((byId.get(created) as any).value.start),
    ).toBeLessThanOrEqual(Date.now());
    expect(
      Date.parse((byId.get(modified) as any).value.start),
    ).toBeGreaterThanOrEqual(before);
    expect((byId.get(modifiedBy) as any).value).toEqual({
      id: actorId,
      name: 'Synthetic actor',
    });
    expect((byId.get(modified) as any).revision).toBe(0);
    expect(
      await db
        .selectFrom('databaseCells')
        .select('id')
        .where('propertyId', 'in', [created, modified, modifiedBy])
        .execute(),
    ).toEqual([]);
  });

  it('commits file retention history atomically and rolls back the cell when history fails', async () => {
    const file = await service.createProperty(
      databaseId,
      { name: 'Atomic files', type: 'file', contractVersion: 4 },
      actor,
      workspaceId,
    );
    const attachmentId = randomUUID();
    await db
      .insertInto('attachments')
      .values({
        id: attachmentId,
        workspaceId,
        pageId: ids[997],
        fileName: 'Retained.txt',
      })
      .execute();
    const mutate = (value: unknown) =>
      service.batchUpdateRowCells(
        databaseId,
        ids[997],
        { contractVersion: 4, cells: [{ propertyId: file.id, value }] },
        actor,
        workspaceId,
      );
    try {
      await mutate([{ attachmentId }]);
      recordPageEvents.mockImplementationOnce(async (input) => {
        await input.trx
          .insertInto('historyReceipts')
          .values({
            pageId: ids[997],
            changeData: { rejected: true },
          })
          .execute();
        throw new Error('Synthetic history storage failure');
      });
      await expect(mutate([])).rejects.toThrow(
        'Synthetic history storage failure',
      );
      expect(
        (await cells.findByDatabaseAndPage(databaseId, ids[997])).find(
          (cell) => cell.propertyId === file.id,
        )?.value,
      ).toEqual([{ attachmentId }]);
      const receiptsBefore = await db
        .selectFrom('historyReceipts')
        .select('changeData')
        .where('pageId', '=', ids[997])
        .execute();
      expect(
        receiptsBefore.some((receipt) => receipt.changeData.rejected),
      ).toBe(false);
      await mutate([]);
      const receipts = await db
        .selectFrom('historyReceipts')
        .select('changeData')
        .where('pageId', '=', ids[997])
        .execute();
      expect(
        receipts.some((receipt) =>
          receipt.changeData.changes?.some(
            (change) =>
              change.propertyId === file.id &&
              change.oldValue?.[0]?.attachmentId === attachmentId &&
              Array.isArray(change.newValue) &&
              change.newValue.length === 0,
          ),
        ),
      ).toBe(true);
    } finally {
      await service.deleteProperty(databaseId, file.id, actor, workspaceId);
    }
  });
});
