import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { Space, User, UserSession } from '@docmost/db/types/entity.types';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { executeMembershipTx } from '@docmost/db/membership-invariant';
import { EventName } from '../../../common/events/event.contants';
import { UserRole } from '../../../common/helpers/types/permission';
import { QueueOutboxService } from '../../../integrations/queue/outbox/queue-outbox.service';
import { AuthorizationChangeRelay } from '../../../integrations/redis/authorization-change-relay';
import { AuthenticationAssuranceService } from '../../space-policy/authentication-assurance.service';
import { SpacePolicyService } from '../../space-policy/space-policy.service';
import SpaceAbilityFactory from '../../casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../casl/interfaces/space-ability.type';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 100;

export function spacePurgeAt(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + RETENTION_MS);
}

@Injectable()
export class SpaceTrashService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SpaceTrashService.name);
  private cleanupTimer?: NodeJS.Timeout;
  private cleanupRunning = false;

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly spaces: SpaceRepo,
    private readonly queueOutbox: QueueOutboxService,
    private readonly events: EventEmitter2,
    private readonly authorizationChanges: AuthorizationChangeRelay,
    private readonly assurance: AuthenticationAssuranceService,
    private readonly policies: SpacePolicyService,
    private readonly spaceAbility: SpaceAbilityFactory,
  ) {}

  onApplicationBootstrap() {
    this.cleanupTimer = setInterval(
      () => void this.purgeExpired(),
      60_000,
    ).unref();
  }

  onModuleDestroy() {
    clearInterval(this.cleanupTimer);
  }

  async trash(spaceId: string, workspaceId: string, user: User): Promise<void> {
    await executeMembershipTx(this.db, workspaceId, async (trx) => {
      const currentUser = await this.getActiveUser(user.id, workspaceId, trx);
      // Serialize with RAG Sync configuration changes before checking its state.
      await sql`select pg_advisory_xact_lock(
        hashtextextended(${`rag-sync:${workspaceId}:${spaceId}`}, 0)
      )`.execute(trx);
      const space = await this.spaces.findById(spaceId, workspaceId, {
        trx,
        withLock: true,
      });
      if (!space) throw new NotFoundException('Space not found');
      const ability = await this.spaceAbility.createForUser(
        currentUser,
        spaceId,
        trx,
      );
      if (ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)) {
        throw new ForbiddenException();
      }
      await this.assertCleanupAllowed(space, trx);
      await this.spaces.setDeletedAt(spaceId, workspaceId, new Date(), trx);
    });
    await this.authorizationChanges.notify({ workspaceId, spaceId });
    this.events.emit(EventName.SPACE_UPDATED, { spaceId });
  }

  async restore(
    spaceId: string,
    workspaceId: string,
    user: User,
    session: UserSession,
    deletedAt: Date,
  ) {
    await executeMembershipTx(this.db, workspaceId, async (trx) => {
      await this.assertWorkspaceAdmin(user, workspaceId, trx);
      const space = await this.lockTrashEntry(
        spaceId,
        workspaceId,
        deletedAt,
        trx,
      );
      await this.assertTrashAssurance(space, session, trx);
      if (spacePurgeAt(space.deletedAt).getTime() <= Date.now()) {
        throw new ConflictException('The space restoration period has ended');
      }
      await this.spaces.setDeletedAt(spaceId, workspaceId, null, trx);
    });
    this.events.emit(EventName.SPACE_UPDATED, { spaceId });
    await this.authorizationChanges.notify({ workspaceId, spaceId });
  }

  async purge(
    spaceId: string,
    workspaceId: string,
    user: User,
    session: UserSession,
    deletedAt: Date,
  ) {
    const cleanupEnqueued = await executeMembershipTx(
      this.db,
      workspaceId,
      async (trx) => {
        await this.assertWorkspaceAdmin(user, workspaceId, trx);
        const space = await this.lockTrashEntry(
          spaceId,
          workspaceId,
          deletedAt,
          trx,
        );
        await this.assertTrashAssurance(space, session, trx);
        return this.purgeLockedSpace(space, trx);
      },
    );
    this.afterPurge(spaceId, cleanupEnqueued);
  }

  async purgeExpired(): Promise<void> {
    if (this.cleanupRunning) return;
    this.cleanupRunning = true;
    const cutoff = new Date(Date.now() - RETENTION_MS);
    let afterId: string | undefined;
    try {
      for (;;) {
        const candidates = await this.db
          .selectFrom('spaces')
          .select(['id', 'workspaceId'])
          .where('deletedAt', '<=', cutoff)
          .$if(Boolean(afterId), (qb) => qb.where('id', '>', afterId!))
          .orderBy('id')
          .limit(CLEANUP_BATCH_SIZE)
          .execute();
        for (const candidate of candidates) {
          afterId = candidate.id;
          try {
            const result = await executeTx(this.db, async (trx) => {
              const space = await this.spaces.findById(
                candidate.id,
                candidate.workspaceId,
                {
                  trashOnly: true,
                  withLock: true,
                  trx,
                },
              );
              if (!space || space.deletedAt > cutoff) return null;
              return {
                cleanupEnqueued: await this.purgeLockedSpace(space, trx),
              };
            });
            if (result) this.afterPurge(candidate.id, result.cleanupEnqueued);
          } catch (error) {
            this.logger.error({
              event: 'space_trash_purge_failed',
              spaceId: candidate.id,
              code:
                error instanceof ConflictException
                  ? error.getResponse()
                  : 'unexpected',
            });
          }
        }
        if (candidates.length < CLEANUP_BATCH_SIZE) return;
      }
    } catch {
      this.logger.error('Space trash scan failed');
    } finally {
      this.cleanupRunning = false;
    }
  }

  private async lockTrashEntry(
    spaceId: string,
    workspaceId: string,
    deletedAt: Date,
    trx: KyselyTransaction,
  ): Promise<Space> {
    const space = await this.spaces.findById(spaceId, workspaceId, {
      trashOnly: true,
      withLock: true,
      trx,
    });
    if (!space) throw new NotFoundException('Space not found in trash');
    if (space.deletedAt.getTime() !== deletedAt.getTime()) {
      throw new ConflictException('The space trash entry has changed');
    }
    return space;
  }

  private async assertWorkspaceAdmin(
    user: User,
    workspaceId: string,
    trx: KyselyTransaction,
  ) {
    const currentUser = await this.getActiveUser(user.id, workspaceId, trx);
    if (
      currentUser.role !== UserRole.OWNER &&
      currentUser.role !== UserRole.ADMIN
    ) {
      throw new ForbiddenException();
    }
  }

  private async getActiveUser(
    userId: string,
    workspaceId: string,
    trx: KyselyTransaction,
  ) {
    const user = await trx
      .selectFrom('users')
      .selectAll()
      .where('id', '=', userId)
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .where('deactivatedAt', 'is', null)
      .forShare()
      .executeTakeFirst();
    if (!user) throw new ForbiddenException();
    return user;
  }

  private async assertCleanupAllowed(space: Space, trx: KyselyTransaction) {
    const binding = await trx
      .selectFrom('ragSyncBindings')
      .select('id')
      .where('spaceId', '=', space.id)
      .where('workspaceId', '=', space.workspaceId)
      .where((eb) =>
        eb.or([
          eb('state', 'in', ['enabled', 'draining']),
          eb('cleanupRequired', '=', true),
        ]),
      )
      .executeTakeFirst();
    if (binding) {
      throw new ConflictException({
        code: 'rag_sync_cleanup_required',
        message: 'Disable RAG sync and complete or abandon cleanup first',
      });
    }
    if (
      await this.spaces.hasImportCleanupBlockers(
        space.id,
        space.workspaceId,
        trx,
      )
    ) {
      throw new ConflictException({
        code: 'space_import_cleanup_required',
        message:
          'Wait for active imports and import artifact cleanup to finish first',
      });
    }
  }

  private async assertTrashAssurance(
    space: Space,
    session: UserSession,
    trx: KyselyTransaction,
  ) {
    const policy = await this.policies.resolve(
      space.workspaceId,
      space.id,
      trx,
      true,
    );
    if (!session || !policy) throw new ForbiddenException();
    this.assurance.assertSpaceAuthentication(
      space.id,
      policy.effective,
      session,
    );
  }

  private async purgeLockedSpace(space: Space, trx: KyselyTransaction) {
    await this.assertCleanupAllowed(space, trx);
    const enqueued = await this.queueOutbox.enqueueSpaceAttachmentCleanup(
      space.id,
      space.workspaceId,
      trx,
    );
    await this.spaces.purgeSpace(space.id, space.workspaceId, trx);
    return enqueued;
  }

  private afterPurge(spaceId: string, cleanupEnqueued: boolean) {
    if (cleanupEnqueued) this.queueOutbox.kick();
    this.events.emit(EventName.SPACE_DELETED, { spaceId });
  }
}
