import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { InjectKysely } from 'nestjs-kysely';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import {
  assertSpaceAdminsRemain,
  executeMembershipTx,
  getAffectedAdminSpaceIds,
} from '@docmost/db/membership-invariant';
import { WatcherRepo } from '@docmost/db/repos/watcher/watcher.repo';
import { User } from '@docmost/db/types/entity.types';
import { UserRole } from '../../../common/helpers/types/permission';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EventName } from '../../../common/events/event.contants';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';

@Injectable()
export class GroupUserService {
  constructor(
    private groupUserRepo: GroupUserRepo,
    private spaceMemberRepo: SpaceMemberRepo,
    private userRepo: UserRepo,
    private groupRepo: GroupRepo,
    private readonly watcherRepo: WatcherRepo,
    @InjectKysely() private readonly db: KyselyDB,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getGroupUsers(
    groupId: string,
    workspaceId: string,
    pagination: PaginationOptions,
    authUser?: User,
  ) {
    const group = await this.groupRepo.findByIdOrThrow(
      groupId,
      workspaceId,
    );

    // MEMBER can view participants only in groups they belong to.
    if (authUser?.role === UserRole.MEMBER) {
      if (group.isDefault) {
        throw new NotFoundException('Group not found');
      }

      const membership = await this.groupUserRepo.getGroupUserById(
        authUser.id,
        group.id,
      );

      if (!membership) {
        throw new NotFoundException('Group not found');
      }
    }

    const groupUsers = await this.groupUserRepo.getGroupUsersPaginated(
      groupId,
      pagination,
    );

    return groupUsers;
  }

  async addUsersToGroupBatch(
    userIds: string[],
    groupId: string,
    workspaceId: string,
  ): Promise<void> {
    await this.groupRepo.findByIdOrThrow(groupId, workspaceId);

    // make sure we have valid workspace users
    const validUsers = await this.db
      .selectFrom('users')
      .select(['id', 'name'])
      .where('users.id', 'in', userIds)
      .where('users.workspaceId', '=', workspaceId)
      .execute();

    // prepare users to add to group
    const groupUsersToInsert = [];
    for (const user of validUsers) {
      groupUsersToInsert.push({
        userId: user.id,
        groupId: groupId,
      });
    }

    // batch insert new group users
    await this.db
      .insertInto('groupUsers')
      .values(groupUsersToInsert)
      .onConflict((oc) => oc.columns(['userId', 'groupId']).doNothing())
      .execute();
    await this.emitAuthorizationChanged(
      workspaceId,
      validUsers.map((user) => user.id),
    );
  }

  async removeUserFromGroup(
    userId: string,
    groupId: string,
    workspaceId: string,
  ): Promise<void> {
    await executeMembershipTx(this.db, workspaceId, async (trx) => {
      const group = await this.groupRepo.findByIdOrThrow(groupId, workspaceId, {
        trx,
      });
      const user = await this.userRepo.findById(userId, workspaceId, { trx });
      if (!user) {
        throw new NotFoundException('User not found');
      }
      if (group.isDefault) {
        throw new BadRequestException(
          'You cannot remove users from a default group',
        );
      }
      const groupUser = await this.groupUserRepo.getGroupUserById(
        userId,
        groupId,
        trx,
      );
      if (!groupUser) {
        throw new BadRequestException('Group member not found');
      }

      const spaceIds = await this.spaceMemberRepo.getSpaceIdsByGroupId(
        groupId,
        trx,
      );
      const adminSpaceIds = await getAffectedAdminSpaceIds(trx, workspaceId, {
        groupId,
        userId,
      });
      await this.groupUserRepo.delete(userId, groupId, { trx });
      await assertSpaceAdminsRemain(trx, workspaceId, adminSpaceIds);

      await this.watcherRepo.deleteByUsersWithoutSpacesAccess(
        [userId],
        spaceIds,
        { trx },
      );
    });
    await this.emitAuthorizationChanged(workspaceId, [userId]);
  }

  private async emitAuthorizationChanged(
    workspaceId: string,
    accessUserIds: string[],
  ): Promise<void> {
    await Promise.all(
      accessUserIds.map((userId) =>
        this.eventEmitter?.emitAsync(EventName.AUTHORIZATION_CHANGED, {
          workspaceId,
          userId,
        }),
      ),
    );
  }
}
