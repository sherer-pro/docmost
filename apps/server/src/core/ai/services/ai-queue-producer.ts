import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  createRetryStrategy,
  parseRedisUrl,
} from '../../../common/helpers/utils';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';

const DELIVERY_TIMEOUT_MS = 2_000;

export class AiQueueProducer implements OnModuleDestroy {
  constructor(private readonly queue: Queue) {}

  static connect(environment: EnvironmentService): AiQueueProducer {
    // The registered worker queue owns version checks, metadata and blocking
    // connections. This producer must also fail fast during the initial dial.
    const queue = new Queue(QueueName.AI_CHAT_QUEUE, {
      skipWaitingForReady: true,
      skipVersionCheck: true,
      skipMetasUpdate: true,
      connection: {
        ...parseRedisUrl(environment.getRedisUrl()),
        retryStrategy: createRetryStrategy(),
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
        maxRetriesPerRequest: 0,
        commandTimeout: DELIVERY_TIMEOUT_MS,
        socketTimeout: DELIVERY_TIMEOUT_MS,
      },
    });
    const logger = new Logger(AiQueueProducer.name);
    queue.on('error', () => logger.warn('AI queue producer unavailable'));
    return new AiQueueProducer(queue);
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  // Bound the whole lookup/remove/add sequence. A late Redis reply cannot
  // start another write after the caller has handed delivery to reconciliation.
  private async deliver<T>(
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('AI queue delivery timed out'));
      }, DELIVERY_TIMEOUT_MS);
    });
    try {
      return await Promise.race([operation(controller.signal), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  enqueueRun(
    name: QueueJob.AI_CHAT_RUN | QueueJob.AI_AUX_RUN,
    runId: string,
    jobId: string,
  ) {
    return this.deliver(async (signal) => {
      const job = await this.queue.getJob(jobId);
      if (job) {
        signal.throwIfAborted();
        const state = await job.getState();
        if (state !== 'failed' && state !== 'completed') return 'existing';
        signal.throwIfAborted();
        await job.remove();
      }
      signal.throwIfAborted();
      await this.queue.add(
        name,
        { runId },
        {
          jobId,
          attempts: 1,
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      );
      return 'added';
    });
  }

  async removeRun(jobId: string): Promise<void> {
    await this.deliver(async (signal) => {
      const job = await this.queue.getJob(jobId);
      signal.throwIfAborted();
      await job?.remove();
    });
  }

  async enqueueExtraction(fileId: string): Promise<void> {
    await this.deliver(() =>
      this.queue.add(
        QueueJob.AI_CHAT_FILE_EXTRACT,
        { fileId },
        {
          jobId: `ai-file-extract-${fileId}`,
          attempts: 2,
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      ),
    );
  }
}
