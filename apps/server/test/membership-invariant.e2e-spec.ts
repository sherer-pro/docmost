import * as JSZip from 'jszip';
import { Readable } from 'node:stream';
import { buffer as readBuffer } from 'node:stream/consumers';
import { FileImportTaskService } from '../src/integrations/import/services/file-import-task.service';
import * as collaborationText from '../src/collaboration/collaboration.util';
import { ImportService } from '../src/integrations/import/services/import.service';
import { ImportAttachmentService } from '../src/integrations/import/services/import-attachment.service';
import { SignupService } from '../src/core/auth/services/signup.service';
import { ImportAccessDenied, ImportAccessService } from '../src/integrations/import/services/import-access.service';
import WorkspaceAbilityFactory from '../src/core/casl/abilities/workspace-ability.factory';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from '@hocuspocus/provider';
import { Server } from '@hocuspocus/server';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import Redis from 'ioredis';
import { WebSocket } from 'ws';
import {
  CamelCasePlugin,
  FileMigrationProvider,
  Kysely,
  Migrator,
  sql,
} from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { SpaceRole, UserRole } from '../src/common/helpers/types/permission';
import { EventName } from '../src/common/events/event.contants';
import { AuthenticationExtension } from '../src/collaboration/extensions/authentication.extension';
import { JwtPayload, JwtType } from '../src/core/auth/dto/jwt-payload';
import {
  JWT_ALGORITHM,
  JWT_ISSUER,
  TokenService,
} from '../src/core/auth/services/token.service';
import { JwtStrategy } from '../src/core/auth/strategies/jwt.strategy';
import SpaceAbilityFactory from '../src/core/casl/abilities/space-ability.factory';
import { GroupService } from '../src/core/group/services/group.service';
import { GroupUserService } from '../src/core/group/services/group-user.service';
import { PageAccessService } from '../src/core/page-access/page-access.service';
import { SpacePolicyService } from '../src/core/space-policy/space-policy.service';
import { SpaceMemberService } from '../src/core/space/services/space-member.service';
import { SpaceService } from '../src/core/space/services/space.service';
import { SpaceController } from '../src/core/space/space.controller';
import { SessionActivityService } from '../src/core/session/session-activity.service';
import { SsoService } from '../src/core/sso/sso.service';
import { WorkspaceService } from '../src/core/workspace/services/workspace.service';
import { executeMembershipTx } from '../src/database/membership-invariant';
import { postgres } from '../src/database/postgres-client';
import { GroupRepo } from '../src/database/repos/group/group.repo';
import { GroupUserRepo } from '../src/database/repos/group/group-user.repo';
import { PageAccessRuleRepo } from '../src/database/repos/page/page-access-rule.repo';
import { PageRepo } from '../src/database/repos/page/page.repo';
import { QueueOutboxRepo } from '../src/database/repos/queue-outbox/queue-outbox.repo';
import { UserSessionRepo } from '../src/database/repos/session/user-session.repo';
import { SpaceMemberRepo } from '../src/database/repos/space/space-member.repo';
import { SpaceRepo } from '../src/database/repos/space/space.repo';
import { UserRepo } from '../src/database/repos/user/user.repo';
import { WatcherRepo } from '../src/database/repos/watcher/watcher.repo';
import { WorkspaceRepo } from '../src/database/repos/workspace/workspace.repo';
import { KyselyDB } from '../src/database/types/kysely.types';
import { User } from '../src/database/types/entity.types';
import { QueueOutboxService } from '../src/integrations/queue/outbox/queue-outbox.service';
import { EnvironmentService } from '../src/integrations/environment/environment.service';
import { AuthorizationChangeRelay } from '../src/integrations/redis/authorization-change-relay';

const databaseUrl = process.env.MEMBERSHIP_INVARIANT_TEST_DATABASE_URL;
const redisUrl = process.env.MEMBERSHIP_INVARIANT_TEST_REDIS_URL;
const suite = databaseUrl ? describe : describe.skip;

