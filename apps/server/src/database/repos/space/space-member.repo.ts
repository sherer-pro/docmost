import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { dbOrTx } from '@docmost/db/utils';
import { sql } from 'kysely';
import {
  InsertableSpaceMember,
  SpaceMember,
  UpdatableSpaceMember,
} from '@docmost/db/types/entity.types';
import {
  PaginationOptions,
  shouldIncludeArchived,
} from '../../pagination/pagination-options';
import { MemberInfo, UserSpaceRole } from './types';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';

@Injectable()
export class SpaceMemberRepo {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly groupRepo: GroupRepo,
    private readonly spaceRepo: SpaceRepo,
  ) {}

  async insertSpaceMember(
    insertableSpaceMember: InsertableSpaceMember,
    trx?: KyselyTransaction,
  ): Promise<void> {
    const db = dbOrTx(this.db, trx);
    await db
      .insertInto('spaceMembers')
      .values(insertableSpaceMember)
      .returningAll()
      .execute();
  }

  async updateSpaceMember(
    updatableSpaceMember: UpdatableSpaceMember,
    spaceMemberId: string,
    spaceId: string,
    trx?: KyselyTransaction,
  ): Promise<void> {
    await dbOrTx(this.db, trx)
      .updateTable('spaceMembers')
      .set(updatableSpaceMember)
      .where('id', '=', spaceMemberId)
      .where('spaceId', '=', spaceId)
      .execute();
  }

  async getSpaceMemberByTypeId(
    spaceId: string,
    opts: {
      userId?: string;
      groupId?: string;
    },
    trx?: KyselyTransaction,
  ): Promise<SpaceMember> {
    const db = dbOrTx(this.db, trx);
    let query = db
      .selectFrom('spaceMembers')
      .selectAll()
      .where('spaceId', '=', spaceId);
    if (opts.userId) {
      query = query.where('userId', '=', opts.userId);
    } else if (opts.groupId) {
      query = query.where('groupId', '=', opts.groupId);
    } else {
      throw new BadRequestException('Please provide a userId or groupId');
    }
    return query.executeTakeFirst();
  }

  async removeSpaceMemberById(
    memberId: string,
    spaceId: string,
    opts?: { trx?: KyselyTransaction },
  ): Promise<void> {
    const { trx } = opts;
    const db = dbOrTx(this.db, trx);
    await db
      .deleteFrom('spaceMembers')
      .where('id', '=', memberId)
      .where('spaceId', '=', spaceId)
      .execute();
  }

  async getSpaceMembersPaginated(
    spaceId: string,
    pagination: PaginationOptions,
  ) {
    let baseQuery = this.db
      .selectFrom('spaceMembers')
      .leftJoin('users', 'users.id', 'spaceMembers.userId')
      .leftJoin('groups', 'groups.id', 'spaceMembers.groupId')
      .select([
        'users.id as userId',
        'users.name as userName',
        'users.avatarUrl as userAvatarUrl',
        'users.email as userEmail',
        'groups.id as groupId',
        'groups.name as groupName',
        'groups.isDefault as groupIsDefault',
        'spaceMembers.role',
        'spaceMembers.createdAt',
      ])
      .select((eb) => this.groupRepo.withMemberCount(eb))
      .select(
        sql<number>`case when groups.id is not null then 1 else 0 end`.as(
          'isGroup',
        ),
      )
      .where('spaceId', '=', spaceId);

    if (pagination.query) {
      baseQuery = baseQuery.where((eb) =>
        eb(
          sql`f_unaccent(users.name)`,
          'ilike',
          sql`f_unaccent(${'%' + pagination.query + '%'})`,
        )
          .or(
            sql`users.email`,
            'ilike',
            sql`f_unaccent(${'%' + pagination.query + '%'})`,
          )
          .or(
            sql`f_unaccent(groups.name)`,
            'ilike',
            sql`f_unaccent(${'%' + pagination.query + '%'})`,
          ),
      );
    }

    const query = this.db.selectFrom(baseQuery.as('sub')).selectAll('sub');

    const result = await executeWithCursorPagination(query, {
      perPage: pagination.limit,
      cursor: pagination.cursor,
      beforeCursor: pagination.beforeCursor,
      fields: [
        { expression: 'sub.isGroup', direction: 'desc', key: 'isGroup' },
        { expression: 'sub.createdAt', direction: 'asc', key: 'createdAt' },
      ],
      parseCursor: (cursor) => ({
        isGroup: parseInt(cursor.isGroup, 10),
        createdAt: new Date(cursor.createdAt),
      }),
    });

    let memberInfo: MemberInfo;

    const members = result.items.map((member) => {
      if (member.userId) {
        memberInfo = {
          id: member.userId,
          name: member.userName,
          email: member.userEmail,
          avatarUrl: member.userAvatarUrl,
          type: 'user',
        };
      } else if (member.groupId) {
        memberInfo = {
          id: member.groupId,
          name: member.groupName,
          memberCount: member.memberCount as number,
          isDefault: member.groupIsDefault,
          type: 'group',
        };
      }

      return {
        ...memberInfo,
        role: member.role,
        createdAt: member.createdAt,
      };
    });

    result.items = members as any;

    return result;
  }

  /**
   * Returns effective user members of a space.
   * Includes direct user members and users inherited through group memberships.
   */
  async getSpaceUserMembers(spaceId: string, pagination: PaginationOptions) {
    const limit =
      pagination.limit && pagination.limit > 0 ? pagination.limit : 20;

    let query = this.db
      .selectFrom('users')
      .select(['users.id', 'users.name', 'users.email', 'users.avatarUrl'])
      .where('users.deletedAt', 'is', null)
      .where('users.deactivatedAt', 'is', null)
      .where('users.id', 'in', (eb) =>
        eb
          .selectFrom('spaceMembers as sm')
          .select('sm.userId as userId')
          .where('sm.spaceId', '=', spaceId)
          .where('sm.deletedAt', 'is', null)
          .where('sm.userId', 'is not', null)
          .union(
            eb
              .selectFrom('spaceMembers as sm')
              .innerJoin('groupUsers as gu', 'gu.groupId', 'sm.groupId')
              .innerJoin('groups as g', 'g.id', 'sm.groupId')
              .select('gu.userId as userId')
              .where('sm.spaceId', '=', spaceId)
              .where('sm.deletedAt', 'is', null)
              .where('g.deletedAt', 'is', null),
          ),
      );

    if (pagination.query) {
      query = query.where((eb) =>
        eb(
          sql`f_unaccent(users.name)`,
          'ilike',
          sql`f_unaccent(${'%' + pagination.query + '%'})`,
        ).or(
          sql`users.email`,
          'ilike',
          sql`f_unaccent(${'%' + pagination.query + '%'})`,
        ),
      );
    }

    const items = await query
      .distinct()
      .orderBy('users.name', 'asc')
      .limit(limit)
      .execute();

    return {
      items: items.map((user) => ({ ...user, type: 'user' })),
      limit,
    };
  }

  /*
   * we want to get a user's role in a space.
   * they user can be a member either directly or via a group
   * we will pass the user id and space id to return the user's roles
   * if the user is a member of the space via multiple groups
   * if the user has no space permission it should return an empty array,
   * maybe we should throw an exception?
   */
  async getUserSpaceRoles(
    userId: string,
    spaceId: string,
    trx?: KyselyTransaction,
  ): Promise<UserSpaceRole[]> {
    const db = dbOrTx(this.db, trx);
    const roles = await db
      .selectFrom('spaceMembers')
      .select(['userId', 'role'])
      .where('userId', '=', userId)
      .where('spaceId', '=', spaceId)
      .where('deletedAt', 'is', null)
      .unionAll(
        db
          .selectFrom('spaceMembers')
          .innerJoin('groupUsers', 'groupUsers.groupId', 'spaceMembers.groupId')
          .innerJoin('groups', 'groups.id', 'spaceMembers.groupId')
          .select(['groupUsers.userId', 'spaceMembers.role'])
          .where('groupUsers.userId', '=', userId)
          .where('spaceMembers.deletedAt', 'is', null)
          .where('groups.deletedAt', 'is', null)
          .where('spaceMembers.spaceId', '=', spaceId),
      )
      .execute();

    if (!roles || roles.length === 0) {
      return undefined;
    }
    return roles;
  }

  async getUserIdsWithSpaceAccess(
    userIds: string[],
    spaceId: string,
  ): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();

    const rows = await this.db
      .selectFrom('spaceMembers')
      .select('userId')
      .where('userId', 'in', userIds)
      .where('spaceId', '=', spaceId)
      .where('deletedAt', 'is', null)
      .unionAll(
        this.db
          .selectFrom('spaceMembers')
          .innerJoin('groupUsers', 'groupUsers.groupId', 'spaceMembers.groupId')
          .innerJoin('groups', 'groups.id', 'spaceMembers.groupId')
          .select('groupUsers.userId')
          .where('groupUsers.userId', 'in', userIds)
          .where('spaceMembers.spaceId', '=', spaceId)
          .where('spaceMembers.deletedAt', 'is', null)
          .where('groups.deletedAt', 'is', null),
      )
      .execute();

    return new Set(rows.map((r) => r.userId));
  }

  async getSpaceIdsByGroupId(
    groupId: string,
    trx?: KyselyTransaction,
  ): Promise<string[]> {
    const rows = await dbOrTx(this.db, trx)
      .selectFrom('spaceMembers')
      .select('spaceId')
      .where('groupId', '=', groupId)
      .execute();

    return rows.map((r) => r.spaceId);
  }

  getUserSpaceIdsQuery(
    userId: string,
    opts?: { includeArchived?: boolean; activeMembershipsOnly?: boolean },
  ) {
    const includeArchived = opts?.includeArchived === true;

    return this.db
      .selectFrom('spaceMembers')
      .innerJoin('spaces', 'spaces.id', 'spaceMembers.spaceId')
      .select('spaces.id')
      .where('spaces.deletedAt', 'is', null)
      .where('userId', '=', userId)
      .$if(opts?.activeMembershipsOnly === true, (qb) =>
        qb.where('spaceMembers.deletedAt', 'is', null),
      )
      .$if(!includeArchived, (qb) => qb.where('spaces.archivedAt', 'is', null))
      .union(
        this.db
          .selectFrom('spaceMembers')
          .innerJoin('groupUsers', 'groupUsers.groupId', 'spaceMembers.groupId')
          .innerJoin('spaces', 'spaces.id', 'spaceMembers.spaceId')
          .select('spaces.id')
      .where('spaces.deletedAt', 'is', null)
          .where('groupUsers.userId', '=', userId)
          .$if(opts?.activeMembershipsOnly === true, (qb) =>
            qb
              .innerJoin('groups', 'groups.id', 'spaceMembers.groupId')
              .where('spaceMembers.deletedAt', 'is', null)
              .where('groups.deletedAt', 'is', null)
              .whereRef('groups.workspaceId', '=', 'spaces.workspaceId'),
          )
          .$if(!includeArchived, (qb) =>
            qb.where('spaces.archivedAt', 'is', null),
          ),
      )
      .union(
        this.db
          .selectFrom('pageAccessRules')
          .innerJoin('pages', 'pages.id', 'pageAccessRules.pageId')
          .innerJoin('spaces', 'spaces.id', 'pageAccessRules.spaceId')
          .select('spaces.id')
      .where('spaces.deletedAt', 'is', null)
          .where('pageAccessRules.principalType', '=', 'user')
          .where('pageAccessRules.userId', '=', userId)
          .where('pageAccessRules.effect', '=', 'allow')
          .where('pages.deletedAt', 'is', null)
          .$if(!includeArchived, (qb) =>
            qb.where('spaces.archivedAt', 'is', null),
          ),
      )
      .union(
        this.db
          .selectFrom('pageAccessRules')
          .innerJoin(
            'groupUsers',
            'groupUsers.groupId',
            'pageAccessRules.groupId',
          )
          .innerJoin('pages', 'pages.id', 'pageAccessRules.pageId')
          .innerJoin('spaces', 'spaces.id', 'pageAccessRules.spaceId')
          .select('spaces.id')
      .where('spaces.deletedAt', 'is', null)
          .where('groupUsers.userId', '=', userId)
          .$if(opts?.activeMembershipsOnly === true, (qb) =>
            qb
              .innerJoin('groups', 'groups.id', 'pageAccessRules.groupId')
              .where('groups.deletedAt', 'is', null)
              .whereRef('groups.workspaceId', '=', 'spaces.workspaceId'),
          )
          .where('pageAccessRules.principalType', '=', 'group')
          .where('pageAccessRules.effect', '=', 'allow')
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('pageAccessRules as userDeny')
                  .select('userDeny.id')
                  .whereRef('userDeny.pageId', '=', 'pageAccessRules.pageId')
                  .where('userDeny.principalType', '=', 'user')
                  .where('userDeny.userId', '=', userId)
                  .where('userDeny.effect', '=', 'deny'),
              ),
            ),
          )
          .where('pages.deletedAt', 'is', null)
          .$if(!includeArchived, (qb) =>
            qb.where('spaces.archivedAt', 'is', null),
          ),
      );
  }

  async getUserSpaceIds(userId: string): Promise<string[]> {
    const membership = await this.getUserSpaceIdsQuery(userId).execute();
    return membership.map((space) => space.id);
  }

  async getUserSpaces(userId: string, pagination: PaginationOptions) {
    const includeArchived = shouldIncludeArchived(pagination);
    let query = this.db
      .selectFrom('spaces')
      .selectAll()
      .select((eb) => [this.spaceRepo.withMemberCount(eb)])
      .where(
        'id',
        'in',
        this.getUserSpaceIdsQuery(userId, { includeArchived }),
      );

    if (pagination.query) {
      query = query.where((eb) =>
        eb(
          sql`f_unaccent(name)`,
          'ilike',
          sql`f_unaccent(${'%' + pagination.query + '%'})`,
        ).or(
          sql`f_unaccent(description)`,
          'ilike',
          sql`f_unaccent(${'%' + pagination.query + '%'})`,
        ),
      );
    }

    return executeWithCursorPagination(query, {
      perPage: pagination.limit,
      cursor: pagination.cursor,
      beforeCursor: pagination.beforeCursor,
      fields: [{ expression: 'id', direction: 'asc' }],
      parseCursor: (cursor) => ({ id: cursor.id }),
    });
  }
}
