import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { AiFileService } from './ai-file.service';
import { AiRunEventService } from './ai-run-event.service';
import { AiRunService } from './ai-run.service';
import { DatabaseReadinessService } from '@docmost/db/services/database-readiness.service';
import { AiOperationalMetricsService } from './ai-operational-metrics.service';
import { AiAuxRunService } from './ai-aux-run.service';
import { AiAuxRunExecutionService } from './ai-aux-run-execution.service';
import { AiRunStepService } from './ai-run-step.service';
import { AiRunRecovery, aiRunStateGuard } from './ai-run-recovery';

const RECONCILE_INTERVAL_MS = 15_000;
const RUN_DELIVERY_DEADLINE_MS = 5 * 60 * 1000;
const RUN_STALE_HEARTBEAT_MS = 12 * 60 * 1000;

@Injectable()
export class AiQueueReconcilerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiQueueReconcilerService.name);
  private timer: NodeJS.Timeout | undefined;
  private reconciling = false;
  private reconciliationPromise?: Promise<void>;
  private destroyed = false;

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly runs: AiRunService,
    private readonly files: AiFileService,
    private readonly events: AiRunEventService,
    private readonly databaseReadiness: DatabaseReadinessService,
    private readonly metrics: AiOperationalMetricsService,
    private readonly auxRuns: AiAuxRunService,
    private readonly auxExecution: AiAuxRunExecutionService,
    private readonly steps: AiRunStepService,
  ) {}

  onModuleInit(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(
      () => void this.reconcile(),
      RECONCILE_INTERVAL_MS,
    );
    this.timer.unref();
    void this.reconcile();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.reconciliationPromise;
  }

  async reconcile(): Promise<void> {
    if (this.reconciling || this.destroyed) return;
    this.reconciling = true;
    const reconciliation = this.performReconciliation();
    this.reconciliationPromise = reconciliation;
    try {
      await reconciliation;
    } finally {
      if (this.reconciliationPromise === reconciliation) {
        this.reconciliationPromise = undefined;
      }
      this.reconciling = false;
    }
  }

  private async performReconciliation(): Promise<void> {
    try {
      await this.databaseReadiness.waitUntilReady();
      if (this.destroyed) return;
      await this.steps.expirePending(100);
      await this.steps.recoverApproved(100);
      await this.reconcileRuns();
      await this.reconcileAuxRuns();
      const staleFileIds = await this.files.recoverStaleExtractions();
      const pendingFileIds = await this.files.pendingExtractionIds(100);
      for (const fileId of new Set([...staleFileIds, ...pendingFileIds])) {
        await this.files.enqueueExtraction(fileId);
      }
      await this.files.cleanupDeletedFiles(100);
      await this.auxRuns.cleanupExpired(100);
    } catch {
      this.logger.warn('AI queue reconciliation failed');
    }
  }

  private async reconcileAuxRuns(): Promise<void> {
    const queued = await this.db
      .selectFrom('aiAuxRuns')
      .selectAll()
      .where('status', '=', 'queued')
      .orderBy('createdAt', 'asc')
      .limit(100)
      .execute();
    for (const run of queued) {
      const enqueued = await this.auxRuns.enqueue(run);
      const cutoff = new Date(Date.now() - RUN_DELIVERY_DEADLINE_MS);
      if (!enqueued && run.createdAt <= cutoff) {
        await this.auxExecution.recover(run.id, {
          reason: 'queue_unavailable',
          cutoff,
        });
      }
    }

    const staleBefore = new Date(Date.now() - RUN_STALE_HEARTBEAT_MS);
    const stale = await this.db
      .selectFrom('aiAuxRuns')
      .select('id')
      .where('status', '=', 'running')
      .where('heartbeatAt', '<', staleBefore)
      .limit(100)
      .execute();
    for (const run of stale) {
      await this.auxExecution.recover(run.id, {
        reason: 'worker_lost',
        cutoff: staleBefore,
      });
    }
  }

  private async reconcileRuns(): Promise<void> {
    const queued = await this.db
      .selectFrom('aiRuns')
      .selectAll()
      .where('status', '=', 'queued')
      .orderBy('createdAt', 'asc')
      .limit(100)
      .execute();
    for (const run of queued) {
      const enqueued = await this.runs.enqueue(run);
      if (enqueued && !run.enqueuedAt) {
        this.metrics.observeReconciledJob();
      }
      const cutoff = new Date(Date.now() - RUN_DELIVERY_DEADLINE_MS);
      if (!enqueued && run.createdAt <= cutoff) {
        await this.failRun(
          run.id,
          { reason: 'queue_unavailable', cutoff },
          'AI queue is unavailable',
        );
      }
    }

    const staleBefore = new Date(Date.now() - RUN_STALE_HEARTBEAT_MS);
    const stale = await this.db
      .selectFrom('aiRuns')
      .select(['id', 'cancelRequestedAt'])
      .where('status', '=', 'running')
      .where('heartbeatAt', '<', staleBefore)
      .limit(100)
      .execute();
    for (const run of stale) {
      if (run.cancelRequestedAt) {
        await this.cancelRun(run.id, staleBefore);
        continue;
      }
      await this.failRun(
        run.id,
        { reason: 'worker_lost', cutoff: staleBefore },
        'AI generation worker stopped responding',
      );
    }
  }

  private async cancelRun(runId: string, cutoff: Date): Promise<void> {
    const now = new Date();
    const cancelled = await this.db.transaction().execute(async (trx) => {
      const message = await trx
        .selectFrom('aiRuns as r')
        .innerJoin('aiMessages as m', 'm.id', 'r.assistantMessageId')
        .select(['m.content', 'm.reasoning'])
        .where('r.id', '=', runId)
        .executeTakeFirst();
      const run = await trx
        .updateTable('aiRuns')
        .set({
          status: 'cancelled',
          sequence: sql`sequence + 1`,
          completedAt: now,
          finishReason: 'cancelled',
          responseSnapshot: message?.content ?? '',
          reasoningSnapshot: message?.reasoning ?? '',
          updatedAt: now,
        })
        .where('id', '=', runId)
        .where(aiRunStateGuard({ reason: 'worker_lost', cutoff }))
        .where('cancelRequestedAt', 'is not', null)
        .returningAll()
        .executeTakeFirst();
      if (!run) return undefined;
      await trx
        .updateTable('aiMessages')
        .set({
          content: message?.content ?? '',
          reasoning: message?.reasoning ?? '',
          status: 'cancelled',
          updatedAt: now,
        })
        .where('id', '=', run.assistantMessageId)
        .where('currentRunId', '=', run.id)
        .execute();
      return run;
    });
    if (cancelled) {
      this.events.emitStatus(cancelled, cancelled.sequence, 'cancelled', {
        finishReason: 'cancelled',
      });
    }
  }

  private async failRun(
    runId: string,
    recovery: AiRunRecovery,
    errorMessage: string,
  ): Promise<void> {
    const errorCode = recovery.reason;
    const now = new Date();
    const failed = await this.db.transaction().execute(async (trx) => {
      const message = await trx
        .selectFrom('aiRuns as r')
        .innerJoin('aiMessages as m', 'm.id', 'r.assistantMessageId')
        .select(['m.content'])
        .where('r.id', '=', runId)
        .executeTakeFirst();
      const run = await trx
        .updateTable('aiRuns')
        .set({
          status: 'failed',
          sequence: sql`sequence + 1`,
          completedAt: now,
          finishReason: 'error',
          errorCode,
          errorMessage,
          responseSnapshot: message?.content ?? '',
          updatedAt: now,
        })
        .where('id', '=', runId)
        .where(aiRunStateGuard(recovery))
        .where('cancelRequestedAt', 'is', null)
        .returningAll()
        .executeTakeFirst();
      if (!run) return undefined;
      await trx
        .updateTable('aiMessages')
        .set({
          status: 'failed',
          errorCode,
          errorMessage,
          updatedAt: now,
        })
        .where('id', '=', run.assistantMessageId)
        .where('currentRunId', '=', run.id)
        .execute();
      return run;
    });
    if (failed) {
      this.events.emitStatus(failed, failed.sequence, 'failed', {
        errorCode,
        errorMessage,
      });
    }
  }
}
