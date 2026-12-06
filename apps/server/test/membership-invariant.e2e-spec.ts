import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CamelCasePlugin,
  FileMigrationProvider,
  Kysely,
  Migrator,
  sql,
} from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { SpaceRole, UserRole } from '../src/common/helpers/types/permission';
import { GroupService } from '../src/core/group/services/group.service';
import { GroupUserService } from '../src/core/group/services/group-user.service';
import { SpacePolicyService } from '../src/core/space-policy/space-policy.service';
import { SpaceMemberService } from '../src/core/space/services/space-member.service';
import { SpaceService } from '../src/core/space/services/space.service';
import { SsoService } from '../src/core/sso/sso.service';
import { WorkspaceService } from '../src/core/workspace/services/workspace.service';
import { executeMembershipTx } from '../src/database/membership-invariant';
import { postgres } from '../src/database/postgres-client';
import { GroupRepo } from '../src/database/repos/group/group.repo';
import { GroupUserRepo } from '../src/database/repos/group/group-user.repo';
import { QueueOutboxRepo } from '../src/database/repos/queue-outbox/queue-outbox.repo';
import { SpaceMemberRepo } from '../src/database/repos/space/space-member.repo';
import { SpaceRepo } from '../src/database/repos/space/space.repo';
import { UserRepo } from '../src/database/repos/user/user.repo';
import { WatcherRepo } from '../src/database/repos/watcher/watcher.repo';
import { WorkspaceRepo } from '../src/database/repos/workspace/workspace.repo';
import { KyselyDB } from '../src/database/types/kysely.types';
import { User } from '../src/database/types/entity.types';
import { QueueOutboxService } from '../src/integrations/queue/outbox/queue-outbox.service';

