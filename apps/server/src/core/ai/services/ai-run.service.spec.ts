jest.mock('lib0/decoding.js', () => ({ readVarString: jest.fn() }));

import { AiRunService } from './ai-run.service';
import { AiQueueProducer } from './ai-queue-producer';
import { AiSourceAccessChangedError } from './ai-source-access.service';

describe('AiRunService', () => {
  function createService(queue: any, db?: any) {
    const query: any = {
      set: jest.fn(() => query),
      where: jest.fn(() => query),
      execute: jest.fn(async () => undefined),
    };
    return new AiRunService(
      db ?? ({ updateTable: jest.fn(() => query) } as any),
      new AiQueueProducer(queue),
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertAccessible: jest.fn(async () => undefined) } as any,
    );
  }

  it('uses a deterministic Bull job id and a runId-only payload', async () => {
    const queue = {
      getJob: jest.fn(async () => undefined),
      add: jest.fn(async () => undefined),
    };
    const service = createService(queue);

    await expect(
      service.enqueue({ id: 'run-id', status: 'queued' } as any),
    ).resolves.toBe(true);
    expect(queue.add).toHaveBeenCalledWith(
      expect.any(String),
      { runId: 'run-id' },
      expect.objectContaining({ jobId: 'ai-run-run-id', attempts: 1 }),
    );
  });
  it('never reads raw tool steps after a database source is revoked', async () => {
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      execute: jest.fn(async () => [{ pageId: 'row' }]),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({}, db);
    jest.spyOn(service, 'getOwnedRun').mockResolvedValue({
      id: 'run',
      workspaceId: 'workspace',
      spaceId: 'space',
    } as any);
    (service as any).sourceAccess.assertAccessible.mockRejectedValueOnce(
      new AiSourceAccessChangedError(),
    );
    await expect(
      service.get('run', {} as any, {} as any),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'source_access_changed' },
    });
    expect(db.selectFrom).toHaveBeenCalledWith('aiRunSourceDependencies');
    expect(db.selectFrom).toHaveBeenCalledTimes(1);
  });

  it('keeps a queued run durable when Bull is unavailable', async () => {
    const service = createService({
      getJob: jest.fn(async () => undefined),
      add: jest.fn(async () => {
        throw new Error('Redis unavailable');
      }),
    });

    await expect(
      service.enqueue({ id: 'run-id', status: 'queued' } as any),
    ).resolves.toBe(false);
  });

  it('bounds a stalled lookup and lets reconciliation deliver without a late duplicate', async () => {
    jest.useFakeTimers();
    try {
      let finish!: () => void;
      const queue = {
        getJob: jest.fn().mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        ),
        add: jest.fn(),
      };
      const service = createService(queue);
      const run = { id: 'durable', status: 'queued' } as any;
      const stalled = service.enqueue(run);
      await jest.advanceTimersByTimeAsync(2000);
      await expect(stalled).resolves.toBe(false);
      await expect(service.enqueue(run)).resolves.toBe(true);
      finish();
      await jest.advanceTimersByTimeAsync(0);
      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses a canonical request fingerprint for idempotent retries', () => {
    const service = createService({});
    const left = {
      content: 'same request',
      selection: { from: 1, to: 2, context: { b: true, a: false } },
      attachmentIds: ['first', 'second'],
    };
    const right = {
      attachmentIds: ['first', 'second'],
      selection: { context: { a: false, b: true }, to: 2, from: 1 },
      content: 'same request',
    };

    expect((service as any).fingerprint(left)).toBe(
      (service as any).fingerprint(right),
    );
    expect((service as any).fingerprint(left)).not.toBe(
      (service as any).fingerprint({
        ...right,
        attachmentIds: ['second', 'first'],
      }),
    );
  });

  it('rejects visual-only inputs when vision is disabled', async () => {
    const rows = [[{ mimeType: 'image/png', extractedText: null }]];
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      execute: jest.fn(async () => rows.shift() ?? []),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({});

    await expect(
      (service as any).assertVisionCompatibleInputs(
        db,
        ['chat-file'],
        [],
        false,
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'ai_vision_required' },
    });
  });

  it('allows extracted PDF text when vision is disabled', async () => {
    const rows = [
      [{ mimeType: 'application/pdf', extractedText: 'Readable text' }],
      [{ mimeType: 'application/pdf', textContent: 'Indexed text' }],
    ];
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      execute: jest.fn(async () => rows.shift() ?? []),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({});

    await expect(
      (service as any).assertVisionCompatibleInputs(
        db,
        ['chat-file'],
        ['attachment'],
        false,
      ),
    ).resolves.toBeUndefined();
  });

  it('does not query input metadata when vision is enabled', async () => {
    const db = { selectFrom: jest.fn() };
    const service = createService({});

    await expect(
      (service as any).assertVisionCompatibleInputs(
        db,
        ['chat-file'],
        ['attachment'],
        true,
      ),
    ).resolves.toBeUndefined();
    expect(db.selectFrom).not.toHaveBeenCalled();
  });

  it('admits a sixth active AI run for the user', async () => {
    const results = [
      { count: 0 },
      { count: 0 },
      { tokens: 0 },
      { tokens: 0 },
      { count: 0 },
      { count: 5 },
      { count: 0 },
      { count: 5 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
    ];
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      executeTakeFirstOrThrow: jest.fn(async () => results.shift()),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({} as any, db);

    await expect(
      (service as any).assertQuotaAndConcurrency(
        db,
        'user-id',
        'workspace-id',
        'space-id',
        'conversation-id',
        100,
        10000,
        100,
        'chat',
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects a seventh active AI run for the user', async () => {
    const results = [
      { count: 0 },
      { count: 0 },
      { tokens: 0 },
      { tokens: 0 },
      { count: 0 },
      { count: 6 },
      { count: 0 },
      { count: 6 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
    ];
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      executeTakeFirstOrThrow: jest.fn(async () => results.shift()),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({} as any, db);

    await expect(
      (service as any).assertQuotaAndConcurrency(
        db,
        'user-id',
        'workspace-id',
        'space-id',
        'conversation-id',
        100,
        10000,
        100,
        'chat',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'ai_conversation_busy',
      },
    });
  });

  it('does not count pending approvals as provider concurrency for chat', async () => {
    const results = [
      { count: 0 },
      { count: 0 },
      { tokens: 0 },
      { tokens: 0 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
      { count: 6 },
      { count: 30 },
    ];
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      executeTakeFirstOrThrow: jest.fn(async () => results.shift()),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({} as any, db);

    await expect(
      (service as any).assertQuotaAndConcurrency(
        db,
        'user-id',
        'workspace-id',
        'space-id',
        'conversation-id',
        100,
        10000,
        100,
        'chat',
      ),
    ).resolves.toBeUndefined();
  });

  it('bounds pending approvals for new agent runs', async () => {
    const results = [
      { count: 0 },
      { count: 0 },
      { tokens: 0 },
      { tokens: 0 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
      { count: 0 },
      { count: 6 },
      { count: 6 },
    ];
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      executeTakeFirstOrThrow: jest.fn(async () => results.shift()),
    };
    const db = { selectFrom: jest.fn(() => query) };
    const service = createService({} as any, db);

    await expect(
      (service as any).assertQuotaAndConcurrency(
        db,
        'user-id',
        'workspace-id',
        'space-id',
        'conversation-id',
        100,
        10000,
        100,
        'agent',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'ai_conversation_busy' },
    });
  });

  it('leaves an approval unclaimed when no provider slot is available', async () => {
    const trx = {};
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (value: any) => unknown) => callback(trx),
      })),
    };
    const service = createService({} as any, db);
    jest.spyOn(service as any, 'lockAdmission').mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'countProviderActive')
      .mockResolvedValueOnce(6)
      .mockResolvedValueOnce(6);
    jest.spyOn(service as any, 'countActiveAux').mockResolvedValue(0);
    const claim = jest.fn(async () => ({ id: 'step-id' }));

    await expect(
      service.withProviderAdmission(
        {
          userId: 'user-id',
          spaceId: 'space-id',
          conversationId: 'conversation-id',
        } as any,
        claim,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'ai_conversation_busy' },
    });
    expect(claim).not.toHaveBeenCalled();
  });

  it('cancels a queued run terminally and removes its Bull job', async () => {
    const run = createRun('queued');
    let runPatch: Record<string, unknown> = {};
    const runSelect: any = {
      selectAll: jest.fn(() => runSelect),
      where: jest.fn(() => runSelect),
      forUpdate: jest.fn(() => runSelect),
      executeTakeFirstOrThrow: jest.fn(async () => run),
    };
    const messageSelect: any = {
      select: jest.fn(() => messageSelect),
      where: jest.fn(() => messageSelect),
      executeTakeFirst: jest.fn(async () => ({
        content: 'partial',
        reasoning: 'partial reasoning',
      })),
    };
    const runUpdate: any = {
      set: jest.fn((patch) => {
        runPatch = patch;
        return runUpdate;
      }),
      where: jest.fn(() => runUpdate),
      returningAll: jest.fn(() => runUpdate),
      executeTakeFirst: jest.fn(async () => ({ ...run, ...runPatch })),
    };
    const messageUpdate: any = {
      set: jest.fn(() => messageUpdate),
      where: jest.fn(() => messageUpdate),
      execute: jest.fn(async () => undefined),
    };
    const trx = {
      selectFrom: jest.fn((table) =>
        table === 'aiRuns' ? runSelect : messageSelect,
      ),
      updateTable: jest.fn((table) =>
        table === 'aiRuns' ? runUpdate : messageUpdate,
      ),
    };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (transaction: any) => unknown) => callback(trx),
      })),
    };
    const remove = jest.fn(async () => undefined);
    const queue = {
      getJob: jest.fn(async () => ({ remove })),
    };
    const events = { emitStatus: jest.fn() };
    const service = new AiRunService(
      db as any,
      new AiQueueProducer(queue as any),
      {} as any,
      {} as any,
      {} as any,
      events as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertAccessible: jest.fn(async () => undefined) } as any,
    );
    jest.spyOn(service as any, 'getOwnedRun').mockResolvedValue(run);

    await expect(
      service.cancel('run-id', {} as any, {} as any),
    ).resolves.toMatchObject({
      status: 'cancelled',
      sequence: 2,
      cancelRequestedAt: expect.any(String),
      finishReason: 'cancelled',
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(runPatch).toMatchObject({
      responseSnapshot: 'partial',
      reasoningSnapshot: 'partial reasoning',
    });
    expect(events.emitStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'cancelled' }),
      2,
      'cancelled',
      { finishReason: 'cancelled' },
    );
  });

  it('cancels an awaiting approval and expires its proposal atomically', async () => {
    const run = createRun('awaiting_approval');
    let runPatch: Record<string, unknown> = {};
    let stepPatch: Record<string, unknown> = {};
    const runSelect: any = {
      selectAll: jest.fn(() => runSelect),
      where: jest.fn(() => runSelect),
      forUpdate: jest.fn(() => runSelect),
      executeTakeFirstOrThrow: jest.fn(async () => run),
    };
    const messageSelect: any = {
      select: jest.fn(() => messageSelect),
      where: jest.fn(() => messageSelect),
      executeTakeFirst: jest.fn(async () => ({ content: '', reasoning: '' })),
    };
    const runUpdate: any = {
      set: jest.fn((patch) => {
        runPatch = patch;
        return runUpdate;
      }),
      where: jest.fn(() => runUpdate),
      returningAll: jest.fn(() => runUpdate),
      executeTakeFirst: jest.fn(async () => ({ ...run, ...runPatch })),
    };
    const messageUpdate: any = {
      set: jest.fn(() => messageUpdate),
      where: jest.fn(() => messageUpdate),
      execute: jest.fn(async () => undefined),
    };
    const stepUpdate: any = {
      set: jest.fn((patch) => {
        stepPatch = patch;
        return stepUpdate;
      }),
      where: jest.fn(() => stepUpdate),
      execute: jest.fn(async () => undefined),
    };
    const trx = {
      selectFrom: jest.fn((table) =>
        table === 'aiRuns' ? runSelect : messageSelect,
      ),
      updateTable: jest.fn((table) =>
        table === 'aiRuns'
          ? runUpdate
          : table === 'aiRunSteps'
            ? stepUpdate
            : messageUpdate,
      ),
    };
    const service = new AiRunService(
      {
        transaction: jest.fn(() => ({
          execute: (callback: (transaction: any) => unknown) => callback(trx),
        })),
      } as any,
      new AiQueueProducer({ getJob: jest.fn(async () => undefined) } as any),
      {} as any,
      {} as any,
      {} as any,
      { emitStatus: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertAccessible: jest.fn(async () => undefined) } as any,
    );
    jest.spyOn(service as any, 'getOwnedRun').mockResolvedValue(run);

    await expect(
      service.cancel('run-id', { id: 'user-id' } as any, {} as any),
    ).resolves.toMatchObject({ status: 'cancelled' });
    expect(stepPatch).toMatchObject({
      status: 'expired',
      errorCode: 'cancelled',
      decidedById: 'user-id',
    });
  });

  it('marks a running run with cancelRequestedAt without terminating it', async () => {
    const run = createRun('running');
    let runPatch: Record<string, unknown> = {};
    const runSelect: any = {
      selectAll: jest.fn(() => runSelect),
      where: jest.fn(() => runSelect),
      forUpdate: jest.fn(() => runSelect),
      executeTakeFirstOrThrow: jest.fn(async () => run),
    };
    const runUpdate: any = {
      set: jest.fn((patch) => {
        runPatch = patch;
        return runUpdate;
      }),
      where: jest.fn(() => runUpdate),
      returningAll: jest.fn(() => runUpdate),
      executeTakeFirstOrThrow: jest.fn(async () => ({
        ...run,
        ...runPatch,
      })),
    };
    const trx = {
      selectFrom: jest.fn(() => runSelect),
      updateTable: jest.fn(() => runUpdate),
    };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (transaction: any) => unknown) => callback(trx),
      })),
    };
    const service = new AiRunService(
      db as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertAccessible: jest.fn(async () => undefined) } as any,
    );
    jest.spyOn(service as any, 'getOwnedRun').mockResolvedValue(run);

    await expect(
      service.cancel('run-id', {} as any, {} as any),
    ).resolves.toMatchObject({
      status: 'running',
      cancelRequestedAt: expect.any(String),
      completedAt: null,
    });
  });
});

