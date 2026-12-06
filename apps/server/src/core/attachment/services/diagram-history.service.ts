import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { MultipartFile } from '@fastify/multipart';
import { InjectKysely } from 'nestjs-kysely';
import { validate as isUuid, v7 as uuid7 } from 'uuid';
import { PageRepo } from '../../../database/repos/page/page.repo';
import { SpaceRepo } from '../../../database/repos/space/space.repo';
import {
  defaultDecodeCursor,
  executeWithCursorPagination,
} from '../../../database/pagination/cursor-pagination';
import type { KyselyDB } from '../../../database/types/kysely.types';
import type { Page, User } from '../../../database/types/entity.types';
import { PageAccessService } from '../../page-access/page-access.service';
import { StorageService } from '../../../integrations/storage/storage.service';
import { AttachmentService } from './attachment.service';
import { AttachmentType } from '../attachment.constants';
import { getAttachmentFolderPath } from '../attachment.utils';
import {
  COLLABORATION_DOCUMENT_PORT,
  type CollaborationDocumentPort,
} from '../../../collaboration/collaboration-document.port';
import {
  diagramFileExtensions,
  diagramFileUrl,
  type DiagramType,
} from '../../../collaboration/diagram-version-intent';
import {
  diagramConflict,
  findDiagramNode,
} from '../../../common/helpers/prosemirror/diagram-node';

export type DiagramTarget = {
  nodeId: string;
  type: DiagramType;
  baseAttachmentId: string | null;
};

