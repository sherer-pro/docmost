import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { AddSpaceMembersDto } from '../dto/add-space-members.dto';
import { InjectKysely } from 'nestjs-kysely';
import {
  Space,
  SpaceMember,
  User,
  UserSession,
  Workspace,
} from '@docmost/db/types/entity.types';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { RemoveSpaceMemberDto } from '../dto/remove-space-member.dto';
import { UpdateSpaceMemberRoleDto } from '../dto/update-space-member-role.dto';
import { SpaceRole } from '../../../common/helpers/types/permission';
import { CursorPaginationResult } from '@docmost/db/pagination/cursor-pagination';
import { WatcherRepo } from '@docmost/db/repos/watcher/watcher.repo';
import {
  assertSpaceAdminsRemain,
  executeMembershipTx,
  getAffectedAdminSpaceIds,
} from '@docmost/db/membership-invariant';
import { SpacePolicyService } from '../../space-policy/space-policy.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EventName } from '../../../common/events/event.contants';

@Injectable()
export class SpaceMemberService {
  constructor(
    private spaceMemberRepo: SpaceMemberRepo,
    private groupUserRepo: GroupUserRepo,
    private spaceRepo: SpaceRepo,
    private watcherRepo: WatcherRepo,
    private readonly spacePolicy: SpacePolicyService,
    @InjectKysely() private readonly db: KyselyDB,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async addUserToSpace(
    userId: string,
    spaceId: string,
    role: string,
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<void> {
    //if (existingSpaceUser) {
    //           throw new BadRequestException('User already added to this space');
    //         }
    await this.spaceMemberRepo.insertSpaceMember(
      {
        userId: userId,
        spaceId: spaceId,
        role: role,
      },
      trx,
    );
  }

  async addGroupToSpace(
    groupId: string,
    spaceId: string,
    role: string,
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<void> {
    await this.spaceMemberRepo.insertSpaceMember(
      {
        groupId: groupId,
        spaceId: spaceId,
        role: role,
      },
      trx,
    );
  }

  /*
   * get members of a space.
   * can be a group or user
   */
  async getSpaceUserMembers(
    spaceId: string,
    workspaceId: string,
    pagination: PaginationOptions,
  ) {
    const space = await this.spaceRepo.findById(spaceId, workspaceId);
    if (!space) {
      throw new NotFoundException('Space not found');
    }

    return this.spaceMemberRepo.getSpaceUserMembers(spaceId, pagination);
  }

  async getSpaceMembers(
    spaceId: string,
    workspaceId: string,
    pagination: PaginationOptions,
  ): Promise<CursorPaginationResult<any>> {
    const space = await this.spaceRepo.findById(spaceId, workspaceId);
    if (!space) {
      throw new NotFoundException('Space not found');
    }

    return await this.spaceMemberRepo.getSpaceMembersPaginated(
      spaceId,
      pagination,
    );
  }

  async addMembersToSpaceBatch(
    dto: AddSpaceMembersDto,
    authUser: User,
    workspaceId: string,
  ): Promise<void> {
    // await this.spaceService.findAndValidateSpace(spaceId, workspaceId);

    const space = await this.spaceRepo.findById(dto.spaceId, workspaceId);
    if (!space) {
      throw new NotFoundException('Space not found');
    }

    // make sure we have valid workspace users
    const validUsersQuery = this.db
      .selectFrom('users')
      .select(['id', 'name'])
      .where('users.id', 'in', dto.userIds)
      .where('users.workspaceId', '=', workspaceId)
      // using this because we can not use easily use onConflict with two unique indexes.
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('spaceMembers')
              .select('id')
              .whereRef('spaceMembers.userId', '=', 'users.id')
              .where('spaceMembers.spaceId', '=', dto.spaceId),
          ),
        ),
      );

    const validGroupsQuery = this.db
      .selectFrom('groups')
      .select(['id', 'name'])
      .where('groups.id', 'in', dto.groupIds)
      .where('groups.workspaceId', '=', workspaceId)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('spaceMembers')
              .select('id')
              .whereRef('spaceMembers.groupId', '=', 'groups.id')
              .where('spaceMembers.spaceId', '=', dto.spaceId),
          ),
        ),
      );

    let validUsers = [],
      validGroups = [];
    if (dto.userIds && dto.userIds.length > 0) {
      validUsers = await validUsersQuery.execute();
    }
    if (dto.groupIds && dto.groupIds.length > 0) {
      validGroups = await validGroupsQuery.execute();
    }

    const usersToAdd = [];
    for (const user of validUsers) {
      usersToAdd.push({
        spaceId: dto.spaceId,
        userId: user.id,
        role: dto.role,
        addedById: authUser.id,
      });
    }

    const groupsToAdd = [];
    for (const group of validGroups) {
      groupsToAdd.push({
        spaceId: dto.spaceId,
        groupId: group.id,
        role: dto.role,
        addedById: authUser.id,
      });
    }

    const membersToAdd = [...usersToAdd, ...groupsToAdd];

    if (membersToAdd.length > 0) {
      await this.spaceMemberRepo.insertSpaceMember(membersToAdd);
      const groupUserIds = (
        await Promise.all(
          validGroups.map((group) =>
            this.groupUserRepo.getUserIdsByGroupId(group.id),
          ),
        )
      ).flat();
      await this.emitAccessChanged(workspaceId, [
        ...validUsers.map((user) => user.id),
        ...groupUserIds,
      ]);
    } else {
      // either they are already members or do not exist on the workspace
    }
  }

  async removeMemberFromSpace(
    dto: RemoveSpaceMemberDto,
    workspaceId: string,
  ): Promise<void> {
    const affectedUserIds = await executeMembershipTx(
      this.db,
      workspaceId,
      async (trx) => {
        const member = await this.requireMembership(dto, workspaceId, trx);
        const spaceIds = await this.getAffectedAdminSpaces(
          member,
          workspaceId,
          trx,
        );
        const userIds = await this.getMemberUserIds(member, trx);

        await this.spaceMemberRepo.removeSpaceMemberById(
          member.id,
          member.spaceId,
          {
            trx,
          },
        );
        await assertSpaceAdminsRemain(trx, workspaceId, spaceIds);
        await this.watcherRepo.deleteByUsersWithoutSpaceAccess(
          userIds,
          member.spaceId,
          { trx },
        );
        return userIds;
      },
    );
    await this.emitAccessChanged(workspaceId, affectedUserIds);
  }

  async updateSpaceMemberRole(
    dto: UpdateSpaceMemberRoleDto,
    workspaceId: string,
  ): Promise<void> {
    const affectedUserIds = await executeMembershipTx(
      this.db,
      workspaceId,
      async (trx) => {
        const member = await this.requireMembership(dto, workspaceId, trx);
        if (member.role === dto.role) return [];

        const spaceIds = await this.getAffectedAdminSpaces(
          member,
          workspaceId,
          trx,
        );
        await this.spaceMemberRepo.updateSpaceMember(
          { role: dto.role },
          member.id,
          member.spaceId,
          trx,
        );
        await assertSpaceAdminsRemain(trx, workspaceId, spaceIds);
        return this.getMemberUserIds(member, trx);
      },
    );
    await this.emitAccessChanged(workspaceId, affectedUserIds);
  }

  private async requireMembership(
    dto: RemoveSpaceMemberDto | UpdateSpaceMemberRoleDto,
    workspaceId: string,
    trx: KyselyTransaction,
  ): Promise<SpaceMember> {
    const space = await this.spaceRepo.findById(dto.spaceId, workspaceId, {
      trx,
    });
    if (!space) {
      throw new NotFoundException('Space not found');
    }
    if (!dto.userId && !dto.groupId) {
      throw new BadRequestException(
        'Please provide a valid userId or groupId to remove',
      );
    }
    const member = await this.spaceMemberRepo.getSpaceMemberByTypeId(
      space.id,
      dto,
      trx,
    );
    if (!member) {
      throw new NotFoundException('Space membership not found');
    }
    return member;
  }

  private getMemberUserIds(member: SpaceMember, trx: KyselyTransaction) {
    return member.userId
      ? [member.userId]
      : this.groupUserRepo.getUserIdsByGroupId(member.groupId, trx);
  }

  private getAffectedAdminSpaces(
    member: SpaceMember,
    workspaceId: string,
    trx: KyselyTransaction,
  ) {
    return member.role === SpaceRole.ADMIN
      ? getAffectedAdminSpaceIds(trx, workspaceId, { membershipId: member.id })
      : [];
  }

  private async emitAccessChanged(
    workspaceId: string,
    userIds: string[],
  ): Promise<void> {
    const accessUserIds = [...new Set(userIds)];
    await Promise.all(
      accessUserIds.map((userId) =>
        this.eventEmitter?.emitAsync(EventName.AUTHORIZATION_CHANGED, {
          workspaceId,
          userId,
        }),
      ),
    );
  }

  async getUserSpaces(
    user: User,
    workspace: Workspace,
    session: UserSession,
    pagination: PaginationOptions,
  ): Promise<CursorPaginationResult<Space>> {
    const result = await this.spaceMemberRepo.getUserSpaces(
      user.id,
      pagination,
    );

    return {
      ...result,
      items: result.items.map((space) => {
        const withPolicy = this.spacePolicy.withPolicy(space, workspace);
        const authentication = this.spacePolicy.evaluateAuthentication(
          withPolicy.policy.effective,
          session,
        );
        return {
          ...withPolicy,
          requiresStepUp: !authentication.satisfied,
        } as Space;
      }),
    };
  }
}