function createRun(status: 'queued' | 'running' | 'awaiting_approval') {
  const createdAt = new Date('2026-07-29T12:00:00.000Z');
  return {
    id: 'run-id',
    conversationId: 'conversation-id',
    userId: 'user-id',
    workspaceId: 'workspace-id',
    spaceId: 'space-id',
    pageId: 'page-id',
    userMessageId: 'user-message-id',
    assistantMessageId: 'assistant-message-id',
    rootRunId: 'run-id',
    previousRunId: null,
    attemptNo: 1,
    trigger: 'send',
    status,
    clientRequestId: 'request-id',
    contextRevision: 1,
    useSpaceSearch: false,
    chatFileIds: [],
    attachmentIds: [],
    snapshotHash: null,
    selectionText: null,
    selectionFrom: null,
    selectionTo: null,
    sequence: 1,
    reservedTokens: 0,
    enqueuedAt: createdAt,
    startedAt: status === 'running' ? createdAt : null,
    completedAt: null,
    cancelRequestedAt: null,
    errorCode: null,
    errorMessage: null,
    finishReason: null,
    retrievalOutcome: 'not_requested',
    retrievalErrorCode: null,
    inputTokens: 0,
    outputTokens: 0,
    createdAt,
    updatedAt: createdAt,
  } as any;
}
