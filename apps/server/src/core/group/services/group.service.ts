import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CreateGroupDto } from '../dto/create-group.dto';
import { DefaultGroup } from '../../../common/domain/group.constants';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { UpdateGroupDto } from '../dto/update-group.dto';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { Group, InsertableGroup, User } from '@docmost/db/types/entity.types';
import { CursorPaginationResult } from '@docmost/db/pagination/cursor-pagination';
import { GroupUserService } from './group-user.service';
import { WatcherRepo } from '@docmost/db/repos/watcher/watcher.repo';
import {
  assertSpaceAdminsRemain,
  executeMembershipTx,
  getAffectedAdminSpaceIds,
} from '@docmost/db/membership-invariant';
import { InjectKysely } from 'nestjs-kysely';
import { UserRole } from '../../../common/helpers/types/permission';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EventName } from '../../../common/events/event.contants';

@Injectable()
export class GroupService {
  constructor(
    private groupRepo: GroupRepo,
    private groupUserRepo: GroupUserRepo,
    private spaceMemberRepo: SpaceMemberRepo,
    private groupUserService: GroupUserService,
    private readonly watcherRepo: WatcherRepo,
    @InjectKysely() private readonly db: KyselyDB,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getGroupInfo(
    groupId: string,
    workspaceId: string,
    authUser?: User,
  ): Promise<Group> {
    const group = await this.groupRepo.findById(groupId, workspaceId, {
      includeMemberCount: true,
    });

    if (!group) {
      throw new NotFoundException('Group not found');
    }

    // For the MEMBER role, hide any groups the user does not belong to.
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

    return group;
  }

  async createGroup(
    authUser: User,
    workspaceId: string,
    createGroupDto: CreateGroupDto,
    trx?: KyselyTransaction,
  ): Promise<Group> {
    const groupExists = await this.groupRepo.findByName(
      createGroupDto.name,
      workspaceId,
    );
    if (groupExists) {
      throw new BadRequestException('Group name already exists');
    }
    const insertableGroup: InsertableGroup = {
      name: createGroupDto.name,
      description: createGroupDto.description,
      isDefault: false,
      creatorId: authUser.id,
      workspaceId: workspaceId,
    };

    const createdGroup = await this.groupRepo.insertGroup(insertableGroup, trx);

    if (createGroupDto?.userIds && createGroupDto.userIds.length > 0) {
      await this.groupUserService.addUsersToGroupBatch(
        createGroupDto.userIds,
        createdGroup.id,
        workspaceId,
      );
    }

    return createdGroup;
  }

  async updateGroup(
    workspaceId: string,
    updateGroupDto: UpdateGroupDto,
  ): Promise<Group> {
    const group = await this.groupRepo.findById(
      updateGroupDto.groupId,
      workspaceId,
      { includeMemberCount: true },
    );

    if (!group) {
      throw new NotFoundException('Group not found');
    }

    if (group.isDefault) {
      throw new BadRequestException('You cannot update a default group');
    }

    if (updateGroupDto.name) {
      const existingGroup = await this.groupRepo.findByName(
        updateGroupDto.name,
        workspaceId,
      );

      if (existingGroup && group.name !== existingGroup.name) {
        throw new BadRequestException('Group name already exists');
      }

      group.name = updateGroupDto.name;
    }

    if (updateGroupDto.description) {
      group.description = updateGroupDto.description;
    }

    await this.groupRepo.update(
      {
        name: updateGroupDto.name,
        description: updateGroupDto.description,
      },
      group.id,
      workspaceId,
    );

    return group;
  }

  async getWorkspaceGroups(
    workspaceId: string,
    paginationOptions: PaginationOptions,
    authUser?: User,
  ): Promise<CursorPaginationResult<Group>> {
    // Restrict groups for MEMBER to only their own groups.
    const isMember = authUser?.role === UserRole.MEMBER;

    return this.groupRepo.getGroupsPaginated(workspaceId, paginationOptions, {
      excludeDefaultGroup: isMember,
      memberUserId: isMember ? authUser.id : undefined,
    });
  }

  async deleteGroup(groupId: string, workspaceId: string): Promise<void> {
    const userIds = await executeMembershipTx(
      this.db,
      workspaceId,
      async (trx) => {
        const group = await this.groupRepo.findByIdOrThrow(
          groupId,
          workspaceId,
          {
            trx,
          },
        );
        if (group.isDefault) {
          throw new BadRequestException('You cannot delete a default group');
        }

        const userIds = await this.groupUserRepo.getUserIdsByGroupId(
          groupId,
          trx,
        );
        const spaceIds = await this.spaceMemberRepo.getSpaceIdsByGroupId(
          groupId,
          trx,
        );
        const adminSpaceIds = await getAffectedAdminSpaceIds(trx, workspaceId, {
          groupId,
        });
        await this.groupRepo.delete(groupId, workspaceId, { trx });
        await assertSpaceAdminsRemain(trx, workspaceId, adminSpaceIds);
        await this.watcherRepo.deleteByUsersWithoutSpacesAccess(
          userIds,
          spaceIds,
          { trx },
        );
        return userIds;
      },
    );
    await this.emitAccessChanged(workspaceId, userIds);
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
}
