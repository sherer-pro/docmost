import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PageAccessService } from '../../core/page-access/page-access.service';
import { UserRepo } from '../../database/repos/user/user.repo';
import { DiagramVersionsRepo } from '../../database/repos/attachment/diagram-versions.repo';
import type { KyselyTransaction } from '../../database/types/kysely.types';
import type { Page } from '../../database/types/entity.types';
import {
  diagramConflict,
  findDiagramNode,
  getDiagramAttachmentIds,
} from '../../common/helpers/prosemirror/diagram-node';
import {
  diagramFileExtensions,
  type DiagramVersionIntent,
} from '../diagram-version-intent';

@Injectable()
export class DiagramVersionPersistenceService {
  constructor(
    private readonly versions: DiagramVersionsRepo,
    private readonly users: UserRepo,
    private readonly access: PageAccessService,
  ) {}

  async protectAddedReferences(
    trx: KyselyTransaction,
    page: Page,
    content: unknown,
  ) {
    const previous = getDiagramAttachmentIds(page.content);
    const added = [...getDiagramAttachmentIds(content)].filter(
      (id) => !previous.has(id),
    );
    if (added.length === 0) return;
    // Retention rechecks references after obtaining its exclusive file lock.
    const files = await trx
      .selectFrom('attachments')
      .select('id')
      .where('id', 'in', added)
      .where('workspaceId', '=', page.workspaceId)
      .orderBy('id')
      .forKeyShare()
      .execute();
    const existing = new Set(files.map(({ id }) => id));
    const missing = added.filter((id) => !existing.has(id));
    if (missing.length === 0) return;
    const removed = await trx
      .selectFrom('attachmentCleanupItems as item')
      .innerJoin(
        'attachmentCleanupBatches as batch',
        'batch.id',
        'item.batchId',
      )
      .select('item.attachmentId')
      .where('batch.workspaceId', '=', page.workspaceId)
      .where('item.attachmentId', 'in', missing)
      .executeTakeFirst();
    if (removed)
      throw new ConflictException({
        code: 'diagram_attachment_expired',
        message: 'A diagram attachment has expired.',
      });
  }

  async recordBrowserVersion(
    trx: KyselyTransaction,
    page: Page,
    content: unknown,
    intent: DiagramVersionIntent,
  ) {
    const user = await this.users.findById(intent.user.id, page.workspaceId, {
      trx,
    });
    if (
      page.deletedAt ||
      !user ||
      user.deletedAt ||
      user.deactivatedAt ||
      !(await this.access.getEffectiveAccess(page, user, { trx })).capabilities
        .canWrite
    ) {
      throw new ForbiddenException();
    }
    const current = findDiagramNode(content, 'id', intent.nodeId);
    if (
      current?.type !== intent.type ||
      current.attrs?.attachmentId !== intent.attachmentId
    )
      throw diagramConflict();

    const extensions = diagramFileExtensions(intent.type);
    const file = await this.versions.findPageFile(
      trx,
      page,
      intent.attachmentId,
      extensions,
    );
    if (
      file?.diagramState !== 'staged' ||
      file.creatorId !== user.id ||
      file.fileName !== intent.fileName ||
      Number(file.fileSize) !== intent.fileSize
    ) {
      throw diagramConflict();
    }
    const baselineId = intent.baselineAttachmentId || intent.baseAttachmentId;
    if (baselineId) {
      const baseline = await this.versions.findPageFile(
        trx,
        page,
        baselineId,
        extensions,
      );
      if (
        intent.baselineAttachmentId &&
        (baseline?.diagramState !== 'staged' || baseline.creatorId !== user.id)
      ) {
        throw diagramConflict();
      }
      if (baseline) {
        await this.versions.record(trx, page.id, intent.nodeId, {
          ...baseline,
          creatorId: intent.baselineAuthorId ?? baseline.creatorId,
        });
      }
    }
    await this.versions.record(trx, page.id, intent.nodeId, file);
  }

  async recordMcpVersion(
    trx: KyselyTransaction,
    page: Page,
    content: unknown,
    attachmentId: string,
    previousId?: string,
  ) {
    const node = findDiagramNode(content, 'attachmentId', attachmentId);
    const nodeId = node?.attrs?.id;
    if (node?.type !== 'drawio' || typeof nodeId !== 'string' || !nodeId)
      throw diagramConflict();
    if (previousId) {
      const baseline = await this.versions.findPageFile(trx, page, previousId, [
        '.svg',
      ]);
      if (!baseline) throw diagramConflict();
      await this.versions.record(trx, page.id, nodeId, baseline);
    }
    const file = await this.versions.findPageFile(trx, page, attachmentId, [
      '.svg',
    ]);
    if (!file) throw diagramConflict();
    await this.versions.record(trx, page.id, nodeId, file);
  }
}
