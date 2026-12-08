import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { Injectable, Logger } from '@nestjs/common';
import { EnvironmentService } from '../environment/environment.service';
import { Redis } from 'ioredis';
import { parseRedisUrl } from '../../common/helpers';

const READINESS_TIMEOUT_MS = 3000;

@Injectable()
export class RedisHealthIndicator {
  private readonly logger = new Logger(RedisHealthIndicator.name);

  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    private environmentService: EnvironmentService,
  ) {}

  async pingCheck(key: string): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);

    let redis: Redis | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      redis = new Redis({
        ...parseRedisUrl(this.environmentService.getRedisUrl()),
        lazyConnect: true,
        retryStrategy: () => null,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: READINESS_TIMEOUT_MS,
      });
      redis.on('error', () => {
        // The rejected probe reports the outage without exposing connection details.
      });
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Readiness timed out')),
          READINESS_TIMEOUT_MS,
        );
      });
      const client = redis;
      await Promise.race([
        client.connect().then(() => client.ping()),
        deadline,
      ]);
      return indicator.up();
    } catch {
      this.logger.warn('Redis readiness probe failed');
      return indicator.down(`${key} is not available`);
    } finally {
      clearTimeout(timer);
      redis?.disconnect();
    }
  }
}
