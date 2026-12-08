import { BadRequestException } from '@nestjs/common';
import { sql } from 'kysely';
import { SpaceRole } from '../common/helpers/types/permission';
import { KyselyDB, KyselyTransaction } from './types/kysely.types';

const membershipLockKey = (workspaceId: string) =>
  sql`hashtextextended(${`membership-invariant:${workspaceId}`}, 0)`;

export async function lockMembershipForRead(trx: KyselyTransaction, workspaceId: string) {
  await sql`select pg_advisory_xact_lock_shared(${membershipLockKey(workspaceId)})`.execute(trx);
}

export async function executeMembershipTx<T>(
  db: KyselyDB,
  workspaceId: string,
  mutate: (trx: KyselyTransaction) => Promise<T>,
): Promise<T> {
  return db
    .transaction()
    .setIsolationLevel('read committed')
    .execute(async (trx) => {
      // Take the workspace lock before reading memberships or locking any rows.
      // Later statements see the previous holder's committed membership changes.
      await sql`
        select pg_advisory_xact_lock(
          ${membershipLockKey(workspaceId)}
        )
      `.execute(trx);
      return mutate(trx);
    });
}

function activeSpaceAdminGrants(trx: KyselyTransaction, workspaceId: string) {
  const memberships = trx
    .selectFrom('spaceMembers as sm')
    .innerJoin('spaces as s', 's.id', 'sm.spaceId')
    .select(['sm.spaceId', 'sm.id as membershipId', 'sm.groupId'])
    .where('s.workspaceId', '=', workspaceId)
    .where('s.deletedAt', 'is', null)
    .where('sm.role', '=', SpaceRole.ADMIN)
    .where('sm.deletedAt', 'is', null);

  return trx
    .selectFrom(
      memberships
        .select('sm.userId')
        .where('sm.userId', 'is not', null)
        .unionAll(
          memberships
            .innerJoin('groups as g', 'g.id', 'sm.groupId')
            .innerJoin('groupUsers as gu', 'gu.groupId', 'g.id')
            .select('gu.userId')
            .where('g.workspaceId', '=', workspaceId)
            .where('g.deletedAt', 'is', null),
        )
        .as('grant'),
    )
    .innerJoin('users as u', 'u.id', 'grant.userId')
    .where('u.workspaceId', '=', workspaceId)
    .where('u.deletedAt', 'is', null)
    .where('u.deactivatedAt', 'is', null);
}

// Inspect only spaces whose active admin access can be reduced by this change.
export async function getAffectedAdminSpaceIds(
  trx: KyselyTransaction,
  workspaceId: string,
  {
    userId,
    groupId,
    membershipId,
  }: {
    userId?: string;
    groupId?: string;
    membershipId?: string;
  },
): Promise<string[]> {
  let query = activeSpaceAdminGrants(trx, workspaceId)
    .select('grant.spaceId')
    .distinct();
  if (userId) query = query.where('u.id', '=', userId);
  if (groupId) query = query.where('grant.groupId', '=', groupId);
  if (membershipId)
    query = query.where('grant.membershipId', '=', membershipId);
  const rows = await query.execute();
  return rows.map(({ spaceId }) => spaceId);
}

export async function assertSpaceAdminsRemain(
  trx: KyselyTransaction,
  workspaceId: string,
  spaceIds: string[],
): Promise<void> {
  if (!spaceIds.length) return;

  const orphanedSpace = await trx
    .selectFrom('spaces')
    .select('id')
    .where('workspaceId', '=', workspaceId)
    .where('deletedAt', 'is', null)
    .where(sql<boolean>`${sql.ref('spaces.id')} = any(${spaceIds}::uuid[])`)
    .where(({ not, exists, ref }) =>
      not(
        exists(
          activeSpaceAdminGrants(trx, workspaceId)
            .select('grant.spaceId')
            .where('grant.spaceId', '=', ref('spaces.id')),
        ),
      ),
    )
    .limit(1)
    .executeTakeFirst();
  if (orphanedSpace) {
    throw new BadRequestException(
      'There must be at least one space admin with full access',
    );
  }
}