const databaseUrl = process.env.MEMBERSHIP_INVARIANT_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite('Membership invariant PostgreSQL acceptance', () => {
  const schema = `membership_${randomUUID().replace(/-/g, '')}`;
  const ownerError = 'There must be at least one workspace owner';
  const adminError = 'There must be at least one space admin with full access';
  let db: KyselyDB;
  let workspaceId: string;
  let userRepo: UserRepo;
  let groupUserRepo: GroupUserRepo;
  let workspace: WorkspaceService;
  let spaces: SpaceService;
  let spaceMembers: SpaceMemberService;
  let groups: GroupService;
  let groupUsers: GroupUserService;
  let sso: SsoService;

  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(target.hostname) ||
      !target.pathname.endsWith('_test')
    ) {
      throw new Error('A dedicated local test database is required');
    }

    db = new Kysely({
      dialect: new PostgresJSDialect({
        postgres: postgres(databaseUrl!, {
          max: 5,
          onnotice: () => {},
          connection: {
            search_path: `${schema}, public`,
            application_name: schema,
            statement_timeout: 10_000,
          },
        }),
      }),
      plugins: [new CamelCasePlugin()],
    });
    await db.schema.createSchema(schema).execute();
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      APP_SECRET: randomBytes(32).toString('hex'),
    });
    try {
      const { error } = await new Migrator({
        db: db.withoutPlugins(),
        migrationTableSchema: schema,
        provider: new FileMigrationProvider({
          fs,
          path,
          migrationFolder: path.join(__dirname, '../src/database/migrations'),
        }),
      }).migrateToLatest();
      if (error) throw error;
    } finally {
      env.restore();
    }

    const events = new EventEmitter2();
    const spaceRepo = new SpaceRepo(db, events);
    userRepo = new UserRepo(db);
    const workspaceRepo = new WorkspaceRepo(db);
    const groupRepo = new GroupRepo(db);
    groupUserRepo = new GroupUserRepo(db, groupRepo, userRepo);
    const watcherRepo = new WatcherRepo(db);
    const spaceMemberRepo = new SpaceMemberRepo(db, groupRepo, spaceRepo);
    const outbox = new QueueOutboxService(
      db,
      new QueueOutboxRepo(db),
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    );
    jest.spyOn(outbox, 'kick').mockImplementation(() => {});
    spaceMembers = new SpaceMemberService(
      spaceMemberRepo,
      groupUserRepo,
      spaceRepo,
      watcherRepo,
      null,
      db,
      events,
    );
    spaces = new SpaceService(
      spaceRepo,
      spaceMembers,
      null,
      workspaceRepo,
      null,
      null,
      db,
      null,
      events,
    );
    workspace = new WorkspaceService(
      workspaceRepo,
      spaces,
      spaceMembers,
      groupRepo,
      groupUserRepo,
      userRepo,
      null,
      null,
      null,
      watcherRepo,
      db,
      null,
      events,
      null,
      null,
      outbox,
    );
    groupUsers = new GroupUserService(
      groupUserRepo,
      spaceMemberRepo,
      userRepo,
      groupRepo,
      watcherRepo,
      db,
      events,
    );
    groups = new GroupService(
      groupRepo,
      groupUserRepo,
      spaceMemberRepo,
      groupUsers,
      watcherRepo,
      db,
      events,
    );
    sso = new SsoService(
      db,
      userRepo,
      null,
      null,
      null,
      null,
      null,
      new SpacePolicyService(db),
      null,
      null,
      events,
    );
  }, 45_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await db.schema.dropSchema(schema).ifExists().cascade().execute();
    } finally {
      await db.destroy();
    }
  });

  beforeEach(async () => {
    const row = await db
      .insertInto('workspaces')
      .values({ name: 'Membership test' })
      .returning('id')
      .executeTakeFirstOrThrow();
    workspaceId = row.id;
  });

  function user(role: UserRole = UserRole.MEMBER) {
    return db
      .insertInto('users')
      .values({
        workspaceId,
        name: 'Test user',
        email: `${randomUUID()}@example.test`,
        role,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  function createSpace(creator: User, slug: string) {
    return spaces.createSpace(creator, workspaceId, {
      slug,
      name: 'Test space',
    });
  }

  async function giveGroupRole(
    spaceId: string,
    userIds: string[],
    role = SpaceRole.ADMIN,
  ) {
    const group = await db
      .insertInto('groups')
      .values({ name: randomUUID(), workspaceId, isDefault: false })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (userIds.length) {
      await groupUsers.addUsersToGroupBatch(userIds, group.id, workspaceId);
    }
    await spaceMembers.addGroupToSpace(group.id, spaceId, role, workspaceId);
    return group.id;
  }

  async function race(
    first: () => Promise<unknown>,
    second: () => Promise<unknown>,
    error: string,
  ) {
    let outcomes: Promise<PromiseSettledResult<unknown>[]>;
    try {
      await executeMembershipTx(db, workspaceId, async () => {
        outcomes = Promise.allSettled([first(), second()]);
        // Verify both service calls are waiting on the same held database lock.
        const deadline = Date.now() + 3000;
        do {
          const { rows } = await sql<{ waiting: number }>`
            select count(*)::int as waiting
            from pg_locks as queued
            join pg_stat_activity as session on session.pid = queued.pid
            join pg_locks as held
              on held.locktype = queued.locktype and held.database = queued.database
              and held.classid = queued.classid and held.objid = queued.objid
              and held.objsubid = queued.objsubid and held.granted
            where queued.locktype = 'advisory'
              and not queued.granted
              and session.application_name = ${schema}
          `.execute(db);
          if (rows[0].waiting === 2) return;
          await delay(20);
        } while (Date.now() < deadline);
        throw new Error(
          'Both membership transactions did not queue at the workspace lock',
        );
      });
    } catch (error) {
      await outcomes;
      throw error;
    }
    const results = await outcomes;
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.find((result) => result.status === 'rejected'),
    ).toMatchObject({
      reason: { message: error, status: 400 },
    });
  }

  it('transfers workspace ownership and ignores deactivated or deleted owners', async () => {
    const original = await user(UserRole.OWNER);
    const successor = await user();
    const inactive = await user(UserRole.OWNER);
    const deleted = await user(UserRole.OWNER);
    await db
      .updateTable('users')
      .set({ deactivatedAt: new Date() })
      .where('id', '=', inactive.id)
      .execute();
    await db
      .updateTable('users')
      .set({ deletedAt: new Date() })
      .where('id', '=', deleted.id)
      .execute();
    const demote = () =>
      workspace.updateWorkspaceUserRole(
        original,
        { userId: original.id, role: UserRole.MEMBER },
        workspaceId,
      );
    await expect(demote()).rejects.toThrow(ownerError);
    // The snapshots model already authorized owner requests racing with offboarding.
    await expect(
      workspace.deactivateUser(inactive, original.id, workspaceId),
    ).rejects.toThrow(ownerError);
    await expect(
      workspace.deleteUser(inactive, original.id, workspaceId),
    ).rejects.toThrow(ownerError);

    await workspace.updateWorkspaceUserRole(
      original,
      { userId: successor.id, role: UserRole.OWNER },
      workspaceId,
    );
    await demote();
    await workspace.deleteUser(successor, original.id, workspaceId);
    expect(
      await userRepo.activeRoleCountByWorkspaceId(UserRole.OWNER, workspaceId),
    ).toBe(1);
    expect(await userRepo.findById(original.id, workspaceId)).toMatchObject({
      deletedAt: expect.any(Date),
    });
  });

  it('blocks competing workspace demotion and deactivation on distinct connections', async () => {
    const first = await user(UserRole.OWNER);
    const second = await user(UserRole.OWNER);
    await race(
      () =>
        workspace.updateWorkspaceUserRole(
          first,
          { userId: first.id, role: UserRole.MEMBER },
          workspaceId,
        ),
      () => workspace.deactivateUser(first, second.id, workspaceId),
      ownerError,
    );
    expect(
      await userRepo.activeRoleCountByWorkspaceId(UserRole.OWNER, workspaceId),
    ).toBe(1);
  });

  it('transfers space admin to an active group member and rejects empty or inactive grants', async () => {
    const direct = await user(UserRole.OWNER);
    const groupAdmin = await user();
    const inactive = await user();
    const deleted = await user();
    await db
      .updateTable('users')
      .set({ deactivatedAt: new Date() })
      .where('id', '=', inactive.id)
      .execute();
    await db
      .updateTable('users')
      .set({ deletedAt: new Date() })
      .where('id', '=', deleted.id)
      .execute();
    const space = await createSpace(direct, 'transfer');
    await giveGroupRole(space.id, []);
    await giveGroupRole(space.id, [inactive.id, deleted.id]);
    const removeDirect = () =>
      spaceMembers.removeMemberFromSpace(
        { spaceId: space.id, userId: direct.id, groupId: undefined },
        workspaceId,
      );
    await expect(removeDirect()).rejects.toThrow(adminError);

    const groupId = await giveGroupRole(
      space.id,
      [groupAdmin.id],
      SpaceRole.WRITER,
    );
    await spaceMembers.updateSpaceMemberRole(
      { spaceId: space.id, groupId, userId: undefined, role: SpaceRole.ADMIN },
      workspaceId,
    );
    await removeDirect();
    await expect(
      spaceMembers.updateSpaceMemberRole(
        {
          spaceId: space.id,
          groupId,
          userId: undefined,
          role: SpaceRole.WRITER,
        },
        workspaceId,
      ),
    ).rejects.toThrow(adminError);
    await expect(
      spaceMembers.removeMemberFromSpace(
        { spaceId: space.id, groupId, userId: undefined },
        workspaceId,
      ),
    ).rejects.toThrow(adminError);
    await expect(groups.deleteGroup(groupId, workspaceId)).rejects.toThrow(
      adminError,
    );
    await expect(
      groupUsers.removeUserFromGroup(groupAdmin.id, groupId, workspaceId),
    ).rejects.toThrow(adminError);
    expect(await groupUserRepo.getUserIdsByGroupId(groupId)).toEqual([
      groupAdmin.id,
    ]);
  });

  it('allows removing a redundant grant and protects archived spaces from offboarding', async () => {
    const owner = await user(UserRole.OWNER);
    const admin = await user();
    const space = await createSpace(admin, 'archived');
    const groupId = await giveGroupRole(space.id, [admin.id]);
    await groupUsers.removeUserFromGroup(admin.id, groupId, workspaceId);
    await db
      .updateTable('spaces')
      .set({ archivedAt: new Date() })
      .where('id', '=', space.id)
      .execute();
    await expect(
      workspace.deactivateUser(owner, admin.id, workspaceId),
    ).rejects.toThrow(adminError);
    await expect(
      workspace.deleteUser(owner, admin.id, workspaceId),
    ).rejects.toThrow(adminError);
    expect(await userRepo.findById(admin.id, workspaceId)).toMatchObject({
      deactivatedAt: null,
      deletedAt: null,
    });
  });

  it('blocks competing direct demotion and group deletion on distinct connections', async () => {
    const direct = await user(UserRole.OWNER);
    const inherited = await user();
    const space = await createSpace(direct, 'mixedrace');
    const groupId = await giveGroupRole(space.id, [inherited.id]);
    await race(
      () =>
        spaceMembers.updateSpaceMemberRole(
          {
            spaceId: space.id,
            userId: direct.id,
            groupId: undefined,
            role: SpaceRole.WRITER,
          },
          workspaceId,
        ),
      () => groups.deleteGroup(groupId, workspaceId),
      adminError,
    );
    const grants = await db
      .selectFrom('spaceMembers')
      .select('role')
      .where('spaceId', '=', space.id)
      .where('role', '=', SpaceRole.ADMIN)
      .execute();
    expect(grants).toHaveLength(1);
  });

  it('blocks competing user offboarding and direct removal of the replacement admin', async () => {
    const direct = await user(UserRole.OWNER);
    const inherited = await user();
    const space = await createSpace(direct, 'offboardingrace');
    const groupId = await giveGroupRole(space.id, [inherited.id]);
    await race(
      () =>
        spaceMembers.removeMemberFromSpace(
          { spaceId: space.id, userId: direct.id, groupId: undefined },
          workspaceId,
        ),
      () => workspace.deleteUser(direct, inherited.id, workspaceId),
      adminError,
    );
    const member = await userRepo.findById(inherited.id, workspaceId);
    const directGrant = await db
      .selectFrom('spaceMembers')
      .select('id')
      .where('spaceId', '=', space.id)
      .where('userId', '=', direct.id)
      .executeTakeFirst();
    expect(Boolean(directGrant)).toBe(Boolean(member.deletedAt));
    expect(await groupUserRepo.getUserIdsByGroupId(groupId)).toEqual(
      member.deletedAt ? [] : [inherited.id],
    );
  });

  it('does not create a space when the creator has been deactivated', async () => {
    const owner = await user(UserRole.OWNER);
    const creator = await user();
    await workspace.deactivateUser(owner, creator.id, workspaceId);
    await expect(createSpace(creator, 'inactive')).rejects.toThrow(adminError);
    expect(
      await db
        .selectFrom('spaces')
        .select('id')
        .where('workspaceId', '=', workspaceId)
        .execute(),
    ).toEqual([]);
  });

  it('rolls back SSO revocation until an independent space admin is appointed', async () => {
    const direct = await user(UserRole.OWNER);
    const inherited = await user();
    const space = await createSpace(direct, 'sso');
    const groupId = await giveGroupRole(space.id, [inherited.id]);
    const provider = await db
      .insertInto('authProviders')
      .values({
        workspaceId,
        name: 'Test provider',
        type: 'oidc',
        isEnabled: true,
        groupSync: true,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const mapping = await db
      .insertInto('authProviderGroupMappings')
      .values({
        authProviderId: provider.id,
        externalGroupId: 'admins',
        groupId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('authProviderGroupMemberships')
      .values({
        authProviderId: provider.id,
        userId: inherited.id,
        groupId,
        ownsGroupMembership: true,
      })
      .execute();
    await spaceMembers.removeMemberFromSpace(
      { spaceId: space.id, userId: direct.id, groupId: undefined },
      workspaceId,
    );

    await expect(sso['syncGroups'](provider, inherited, [])).rejects.toThrow(
      adminError,
    );
    await expect(
      sso.updateGroupMapping(
        { mappingId: mapping.id, externalGroupId: 'reassigned' },
        workspaceId,
      ),
    ).rejects.toThrow(adminError);
    await expect(
      sso.deleteGroupMapping(mapping.id, workspaceId),
    ).rejects.toThrow(adminError);
    await expect(
      sso.updateProvider(
        { providerId: provider.id, isEnabled: false },
        workspaceId,
      ),
    ).rejects.toThrow(adminError);
    await expect(sso.deleteProvider(provider.id, workspaceId)).rejects.toThrow(
      adminError,
    );
    expect(await groupUserRepo.getUserIdsByGroupId(groupId)).toEqual([
      inherited.id,
    ]);
    expect(
      await db
        .selectFrom('authProviderGroupMemberships')
        .select('id')
        .where('authProviderId', '=', provider.id)
        .execute(),
    ).toHaveLength(1);
    expect(
      await db
        .selectFrom('authProviderGroupMappings')
        .select('externalGroupId')
        .where('id', '=', mapping.id)
        .executeTakeFirst(),
    ).toEqual({ externalGroupId: 'admins' });
    expect(
      await db
        .selectFrom('authProviders')
        .select(['isEnabled', 'deletedAt'])
        .where('id', '=', provider.id)
        .executeTakeFirst(),
    ).toEqual({ isEnabled: true, deletedAt: null });

    await spaceMembers.addMembersToSpaceBatch(
      {
        spaceId: space.id,
        role: SpaceRole.ADMIN,
        userIds: [direct.id],
        groupIds: [],
      },
      direct,
      workspaceId,
    );
    await sso.deleteGroupMapping(mapping.id, workspaceId);
    expect(await groupUserRepo.getUserIdsByGroupId(groupId)).toEqual([]);
  });
});
