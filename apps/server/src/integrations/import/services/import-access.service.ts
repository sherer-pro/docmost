import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { DocmostImportOptions } from '@docmost/api-contract';
import { lockMembershipForRead } from '@docmost/db/membership-invariant';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { FileTask, User, Workspace } from '@docmost/db/types/entity.types';
import { KyselyTransaction } from '@docmost/db/types/kysely.types';
import SpaceAbilityFactory from '../../../core/casl/abilities/space-ability.factory';
import WorkspaceAbilityFactory from '../../../core/casl/abilities/workspace-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../../core/casl/interfaces/space-ability.type';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../../core/casl/interfaces/workspace-ability.type';

export class ImportAccessDenied extends ForbiddenException {}

export function resolveImportOptions(value: unknown): DocmostImportOptions {
  const options = (value ?? {}) as Partial<DocmostImportOptions>;
  return {
    applyDocumentFields: options.applyDocumentFields === true,
    applyHeadingNumbering: options.applyHeadingNumbering === true,
    applyTags: options.applyTags === true,
    applyDictionary: options.applyDictionary === true,
    cleanupLegacyHeadingNumbers: options.cleanupLegacyHeadingNumbers !== false,
  };
}

@Injectable()
export class ImportAccessService {
  constructor(
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly users: UserRepo,
    private readonly workspaces: WorkspaceRepo,
    private readonly spaces: SpaceRepo,
  ) {}

  async permissions(
    user: User,
    workspace: Workspace,
    spaceId: string,
    trx?: KyselyTransaction,
  ) {
    const space = await this.spaceAbility.createForUser(user, spaceId, trx);
    if (space.cannot(SpaceCaslAction.Edit, SpaceCaslSubject.Page)) {
      throw new ImportAccessDenied();
    }
    const settings = space.can(
      SpaceCaslAction.Manage,
      SpaceCaslSubject.Settings,
    );
    return {
      documentFields: settings,
      headingNumbering: settings,
      tags: settings,
      dictionary: this.workspaceAbility
        .createForUser(user, workspace)
        .can(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings),
    };
  }

  async assertOptions(
    user: User,
    workspace: Workspace,
    spaceId: string,
    options: Partial<DocmostImportOptions>,
    trx?: KyselyTransaction,
  ) {
    const permissions = await this.permissions(user, workspace, spaceId, trx);
    if (
      (options.applyDocumentFields ||
        options.applyHeadingNumbering ||
        options.applyTags) &&
      !permissions.documentFields
    ) {
      throw new ImportAccessDenied(
        'You cannot apply imported settings to the target space',
      );
    }
    if (options.applyDictionary && !permissions.dictionary) {
      throw new ImportAccessDenied(
        'Only workspace administrators can import dictionary terms',
      );
    }
  }

  async assertTask(
    task: Pick<FileTask, 'creatorId' | 'spaceId' | 'workspaceId' | 'options'>,
    trx?: KyselyTransaction,
  ) {
    const { workspaceId, spaceId, creatorId } = task;
    if (!spaceId || !creatorId) throw new ImportAccessDenied();
    if (trx) {
      await lockMembershipForRead(trx, workspaceId);
      if (
        !(await this.spaces.findById(spaceId, workspaceId, {
          trx,
          withLock: true,
        }))
      ) {
        throw new ImportAccessDenied();
      }
    }
    const user = await this.users.findById(creatorId, workspaceId, { trx });
    if (!user || user.deletedAt || user.deactivatedAt)
      throw new ImportAccessDenied();
    const workspace = await this.workspaces.findById(workspaceId, { trx });
    if (!workspace) throw new ImportAccessDenied();
    try {
      await this.assertOptions(
        user,
        workspace,
        spaceId,
        resolveImportOptions(task.options),
        trx,
      );
    } catch (error) {
      if (error instanceof NotFoundException) throw new ImportAccessDenied();
      throw error;
    }
  }
}
