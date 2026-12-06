import {
  Injectable,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { validate as isUuid } from 'uuid';
import { EventName } from '../../common/events/event.contants';

const SSO_CHANNEL = 'docmost:auth:sso-group-revoked:v1';
const SPACE_CHANNEL = 'docmost:auth:space-changed:v1';

type AuthorizationChange = { workspaceId: string } & (
  | { userId: string; spaceId?: never }
  | { spaceId: string; userId?: never }
);

@Injectable()
export class AuthorizationChangeRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthorizationChangeRelay.name);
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
        this.logger.warn('Authorization change subscription interrupted'),
      );
      this.subscriber.on('message', this.receive);
      await this.subscriber.subscribe(SSO_CHANNEL, SPACE_CHANNEL);
    } catch {
      this.logger.warn('Authorization change subscription unavailable');
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.subscriber) return;
    this.subscriber.removeListener('message', this.receive);
    await this.subscriber.quit().catch(() => this.subscriber?.disconnect());
  }

  async notify(event: AuthorizationChange): Promise<void> {
    await Promise.all([this.dispatch(event), this.publish(event)]);
  }

  private async publish(event: AuthorizationChange): Promise<void> {
    try {
      await this.redis
        .getOrThrow()
        .publish(
          event.spaceId ? SPACE_CHANNEL : SSO_CHANNEL,
          JSON.stringify({ ...event, origin: this.origin }),
        );
    } catch {
      this.logger.warn(
        'Authorization change notification could not be published',
      );
    }
  }

  private async dispatch(event: AuthorizationChange): Promise<void> {
    try {
      await this.events.emitAsync(EventName.AUTHORIZATION_CHANGED, event);
    } catch {
      this.logger.warn(
        'Authorization change notification could not be dispatched',
      );
    }
  }

  private readonly receive = (channel: string, raw: string): void => {
    try {
      const { workspaceId, userId, spaceId, origin } = JSON.parse(raw);
      if (!isUuid(origin) || origin === this.origin || !isUuid(workspaceId))
        return;
      if (channel === SSO_CHANNEL && isUuid(userId)) {
        void this.dispatch({ workspaceId, userId });
      }
      if (channel === SPACE_CHANNEL && isUuid(spaceId)) {
        void this.dispatch({ workspaceId, spaceId });
      }
    } catch {
      this.logger.warn('Invalid authorization change notification');
    }
  };
}

@Module({
  providers: [AuthorizationChangeRelay],
  exports: [AuthorizationChangeRelay],
})
export class AuthorizationChangeRelayModule {}
