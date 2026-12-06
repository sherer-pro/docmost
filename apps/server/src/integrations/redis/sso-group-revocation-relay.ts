import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { validate as isUuid } from 'uuid';
import { EventName } from '../../common/events/event.contants';

const CHANNEL = 'docmost:auth:sso-group-revoked:v1';

type Revocation = { workspaceId: string; userId: string };

@Injectable()
export class SsoGroupRevocationRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SsoGroupRevocationRelay.name);
  private readonly origin = randomUUID();
  private subscriber?: Redis;

  constructor(
    private readonly redis: RedisService,
    private readonly events: EventEmitter2,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      this.subscriber = this.redis.getOrThrow().duplicate();
      this.subscriber.on('error', () =>
        this.logger.warn('SSO group revocation subscription interrupted'),
      );
      this.subscriber.on('message', this.receive);
      await this.subscriber.subscribe(CHANNEL);
    } catch {
      this.logger.warn('SSO group revocation subscription unavailable');
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.subscriber) return;
    this.subscriber.removeListener('message', this.receive);
    await this.subscriber.quit().catch(() => this.subscriber?.disconnect());
  }

  async notify(event: Revocation): Promise<void> {
    await Promise.all([this.dispatch(event), this.publish(event)]);
  }

  private async publish(event: Revocation): Promise<void> {
    try {
      await this.redis
        .getOrThrow()
        .publish(CHANNEL, JSON.stringify({ ...event, origin: this.origin }));
    } catch {
      this.logger.warn(
        'SSO group revocation notification could not be published',
      );
    }
  }

  private async dispatch(event: Revocation): Promise<void> {
    try {
      await this.events.emitAsync(EventName.AUTHORIZATION_CHANGED, event);
    } catch {
      this.logger.warn(
        'SSO group revocation notification could not be dispatched',
      );
    }
  }

  private readonly receive = (channel: string, raw: string): void => {
    if (channel !== CHANNEL) return;
    try {
      const { workspaceId, userId, origin } = JSON.parse(raw);
      if (
        isUuid(origin) &&
        origin !== this.origin &&
        isUuid(workspaceId) &&
        isUuid(userId)
      ) {
        void this.dispatch({ workspaceId, userId });
      }
    } catch {
      this.logger.warn('Invalid SSO group revocation notification');
    }
  };
}