suite('Membership invariant PostgreSQL acceptance', () => {
  const schema = `membership_${randomUUID().replace(/-/g, '')}`;
  const ownerError = 'There must be at least one workspace owner';
  const adminError = 'There must be at least one space admin with full access';
  let db: KyselyDB;
  let workspaceId: string;
  let userRepo: UserRepo;
  let workspaceRepo: WorkspaceRepo;
  let groupUserRepo: GroupUserRepo;
  let spaceMemberRepo: SpaceMemberRepo;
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
    workspaceRepo = new WorkspaceRepo(db);
    const groupRepo = new GroupRepo(db);
    groupUserRepo = new GroupUserRepo(db, groupRepo, userRepo);
    const watcherRepo = new WatcherRepo(db);
    spaceMemberRepo = new SpaceMemberRepo(db, groupRepo, spaceRepo);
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
    sso = createSso(null, events);
  }, 45_000);

  function createSso(relay: AuthorizationChangeRelay, events: EventEmitter2) {
    return new SsoService(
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
      relay,
      events,
    );
  }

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

  it('commits exactly one initial setup and recovers after a rolled back setup', async () => {
    const empty = schema + '_setup';
    await db.schema.createSchema(empty).execute();
    try {
      const fixture = db.withSchema(empty);
      for (const table of ['workspaces', 'users']) {
        await sql`create table ${sql.id(empty, table)} (like ${sql.id(schema, table)} including all)`.execute(
          db,
        );
      }
      const create = jest.fn(async (_user, data, trx) =>
        trx
          .insertInto('workspaces')
          .values({ name: data.name })
          .returningAll()
          .executeTakeFirstOrThrow(),
      );
      const signup = new SignupService(
        new UserRepo(fixture),
        { create } as any,
        null,
        fixture,
      );
      const account = () => ({
        name: 'Owner',
        email: `${randomUUID()}@example.test`,
        password: randomBytes(24).toString('base64url'),
        workspaceName: 'First setup',
      });
      create.mockRejectedValueOnce(new Error('Fixture rollback'));
      await expect(signup.initialSetup(account())).rejects.toThrow(
        'Fixture rollback',
      );
      expect(
        await fixture.selectFrom('users').select('id').execute(),
      ).toHaveLength(0);
      const outcomes = await Promise.allSettled([
        signup.initialSetup(account()),
        signup.initialSetup(account()),
      ]);
      expect(
        outcomes.filter((item) => item.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(outcomes.find((item) => item.status === 'rejected')).toMatchObject(
        { reason: { status: 403 } },
      );
      expect(
        await fixture.selectFrom('users').select('role').execute(),
      ).toEqual([{ role: UserRole.OWNER }]);
      expect(
        await fixture.selectFrom('workspaces').select('id').execute(),
      ).toHaveLength(1);
    } finally {
      await db.schema.dropSchema(empty).cascade().execute();
    }
  });

  it('validates import grants in the writing transaction after a change of access', async () => {
    const admin = await user(UserRole.OWNER);
    const writer = await user();
    const target = await createSpace(admin, 'importaccess');
    const spaceRepo = new SpaceRepo(db, new EventEmitter2());
    const access = new ImportAccessService(
      new SpaceAbilityFactory(spaceMemberRepo, db),
      new WorkspaceAbilityFactory(),
      userRepo,
      workspaceRepo,
      spaceRepo,
    );
    const task = {
      workspaceId,
      spaceId: target.id,
      creatorId: writer.id,
      options: null,
    };
    const check = () =>
      db.transaction().execute((trx) => access.assertTask(task, trx));
    await spaceMembers.addUserToSpace(
      writer.id,
      target.id,
      SpaceRole.WRITER,
      workspaceId,
    );
    await expect(check()).resolves.toBeUndefined();
    await spaceMembers.removeMemberFromSpace(
      { spaceId: target.id, userId: writer.id, groupId: undefined },
      workspaceId,
    );
    await expect(check()).rejects.toBeInstanceOf(ImportAccessDenied);
    const group = await giveGroupRole(target.id, [writer.id], SpaceRole.WRITER);
    await expect(check()).resolves.toBeUndefined();
    await groupUsers.removeUserFromGroup(writer.id, group, workspaceId);
    await expect(check()).rejects.toBeInstanceOf(ImportAccessDenied);
    await spaceMembers.addUserToSpace(
      writer.id,
      target.id,
      SpaceRole.ADMIN,
      workspaceId,
    );
    await expect(
      db.transaction().execute((trx) =>
        access.assertTask(
          {
            ...task,
            options: { applyDictionary: true },
          },
          trx,
        ),
      ),
    ).rejects.toBeInstanceOf(ImportAccessDenied);
    await spaceMembers.updateSpaceMemberRole(
      {
        spaceId: target.id,
        userId: writer.id,
        groupId: undefined,
        role: SpaceRole.READER,
      },
      workspaceId,
    );
    await expect(check()).rejects.toBeInstanceOf(ImportAccessDenied);
    const adminTask = { ...task, creatorId: admin.id };
    await db
      .updateTable('spaces')
      .set({ archivedAt: new Date() })
      .where('id', '=', target.id)
      .execute();
    await expect(
      db.transaction().execute((trx) => access.assertTask(adminTask, trx)),
    ).rejects.toBeInstanceOf(ImportAccessDenied);
    await db
      .updateTable('spaces')
      .set({ archivedAt: null })
      .where('id', '=', target.id)
      .execute();
    await db
      .updateTable('users')
      .set({ deactivatedAt: new Date() })
      .where('id', '=', admin.id)
      .execute();
    await expect(
      db.transaction().execute((trx) => access.assertTask(adminTask, trx)),
    ).rejects.toBeInstanceOf(ImportAccessDenied);
  });

  it.each([true, false])('commits a prepared import once only with current access (revoked=%s)', async (revoked) => {
    const owner = await user(UserRole.OWNER);
    const writer = await user();
    const target = await createSpace(owner, 'queueimport');
    await spaceMembers.addUserToSpace(
      writer.id,
      target.id,
      SpaceRole.WRITER,
      workspaceId,
    );
    const archive = new JSZip();
    archive.file('fixture.html', '<h1>Import fixture</h1><img src="fixture.png">');
    archive.file('fixture.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
    const bytes = await archive.generateAsync({ type: 'nodebuffer' });
    const task = await db
      .insertInto('fileTasks')
      .values({
        type: 'import',
        source: 'generic',
        status: 'pending',
        fileName: 'fixture.zip',
        filePath: 'fixture.zip',
        fileExt: 'zip',
        creatorId: writer.id,
        spaceId: target.id,
        workspaceId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await db
      .insertInto('fileTaskImportArtifacts')
      .values({
        fileTaskId: task.id,
        artifactType: 'archive',
        sourcePath: 'fixture.zip',
        filePath: 'fixture.zip',
        status: 'uploaded',
      })
      .execute();
    const storage = {
      readStream: jest.fn(() => Readable.from(bytes)),
      delete: jest.fn(),
      uploadStream: jest.fn((_key, stream) => readBuffer(stream)),
    };
    const position = jest.fn(async () => {
      if (revoked) await spaceMembers.removeMemberFromSpace(
        { spaceId: target.id, userId: writer.id, groupId: undefined },
        workspaceId,
      );
      return 'a0';
    });
    const events = new EventEmitter2();
    const access = new ImportAccessService(
      new SpaceAbilityFactory(spaceMemberRepo, db),
      new WorkspaceAbilityFactory(),
      userRepo,
      workspaceRepo,
      new SpaceRepo(db, events),
    );
    // The PostgreSQL suite substitutes the editor package. Native API acceptance
    // exercises the HTML and Yjs conversion with the actual editor runtime.
    const importer = new ImportService(null, storage as any, db);
    jest.spyOn(importer, 'processHTML').mockResolvedValue({
      type: 'doc', content: [{ type: 'paragraph' }],
    });
    jest.spyOn(importer, 'createYdoc').mockResolvedValue(Buffer.from([0]));
    jest.spyOn(collaborationText, 'jsonToText').mockReturnValueOnce('Example');
    const worker = new FileImportTaskService(
      storage as any,
      importer,
      { nextPagePosition: position } as any,
      null,
      db,
      new ImportAttachmentService(storage as any, db, null),
      events,
      null,
      access,
    );
    await worker.processImportFromOutbox(task.id);
    await worker.processImportFromOutbox(task.id);
    expect(position).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith('fixture.zip');
    expect(
      await db
        .selectFrom('fileTasks')
        .select(['status', 'attemptCount', 'errorMessage'])
        .where('id', '=', task.id)
        .executeTakeFirst(),
    ).toEqual({
      status: revoked ? 'failed' : 'success',
      attemptCount: 1,
      errorMessage: revoked ? 'file_import_permission_revoked' : null,
    });
    expect(
      await db
        .selectFrom('pages')
        .select('id')
        .where('spaceId', '=', target.id)
        .where('creatorId', '=', writer.id)
        .execute(),
    ).toHaveLength(revoked ? 0 : 1);
    expect(await db.selectFrom('attachments').select('id').where('spaceId', '=', target.id).execute()).toHaveLength(revoked ? 0 : 1);
    expect(storage.uploadStream).toHaveBeenCalledTimes(1);
  });

  it('admits concurrent imports in separate spaces while membership is stable', async () => {
    const owner = await user(UserRole.OWNER);
    const first = await createSpace(owner, 'firstimport');
    const second = await createSpace(owner, 'secondimport');
    const access = new ImportAccessService(
      new SpaceAbilityFactory(spaceMemberRepo, db),
      new WorkspaceAbilityFactory(),
      userRepo,
      workspaceRepo,
      new SpaceRepo(db, new EventEmitter2()),
    );
    const task = {
      workspaceId,
      creatorId: owner.id,
      spaceId: first.id,
      options: null,
    };
    await db.transaction().execute(async (outer) => {
      await access.assertTask(task, outer);
      await db
        .transaction()
        .execute((inner) =>
          access.assertTask({ ...task, spaceId: second.id }, inner),
        );
    });
  });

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

  it('rolls back manual SSO changes until an independent space admin is appointed', async () => {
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

  const liveSso = redisUrl ? it : it.skip;
  liveSso(
    'revokes the last IdP admin grant for existing sessions and keeps independent access',
    async () => {
      const target = new URL(redisUrl!);
      if (
        target.protocol !== 'redis:' ||
        !['localhost', '127.0.0.1'].includes(target.hostname)
      ) {
        throw new Error('A dedicated local Redis instance is required');
      }

      const owner = await user(UserRole.OWNER);
      const member = await user();
      const replacement = await user();
      const revokedSpace = await createSpace(owner, 'ssoonly');
      const retainedSpace = await createSpace(owner, 'retainreader');
      const groupId = await giveGroupRole(revokedSpace.id, []);
      await spaceMembers.addGroupToSpace(
        groupId,
        retainedSpace.id,
        SpaceRole.ADMIN,
        workspaceId,
      );
      await spaceMembers.addUserToSpace(
        member.id,
        retainedSpace.id,
        SpaceRole.READER,
        workspaceId,
      );
      const provider = await db
        .insertInto('authProviders')
        .values({
          workspaceId,
          name: 'Verified test identity provider',
          type: 'oidc',
          isEnabled: true,
          groupSync: true,
          verifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      // The test injects verified IdP claims at the normal post-verification login stage.
      const identity = {
        providerUserId: 'external-member',
        email: member.email,
        emailVerified: true,
        groupsProvided: true,
        groups: [],
      };
      await db
        .insertInto('authAccounts')
        .values({
          authProviderId: provider.id,
          workspaceId,
          userId: member.id,
          providerUserId: identity.providerUserId,
        })
        .execute();
      await db
        .insertInto('authProviderGroupMappings')
        .values({
          authProviderId: provider.id,
          externalGroupId: 'admins',
          groupId,
        })
        .execute();

      const apiEvents = new EventEmitter2();
      const collabEvents = new EventEmitter2();
      const redis = new Redis(redisUrl!, { maxRetriesPerRequest: 1 });
      const redisService = { getOrThrow: () => redis } as RedisService;
      const apiRelay = new AuthorizationChangeRelay(redisService, apiEvents);
      const collabRelay = new AuthorizationChangeRelay(
        redisService,
        collabEvents,
      );
      const liveService = createSso(apiRelay, apiEvents);
      const sessionRepo = new UserSessionRepo(db);
      const pageRepo = new PageRepo(db, spaceMemberRepo, apiEvents);
      const pageAccess = new PageAccessService(
        db,
        pageRepo,
        new PageAccessRuleRepo(db),
        groupUserRepo,
        spaceMemberRepo,
        null,
      );
      const policy = new SpacePolicyService(db);
      const secret = randomBytes(32).toString('hex');
      const environment = { getAppSecret: () => secret } as EnvironmentService;
      const tokenService = new TokenService(
        new JwtService({
          secret,
          signOptions: { issuer: JWT_ISSUER, algorithm: JWT_ALGORITHM },
        }),
        environment,
      );
      const jwt = new JwtStrategy(
        userRepo,
        workspaceRepo,
        sessionRepo,
        new SessionActivityService(sessionRepo, userRepo),
        environment,
        null,
      );
      const controller = new SpaceController(
        spaces,
        spaceMembers,
        spaceMemberRepo,
        new SpaceAbilityFactory(spaceMemberRepo, db),
        null,
        pageAccess,
        policy,
        null,
        null,
      );
      const authentication = new AuthenticationExtension(
        tokenService,
        userRepo,
        pageRepo,
        pageAccess,
        sessionRepo,
        policy,
        null,
      );
      const onRevocation = jest.fn((event) =>
        authentication.handleAuthorizationChanged(event),
      );
      collabEvents.on(EventName.AUTHORIZATION_CHANGED, onRevocation);
      const server = new Server({
        port: 0,
        address: '127.0.0.1',
        quiet: true,
        stopOnSignals: false,
        extensions: [authentication],
      });
      const clients: HocuspocusProvider[] = [];
      const sockets: HocuspocusProviderWebsocket[] = [];
      try {
        await Promise.all([
          apiRelay.onModuleInit(),
          collabRelay.onModuleInit(),
        ]);
        await liveService['syncGroups'](provider, member, [
          { id: 'admins', name: 'Admins' },
        ]);
        await controller.removeSpaceMember(
          { spaceId: revokedSpace.id, userId: owner.id, groupId: undefined },
          owner,
          await workspaceRepo.findById(workspaceId),
        );
        await liveService['syncGroups'](provider, member, [
          { id: 'x'.repeat(1025), name: 'Partial snapshot' },
        ]);
        await liveService['syncGroups'](
          { ...provider, updatedAt: new Date(0) },
          member,
          [],
        );
        expect(await groupUserRepo.getUserIdsByGroupId(groupId)).toEqual([
          member.id,
        ]);
        const session = await sessionRepo.insertSession({
          workspaceId,
          userId: member.id,
          expiresAt: new Date(Date.now() + 60_000),
        });
        const accessToken = await tokenService.generateAccessToken(
          member,
          session.id,
        );
        const payload = (await tokenService.verifyJwt(
          accessToken,
          JwtType.ACCESS,
        )) as JwtPayload;
        const page = await pageRepo.insertPage({
          workspaceId,
          spaceId: revokedSpace.id,
          slugId: 'idponly',
          title: 'IdP only',
        });
        const retainedPage = await pageRepo.insertPage({
          workspaceId,
          spaceId: retainedSpace.id,
          slugId: 'directreader',
          title: 'Direct reader',
        });
        const login = () => jwt.validate({ raw: {} }, payload);
        const before = await login();
        await expect(
          pageAccess.assertCanWritePage(page, before.user),
        ).resolves.toBeDefined();
        await expect(
          pageAccess.assertCanWritePage(retainedPage, before.user),
        ).resolves.toBeDefined();

        const instance = await server.listen();
        const connect = async (pageId: string, onClose?: () => void) => {
          const token = await tokenService.generateCollabToken(
            member,
            workspaceId,
            session.id,
            pageId,
          );
          const socket = new HocuspocusProviderWebsocket({
            url: `ws://127.0.0.1:${server.address.port}`,
            WebSocketPolyfill: WebSocket,
          });
          sockets.push(socket);
          await new Promise<void>((resolve, reject) => {
            AbortSignal.timeout(3000).addEventListener(
              'abort',
              () => {
                reject(new Error('Collaboration client did not sync'));
              },
              { once: true },
            );
            const client = new HocuspocusProvider({
              websocketProvider: socket,
              name: `page.${pageId}`,
              token,
              onClose: () => onClose?.(),
              onSynced: ({ state }) => {
                if (state) resolve();
              },
              onAuthenticationFailed: ({ reason }) => reject(new Error(reason)),
            });
            clients.push(client);
            client.attach();
          });
        };
        let closed = false;
        await connect(page.id, () => {
          closed = true;
        });
        await connect(retainedPage.id);
        const readOnly = () =>
          instance.documents.get(`page.${retainedPage.id}`)?.getConnections()[0]
            ?.readOnly;
        expect(readOnly()).toBe(false);

        await expect(
          liveService['finishLogin'](
            provider,
            before.workspace,
            identity,
            undefined,
            { spaceId: revokedSpace.id },
          ),
        ).rejects.toThrow('The target space is not accessible');
        expect(await groupUserRepo.getUserIdsByGroupId(groupId)).toEqual([]);
        const after = await login();
        if (!('session' in after))
          throw new Error('Expected an account session');
        expect(after.session.id).toBe(session.id);
        await expect(
          pageAccess.assertCanReadPage(page, after.user),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
          pageAccess.assertCanReadPage(retainedPage, after.user),
        ).resolves.toBeDefined();
        await expect(
          pageAccess.assertCanWritePage(retainedPage, after.user),
        ).rejects.toMatchObject({ status: 403 });
        const deadline = Date.now() + 3000;
        while ((!closed || readOnly() !== true) && Date.now() < deadline)
          await delay(20);
        expect(closed).toBe(true);
        expect(readOnly()).toBe(true);
        expect(onRevocation).toHaveBeenCalledWith({
          workspaceId,
          userId: member.id,
        });
        expect(
          (await spaceMemberRepo.getUserSpaceRoles(
            owner.id,
            revokedSpace.id,
          )) ?? [],
        ).toEqual([]);
        await expect(
          controller.addSpaceMember(
            {
              spaceId: revokedSpace.id,
              role: SpaceRole.ADMIN,
              userIds: [replacement.id],
              groupIds: [],
            },
            after.user,
            after.workspace,
          ),
        ).rejects.toMatchObject({ status: 404 });
        await controller.addSpaceMember(
          {
            spaceId: revokedSpace.id,
            role: SpaceRole.ADMIN,
            userIds: [replacement.id],
            groupIds: [],
          },
          owner,
          after.workspace,
        );
        expect(
          await spaceMemberRepo.getUserSpaceRoles(
            replacement.id,
            revokedSpace.id,
          ),
        ).toEqual([{ userId: replacement.id, role: SpaceRole.ADMIN }]);
      } finally {
        for (const client of clients) client.destroy();
        for (const socket of sockets) socket.destroy();
        await server.destroy();
        await Promise.all([
          apiRelay.onModuleDestroy(),
          collabRelay.onModuleDestroy(),
        ]);
        redis.disconnect();
      }
    },
    15_000,
  );
});
