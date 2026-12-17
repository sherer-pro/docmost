jest.mock('lib0/decoding.js', () => ({ readVarString: jest.fn() }));
jest.mock('../src/core/ai/services/ai-run-step.service', () => ({}));
jest.mock('../src/core/ai/services/ai-run.service', () => ({}));

import { CamelCasePlugin, Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { postgres } from '../src/database/postgres-client';
import { AiQueueReconcilerService } from '../src/core/ai/services/ai-queue-reconciler.service';
import { AiAuxRunExecutionService } from '../src/core/ai/services/ai-aux-run-execution.service';

const databaseUrl = process.env.DATABASE_TABLES_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite('AI recovery predicates at the PostgreSQL write boundary', () => {
  let db: Kysely<any>;
  const cutoff = new Date('2026-01-02T00:00:00Z');
  const fresh = new Date(cutoff.getTime() + 1);
  const stale = new Date(cutoff.getTime() - 1);
  const lost = { reason: 'worker_lost', cutoff } as const;
  const unavailable = { reason: 'queue_unavailable', cutoff } as const;

  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(target.hostname) ||
      !target.pathname.endsWith('_test')
    ) {
      throw new Error('A dedicated local test database is required');
    }
    db = new Kysely({
      dialect: new PostgresJSDialect({
        postgres: postgres(databaseUrl!, {
          max: 1,
          connection: { search_path: 'pg_temp' },
        }),
      }),
      plugins: [new CamelCasePlugin()],
    });
    await sql`create temporary table ai_runs (
      id text primary key, status text, sequence int default 1, assistant_message_id text,
      heartbeat_at timestamptz, created_at timestamptz, completed_at timestamptz, updated_at timestamptz,
      cancel_requested_at timestamptz, error_code text, error_message text, finish_reason text,
      response_snapshot text, reasoning_snapshot text)`.execute(db);
    await sql`create temporary table ai_messages (
      id text primary key, status text, current_run_id text, content text, reasoning text,
      error_code text, error_message text, updated_at timestamptz)`.execute(db);
    await sql`create temporary table ai_aux_runs (
      like ai_runs including defaults, result_title text, input_tokens int, output_tokens int)`.execute(
      db,
    );
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('preserves a claimed run and renewed heartbeats and emits only for the stale winners', async () => {
    const events = { emitStatus: jest.fn() };
    const service = new AiQueueReconcilerService(
      db as any,
      null,
      null,
      events as any,
      null,
      null,
      null,
      null,
      null,
    ) as any;
    for (const id of [
      'claimed',
      'renewed',
      'cancel',
      'expired',
      'lost',
      'stopped',
    ]) {
      const cancel = ['cancel', 'stopped'].includes(id);
      const status = id === 'expired' ? 'queued' : 'running';
      await db
        .insertInto('aiRuns')
        .values({
          id,
          status,
          assistantMessageId: id,
          createdAt: stale,
          heartbeatAt: ['lost', 'stopped'].includes(id) ? stale : fresh,
          cancelRequestedAt: cancel ? stale : null,
        })
        .execute();
      await db
        .insertInto('aiMessages')
        .values({ id, currentRunId: id, status, content: 'partial' })
        .execute();
      for (let attempt = 0; attempt < 2; attempt++) {
        if (cancel) await service.cancelRun(id, cutoff);
        else
          await service.failRun(
            id,
            ['claimed', 'expired'].includes(id) ? unavailable : lost,
            'unavailable',
          );
      }
      const expected =
        id === 'stopped'
          ? 'cancelled'
          : ['expired', 'lost'].includes(id)
            ? 'failed'
            : 'running';
      const run = await db
        .selectFrom('aiRuns')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(run).toMatchObject({
        status: expected,
        sequence: expected === 'running' ? 1 : 2,
      });
      const message = await db
        .selectFrom('aiMessages')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(message).toMatchObject({ status: expected, content: 'partial' });
    }
    expect(events.emitStatus).toHaveBeenCalledTimes(3);
  });

  it('guards editor failure, cancellation and fallback titles even after the auxiliary read', async () => {
    const events = { emitEditorStatus: jest.fn() };
    const service = new AiAuxRunExecutionService(
      db as any,
      null,
      null,
      null,
      events as any,
      null,
      null,
    ) as any;
    for (const id of ['editor', 'title', 'cancelled', 'expired-title']) {
      const run = {
        id,
        status: 'running',
        heartbeatAt: fresh,
        createdAt: stale,
        cancelRequestedAt: id === 'cancelled' ? stale : null,
      };
      await db.insertInto('aiAuxRuns').values(run).execute();
      if (id.includes('title')) {
        await service.finishTitle(
          run,
          'fallback',
          true,
          { inputTokens: 0, outputTokens: 0 },
          id === 'title' ? lost : unavailable,
        );
      } else {
        await service.fail(run, 'worker_lost', '', lost);
      }
    }
    const rows = await db.selectFrom('aiAuxRuns').selectAll().execute();
    expect(rows).toHaveLength(4);
    for (const row of rows)
      expect(row).toMatchObject({
        status: 'running',
        sequence: 1,
        resultTitle: null,
      });
    expect(events.emitEditorStatus).not.toHaveBeenCalled();
  });
});