@Injectable()
export class DiagramHistoryService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pages: PageRepo,
    private readonly spaces: SpaceRepo,
    private readonly access: PageAccessService,
    private readonly attachments: AttachmentService,
    private readonly storage: StorageService,
    @Inject(COLLABORATION_DOCUMENT_PORT)
    private readonly collaboration: CollaborationDocumentPort,
  ) {}

  async page(pageId: string, user: User, write = false) {
    const page = await this.pages.findById(pageId, { includeContent: !write });
    if (!page || page.deletedAt || page.workspaceId !== user.workspaceId)
      throw new NotFoundException();
    const access = await this.access.assertCanReadPage(page, user);
    if (write && !access.capabilities.canWrite) throw new ForbiddenException();
    return { page, canWrite: access.capabilities.canWrite };
  }

  async list(pageId: string, nodeId: string, user: User, cursor?: string) {
    const { page, canWrite } = await this.page(pageId, user);
    const diagram = findDiagramNode(page.content, 'id', nodeId);
    if (!diagram) throw new NotFoundException('Diagram not found');
    const currentId =
      typeof diagram.attrs?.attachmentId === 'string' &&
      isUuid(diagram.attrs.attachmentId)
        ? diagram.attrs.attachmentId
        : null;

    const history = this.db
      .selectFrom('diagramVersions as version')
      .innerJoin('attachments as file', 'file.id', 'version.attachmentId')
      .leftJoin('users as author', 'author.id', 'version.authorId')
      .select([
        'version.attachmentId',
        'file.fileName',
        'author.name as author',
        'version.createdAt',
      ])
      .where('version.pageId', '=', page.id)
      .where('version.nodeId', '=', nodeId)
      .where('file.pageId', '=', page.id)
      .where('file.workspaceId', '=', user.workspaceId)
      .where('file.deletedAt', 'is', null);
    const { items: versions, meta } = await executeWithCursorPagination(
      history,
      {
        perPage: 50,
        cursor,
        fields: [
          { expression: 'version.createdAt', direction: 'desc' },
          { expression: 'version.attachmentId', direction: 'desc' },
        ],
        decodeCursor: (encoded, fields) => {
          try {
            return defaultDecodeCursor(encoded, fields);
          } catch {
            throw new BadRequestException('Invalid diagram version cursor');
          }
        },
        parseCursor: ({ createdAt, attachmentId }) => {
          const date = new Date(createdAt);
          if (!isUuid(attachmentId) || !Number.isFinite(date.getTime())) {
            throw new BadRequestException('Invalid diagram version cursor');
          }
          return { createdAt: date, attachmentId };
        },
      },
    );

    const current =
      !cursor && currentId
        ? await this.db
            .selectFrom('attachments as file')
            .leftJoin('users as author', 'author.id', 'file.creatorId')
            .select([
              'file.id as attachmentId',
              'file.fileName',
              'author.name as author',
              'file.updatedAt as createdAt',
            ])
            .where('file.id', '=', currentId)
            .where('file.pageId', '=', page.id)
            .where('file.workspaceId', '=', user.workspaceId)
            .where(
              'file.fileExt',
              'in',
              diagramFileExtensions(
                diagram.type === 'drawio' ? 'drawio' : 'excalidraw',
              ),
            )
            .where('file.deletedAt', 'is', null)
            .where('file.diagramState', 'is distinct from', 'staged')
            .executeTakeFirst()
        : undefined;
    if (
      current &&
      !versions.some((version) => version.attachmentId === current.attachmentId)
    )
      versions.unshift(current);
    return {
      currentId,
      canWrite,
      nextCursor: meta.nextCursor,
      versions: versions.map(
        ({ attachmentId, fileName, author, createdAt }) => ({
          id: attachmentId,
          fileName,
          author,
          createdAt,
          src: diagramFileUrl(attachmentId, fileName),
        }),
      ),
    };
  }

  async save(
    page: Page,
    target: DiagramTarget,
    file: MultipartFile,
    user: User,
  ) {
    const attachment = await this.attachments.uploadFile({
      filePromise: Promise.resolve(file),
      pageId: page.id,
      spaceId: page.spaceId,
      workspaceId: page.workspaceId,
      userId: user.id,
      diagramType: target.type,
    });
    const baseline = target.baseAttachmentId
      ? await this.copyIntoStage(
          page,
          target,
          target.baseAttachmentId,
          user,
          'foreign-baseline',
        )
      : undefined;
    return this.commit(page, target, attachment, user, baseline);
  }

  async restore(
    pageId: string,
    target: DiagramTarget,
    sourceId: string,
    user: User,
  ) {
    const { page } = await this.page(pageId, user, true);
    const file = await this.copyIntoStage(
      page,
      target,
      sourceId,
      user,
      'restore',
    );
    if (!file) throw new NotFoundException('Diagram version not found');
    return this.commit(page, target, file, user);
  }

  private async commit(
    page: Page,
    target: DiagramTarget,
    file: { id: string; fileName: string; fileSize: string | number | bigint },
    user: User,
    baseline?: { id: string; sourceAuthorId: string },
  ) {
    try {
      await this.collaboration.applyDiagramVersion(`page.${page.id}`, {
        ...target,
        attachmentId: file.id,
        fileName: file.fileName,
        fileSize: Number(file.fileSize),
        user,
        ...(baseline && {
          baselineAttachmentId: baseline.id,
          baselineAuthorId: baseline.sourceAuthorId,
        }),
      });
    } catch (error) {
      // The reply can be lost after the page and version have already committed.
      const recorded = await this.db
        .selectFrom('diagramVersions')
        .select('attachmentId')
        .where('pageId', '=', page.id)
        .where('nodeId', '=', target.nodeId)
        .where('attachmentId', '=', file.id)
        .executeTakeFirst();
      if (!recorded) throw error;
    }
    await this.attachments.enqueueFileSearch(file.id);
    return { attachmentId: file.id };
  }

  private async copyIntoStage(
    page: Page,
    target: DiagramTarget,
    sourceId: string,
    user: User,
    mode: 'restore' | 'foreign-baseline',
  ) {
    const staged = await this.db.transaction().execute(async (trx) => {
      let query = trx
        .selectFrom('attachments as file')
        .selectAll('file')
        .where('file.id', '=', sourceId)
        .where('file.workspaceId', '=', page.workspaceId)
        .where('file.fileExt', 'in', diagramFileExtensions(target.type))
        .where('file.deletedAt', 'is', null)
        .where('file.diagramState', 'is distinct from', 'staged');
      if (mode === 'restore') {
        query = query
          .where('file.pageId', '=', page.id)
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom('diagramVersions as version')
                .select('version.attachmentId')
                .where('version.pageId', '=', page.id)
                .where('version.nodeId', '=', target.nodeId)
                .whereRef('version.attachmentId', '=', 'file.id'),
            ),
          );
      } else {
        query = query.where('file.pageId', '!=', page.id);
      }
      const source = await query.executeTakeFirst();
      if (!source) return;
      if (mode === 'foreign-baseline') {
        const owner = await this.pages.findById(source.pageId, { trx });
        if (
          !owner ||
          owner.deletedAt ||
          owner.workspaceId !== page.workspaceId ||
          !(await this.access.getEffectiveAccess(owner, user, { trx }))
            .capabilities.canRead
        ) {
          throw diagramConflict();
        }
      }
      const id = uuid7();
      const fileName = `diagram.${target.type}${source.fileExt}`;
      const filePath = `${getAttachmentFolderPath(AttachmentType.File, page.workspaceId)}/${id}/${fileName}`;
      const space = await this.spaces.findById(page.spaceId, page.workspaceId, {
        trx,
        withLock: true,
      });
      if (!space) throw new NotFoundException('Space not found');
      const file = await trx
        .insertInto('attachments')
        .values({
          id,
          pageId: page.id,
          spaceId: page.spaceId,
          workspaceId: page.workspaceId,
          type: AttachmentType.File,
          filePath,
          fileName,
          fileExt: source.fileExt,
          mimeType: source.mimeType,
          fileSize: source.fileSize,
          creatorId: user.id,
          diagramState: 'staged',
          ...(mode === 'foreign-baseline' && { updatedAt: source.updatedAt }),
        })
        .returning(['id', 'fileName', 'fileSize'])
        .executeTakeFirstOrThrow();
      return {
        file,
        filePath,
        sourceId: source.id,
        sourcePath: source.filePath,
        sourceAuthorId: source.creatorId,
      };
    });
    if (!staged) return;
    const { file, filePath, sourcePath, sourceAuthorId } = staged;
    await this.db.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom('attachments')
        .select('id')
        .where('id', 'in', [file.id, staged.sourceId])
        .where('workspaceId', '=', page.workspaceId)
        .where('deletedAt', 'is', null)
        .where(({ or, and, eb }) =>
          or([
            and([eb('id', '=', file.id), eb('diagramState', '=', 'staged')]),
            and([
              eb('id', '=', staged.sourceId),
              eb('filePath', '=', sourcePath),
            ]),
          ]),
        )
        .orderBy('id')
        .forShare()
        .execute();
      if (locked.length !== 2) throw diagramConflict();
      await this.storage.copy(sourcePath, filePath);
    });
    return { ...file, sourceAuthorId };
  }
}
