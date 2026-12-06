import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { SpaceService } from './space.service';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { SpaceMemberService } from './space-member.service';
import { ShareRepo } from '@docmost/db/repos/share/share.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { SpacePolicyService } from '../../space-policy/space-policy.service';
import { SsoEndpointPolicyService } from '../../../integrations/environment/sso-endpoint-policy.service';

describe('SpaceService', () => {
  let service: SpaceService;
  let spaceRepo: {
    slugExists: jest.Mock;
    updateDictionarySettings: jest.Mock;
    updateTagSettings: jest.Mock;
    updateHeadingNumberingSettings: jest.Mock;
    updateSpace: jest.Mock;
    archiveSpace: jest.Mock;
    unarchiveSpace: jest.Mock;
    findById: jest.Mock;
  };
  let workspaceRepo: { findById: jest.Mock };
  let shareRepo: { deleteBySpaceId: jest.Mock };
  beforeEach(async () => {
    spaceRepo = {
      slugExists: jest.fn(),
      updateDictionarySettings: jest.fn(),
      updateTagSettings: jest.fn(),
      updateHeadingNumberingSettings: jest.fn(),
      updateSpace: jest.fn(),
      archiveSpace: jest.fn(),
      unarchiveSpace: jest.fn(),
      findById: jest
        .fn()
        .mockResolvedValue({
          id: 'space-1',
          slug: 'space',
          settings: { documentFields: { status: true } },
        }),
    };
    workspaceRepo = {
      findById: jest
        .fn()
        .mockResolvedValue({
          id: 'workspace-1',
          settings: {},
          enforceMfa: false,
          enforceSso: false,
        }),
    };
    shareRepo = { deleteBySpaceId: jest.fn() };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (trx: unknown) => unknown) => callback({}),
      })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SpaceService,
        { provide: SpaceRepo, useValue: spaceRepo },
        { provide: SpaceMemberService, useValue: {} },
        { provide: ShareRepo, useValue: shareRepo },
        { provide: WorkspaceRepo, useValue: workspaceRepo },
        SpacePolicyService,
        { provide: SsoEndpointPolicyService, useValue: {} },
        { provide: 'KyselyModuleConnectionToken', useValue: db },
      ],
    }).compile();

    service = module.get<SpaceService>(SpaceService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('updates dictionary setting without replacing other space settings', async () => {
    spaceRepo.updateSpace.mockResolvedValue({
      id: 'space-1',
      settings: {
        documentFields: { status: true },
        dictionary: { enabled: true },
      },
    });

    await service.updateSpace(
      { spaceId: 'space-1', dictionaryEnabled: true },
      'workspace-1',
    );

    expect(spaceRepo.updateSpace).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: {
          documentFields: { status: true },
          dictionary: { enabled: true },
        },
      }),
      'space-1',
      'workspace-1',
      expect.anything(),
    );
    expect(spaceRepo.updateDictionarySettings).not.toHaveBeenCalled();
  });

  it.each([
    [
      { headingNumberingEnabled: true },
      { headingNumbering: { enabled: true } },
    ],
    [
      { tagSettings: { disabled: ['future'] } },
      { tags: { disabled: ['future'] } },
    ],
  ])('merges section settings in one write', async (patch, expected) => {
    spaceRepo.updateSpace.mockResolvedValue({ id: 'space-1' });
    await service.updateSpace(
      { spaceId: 'space-1', ...patch } as any,
      'workspace-1',
    );
    expect(spaceRepo.updateSpace).toHaveBeenCalledTimes(1);
    expect(spaceRepo.updateSpace).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: { documentFields: { status: true }, ...expected },
      }),
      'space-1',
      'workspace-1',
      expect.anything(),
    );
  });

  it('archives a space', async () => {
    const archivedAt = new Date();
    spaceRepo.archiveSpace.mockResolvedValue({
      id: 'space-1',
      archivedAt,
    });

    const space = await service.archiveSpace('space-1', 'workspace-1');

    expect(space.archivedAt).toBe(archivedAt);
    expect(spaceRepo.archiveSpace).toHaveBeenCalledWith(
      'space-1',
      'workspace-1',
    );
  });

  it('unarchives a space', async () => {
    spaceRepo.unarchiveSpace.mockResolvedValue({
      id: 'space-1',
      archivedAt: null,
    });

    const space = await service.unarchiveSpace('space-1', 'workspace-1');

    expect(space.archivedAt).toBeNull();
    expect(spaceRepo.unarchiveSpace).toHaveBeenCalledWith(
      'space-1',
      'workspace-1',
    );
  });

  it('throws when archived space does not exist', async () => {
    spaceRepo.archiveSpace.mockResolvedValue(undefined);

    await expect(
      service.archiveSpace('space-1', 'workspace-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a space administrator transition that weakens MFA', async () => {
    workspaceRepo.findById.mockResolvedValue({
      enforceMfa: true,
      enforceSso: false,
      settings: {},
    });
    spaceRepo.findById.mockResolvedValue({
      id: 'space-1',
      settings: {},
    });

    await expect(
      service.updateSpace(
        { spaceId: 'space-1', enforceMfa: false },
        'workspace-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects an explicit disabled override from a space administrator even when the workspace default is disabled', async () => {
    await expect(
      service.updateSpace(
        { spaceId: 'space-1', enforceMfa: false },
        'workspace-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(workspaceRepo.findById).not.toHaveBeenCalled();
  });

  it('rejects resetting an override from a space administrator', async () => {
    await expect(
      service.updateSpace(
        { spaceId: 'space-1', enforceSso: null },
        'workspace-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(workspaceRepo.findById).not.toHaveBeenCalled();
  });

  it('allows a workspace administrator to set a weaker override', async () => {
    workspaceRepo.findById.mockResolvedValue({
      enforceMfa: true,
      enforceSso: false,
      settings: {},
    });
    spaceRepo.findById.mockResolvedValue({
      id: 'space-1',
      settings: {},
    });
    spaceRepo.updateSpace.mockResolvedValue({ id: 'space-1' });

    await service.updateSpace(
      { spaceId: 'space-1', enforceMfa: false },
      'workspace-1',
      { canLoosenPolicy: true },
    );

    expect(spaceRepo.updateSpace).toHaveBeenCalledWith(
      { settings: { security: { enforceMfa: false } } },
      'space-1',
      'workspace-1',
      expect.anything(),
    );
  });

  it('deletes shares only on an allowed to disabled transition', async () => {
    workspaceRepo.findById.mockResolvedValue({
      enforceMfa: false,
      enforceSso: false,
      settings: { sharing: { disabled: true } },
    });
    spaceRepo.findById.mockResolvedValue({
      id: 'space-1',
      settings: { sharing: { disabled: false } },
    });
    spaceRepo.updateSpace.mockResolvedValue({ id: 'space-1' });

    await service.updateSpace(
      { spaceId: 'space-1', disablePublicSharing: null },
      'workspace-1',
      { canLoosenPolicy: true },
    );

    expect(shareRepo.deleteBySpaceId).toHaveBeenCalledWith(
      'space-1',
      'workspace-1',
      expect.anything(),
    );
  });

  it('does not delete links for an explicit allowed override', async () => {
    workspaceRepo.findById.mockResolvedValue({
      enforceMfa: false,
      enforceSso: false,
      settings: { sharing: { disabled: true } },
    });
    spaceRepo.findById.mockResolvedValue({
      id: 'space-1',
      settings: { sharing: { disabled: false } },
    });
    spaceRepo.updateSpace.mockResolvedValue({ id: 'space-1' });

    await service.updateSpace(
      { spaceId: 'space-1', disablePublicSharing: false },
      'workspace-1',
      { canLoosenPolicy: true },
    );

    expect(shareRepo.deleteBySpaceId).not.toHaveBeenCalled();
  });
});
