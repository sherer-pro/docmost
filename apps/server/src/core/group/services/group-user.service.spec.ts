import { GroupUserService } from './group-user.service';
import { EventName } from '../../../common/events/event.contants';

jest.mock('@docmost/db/membership-invariant', () => ({
  executeMembershipTx: (db, _workspaceId, mutate) =>
    db.transaction().execute(mutate),
  getAffectedAdminSpaceIds: jest.fn().mockResolvedValue([]),
  assertSpaceAdminsRemain: jest.fn(),
}));

describe('GroupUserService', () => {
  it('removes inaccessible watchers in the membership transaction', async () => {
    const trx = { kind: 'transaction' };
    const db = {
      transaction: () => ({
        execute: (callback: (value: unknown) => unknown) => callback(trx),
      }),
    };
    const groupUserRepo = {
      getGroupUserById: jest.fn().mockResolvedValue({ id: 'membership-id' }),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const spaceMemberRepo = {
      getSpaceIdsByGroupId: jest
        .fn()
        .mockResolvedValue(['space-id', 'second-space-id']),
    };
    const userRepo = {
      findById: jest.fn().mockResolvedValue({ id: 'user-id' }),
    };
    const groupRepo = {
      findByIdOrThrow: jest.fn().mockResolvedValue({
        id: 'group-id',
        isDefault: false,
      }),
    };
    const watcherRepo = {
      deleteByUsersWithoutSpacesAccess: jest
        .fn()
        .mockResolvedValue(undefined),
    };
    const eventEmitter = {
      emit: jest.fn(),
      emitAsync: jest.fn().mockResolvedValue([]),
    };

    const service = new GroupUserService(
      groupUserRepo as any,
      spaceMemberRepo as any,
      userRepo as any,
      groupRepo as any,
      watcherRepo as any,
      db as any,
      eventEmitter as any,
    );

    await service.removeUserFromGroup('user-id', 'group-id', 'workspace-id');

    expect(groupRepo.findByIdOrThrow).toHaveBeenCalledWith(
      'group-id',
      'workspace-id',
      { trx },
    );
    expect(groupUserRepo.delete).toHaveBeenCalledWith('user-id', 'group-id', {
      trx,
    });
    expect(watcherRepo.deleteByUsersWithoutSpacesAccess).toHaveBeenCalledWith(
      ['user-id'],
      ['space-id', 'second-space-id'],
      { trx },
    );
    expect(eventEmitter.emitAsync).toHaveBeenCalledWith(
      EventName.AUTHORIZATION_CHANGED,
      { workspaceId: 'workspace-id', userId: 'user-id' },
    );
  });
});
