import {
  afterUnloadDocumentPayload,
  beforeUnloadDocumentPayload,
  Extension,
  onChangePayload,
  onLoadDocumentPayload,
  onStoreDocumentPayload,
} from '@hocuspocus/server';
import * as Y from 'yjs';
import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { TiptapTransformer } from '@hocuspocus/transformer';
import { getPageId, jsonToText, tiptapExtensions } from '../collaboration.util';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { InjectQueue } from '@nestjs/bullmq';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import { Queue } from 'bullmq';
import {
  extractMentions,
  extractPageMentions,
  extractUserMentions,
  getProsemirrorContent,
} from '../../common/helpers/prosemirror/utils';
import { isDeepStrictEqual } from 'node:util';
import {
  IPageBacklinkJob,
  IPageMentionNotificationJob,
} from '../../integrations/queue/constants/queue.interface';
import { Page } from '@docmost/db/types/entity.types';
import { CollabHistoryService } from '../services/collab-history.service';
import {
  HISTORY_FAST_INTERVAL,
  HISTORY_FAST_THRESHOLD,
  HISTORY_INTERVAL,
  HISTORY_MAX_INTERVAL,
} from '../constants';
import { TransclusionService } from '../../core/page/transclusion/transclusion.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EventName } from '../../common/events/event.contants';
import { hashProseMirrorJson } from '../../common/helpers/prosemirror/ai-page-operation';
import { mcpContentIntents } from '../mcp-content-intent';
import { validateTemplateInstanceMutation } from '@docmost/editor-ext/server';
import { CollabPageUpdatePublisherService } from '../services/collab-page-update-publisher.service';
import { PageTemplatePolicyService } from '../../core/page/transclusion/page-template-policy.service';
import { EmptyPageTemplatePersistenceService } from '../services/empty-page-template-persistence.service';
import { diagramVersionIntents } from '../diagram-version-intent';
import { diagramConflict } from '../../common/helpers/prosemirror/diagram-node';
import { DiagramVersionPersistenceService } from '../services/diagram-version-persistence.service';

@Injectable()
export class PersistenceExtension implements Extension {
  private readonly logger = new Logger(PersistenceExtension.name);
  private contributors: Map<string, Set<string>> = new Map();
  private readonly dirtyDocuments = new Map<
    string,
    {
      data: onStoreDocumentPayload;
      retryIndex: number;
    }
  >();
  private readonly dirtyRetryTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  private static readonly STORE_ATTEMPTS = 3;
  private static readonly STORE_RETRY_DELAYS_MS = [50, 150] as const;
  private static readonly DIRTY_RETRY_DELAYS_MS = [
    1_000, 2_000, 5_000, 10_000, 30_000,
  ] as const;

  constructor(
    private readonly pageRepo: PageRepo,
    @InjectKysely() private readonly db: KyselyDB,
    @InjectQueue(QueueName.GENERAL_QUEUE) private generalQueue: Queue,
    @InjectQueue(QueueName.NOTIFICATION_QUEUE) private notificationQueue: Queue,
    private readonly collabHistory: CollabHistoryService,
    private readonly transclusionService: TransclusionService,
    private readonly eventEmitter: EventEmitter2,
    private readonly collabPageUpdates: CollabPageUpdatePublisherService,
    private readonly pageTemplatePolicy: PageTemplatePolicyService,
    private readonly emptyPageTemplates: EmptyPageTemplatePersistenceService,
    private readonly diagramVersions?: DiagramVersionPersistenceService,
  ) {}

  async onLoadDocument(data: onLoadDocumentPayload) {
    const { documentName, document } = data;
    const pageId = getPageId(documentName);

    if (!document.isEmpty('default')) {
      return;
    }

    const page = await this.pageRepo.findById(pageId, {
      includeContent: true,
      includeYdoc: true,
    });

    if (!page) {
      this.logger.warn('page not found');
      return;
    }

    if (page.ydoc) {
      this.logger.debug(`ydoc loaded from db: ${pageId}`);

      const doc = new Y.Doc();
      const dbState = new Uint8Array(page.ydoc);

      Y.applyUpdate(doc, dbState);
      return doc;
    }

    // A second conversion would assign unrelated Yjs IDs to the same blocks.
    // Persist the initial state once so offline caches and concurrent opens
    // merge with the same document, without recording a content edit.
    if (page.content) {
      return executeTx(this.db, async (trx) => {
        const locked = await this.pageRepo.findById(pageId, {
          withLock: true,
          withSpaceReadLock: true,
          includeContent: true,
          includeYdoc: true,
          trx,
        });
        if (!locked) return;
        if (locked.ydoc) {
          const doc = new Y.Doc();
          Y.applyUpdate(doc, new Uint8Array(locked.ydoc));
          return doc;
        }
        if (!locked.content) return new Y.Doc();
        const doc = TiptapTransformer.toYdoc(
          locked.content,
          'default',
          tiptapExtensions,
        );
        await trx
          .updateTable('pages')
          .set({ ydoc: Buffer.from(Y.encodeStateAsUpdate(doc)) })
          .where('id', '=', locked.id)
          .where('ydoc', 'is', null)
          .execute();
        return doc;
      });
    }

    this.logger.debug(`creating fresh ydoc: ${pageId}`);
    return new Y.Doc();
  }

  async onStoreDocument(data: onStoreDocumentPayload) {
    await this.storeDocument(data, false);
  }

  async beforeUnloadDocument(data: beforeUnloadDocumentPayload) {
    if (this.dirtyDocuments.has(data.documentName)) {
      throw new Error('collaboration_document_has_unpersisted_changes');
    }
  }

  discardUnpersistedDocument(documentName: string): void {
    if (!this.dirtyDocuments.has(documentName)) return;
    this.clearDocumentDirty(documentName);
    this.contributors.delete(documentName);
    this.logger.warn(
      `Discarded unpersisted collaboration state after lease loss; pageId=${getPageId(documentName)}`,
    );
  }

  private async storeDocument(
    data: onStoreDocumentPayload,
    backgroundRetry: boolean,
  ): Promise<void> {
    const { documentName, document, context } = data;

    const pageId = getPageId(documentName);

    const tiptapJson = TiptapTransformer.fromYdoc(document, 'default');
    const ydocState = Buffer.from(Y.encodeStateAsUpdate(document));
    const mcpIntent = mcpContentIntents.get(document);
    const diagramIntent = diagramVersionIntents.get(document);

    let textContent = null;

    try {
      textContent = jsonToText(tiptapJson);
    } catch (err) {
      this.logger.warn('jsonToText' + err?.['message']);
    }

    let page: Page = null;
    const editingUserIds = this.peekContributors(documentName);
    let persistenceError: unknown = null;
    for (
      let attempt = 1;
      attempt <= PersistenceExtension.STORE_ATTEMPTS;
      attempt += 1
    ) {
      page = null;
      try {
        await executeTx(this.db, async (trx) => {
          const lockedPage = await this.pageRepo.findById(pageId, {
            withLock: true,
            withSpaceReadLock: true,
            includeContent: true,
            trx,
          });

          if (!lockedPage) {
            if (diagramIntent) throw diagramConflict();
            this.logger.error(`Page with id ${pageId} not found`);
            return;
          }

          if (
            !mcpIntent && !diagramIntent && !context?.pageTemplateMutationId &&
            isDeepStrictEqual(tiptapJson, lockedPage.content)
          ) {
            return;
          }

          const mutationOperation = context?.pageTemplateMutationId
            ? await trx
                .selectFrom('pageTemplateOperations')
                .select([
                  'id',
                  'operationKind',
                  'sourcePageId',
                  'applyMetadata',
                  'attachmentMapping',
                ])
                .where('id', '=', context.pageTemplateMutationId)
                .where('workspaceId', '=', lockedPage.workspaceId)
                .where('requestedById', '=', context.user.id)
                .where('consumerPageId', '=', pageId)
                .where('status', '=', 'pending')
                .where(
                  'leaseToken',
                  '=',
                  context.pageTemplateOperationLeaseToken as string,
                )
                .where('leaseExpiresAt', '>', new Date())
                .forUpdate()
                .executeTakeFirst()
            : null;
          if (context?.pageTemplateMutationId && !mutationOperation) {
            const completedMutation = await trx
              .selectFrom('pageTemplateOperations')
              .select(['id', 'afterContentHash'])
              .where('id', '=', context.pageTemplateMutationId)
              .where('workspaceId', '=', lockedPage.workspaceId)
              .where('requestedById', '=', context.user.id)
              .where('consumerPageId', '=', pageId)
              .where('status', '=', 'completed')
              .forUpdate()
              .executeTakeFirst();
            if (
              completedMutation?.afterContentHash ===
                hashProseMirrorJson(tiptapJson) &&
              isDeepStrictEqual(tiptapJson, lockedPage.content)
            ) {
              return;
            }
            throw new ConflictException({
              code: 'page_template_operation_lease_lost',
              message: 'The page template operation lease was lost',
            });
          }

          if (lockedPage.templateKind) {
            await this.pageTemplatePolicy.assertAction(
              lockedPage.workspaceId,
              lockedPage.spaceId,
              context.user.id,
              'manage_template',
            );
          }

          if (!context?.pageTemplateMutationId) {
            const syncedInstance = await trx
              .selectFrom('pageTemplateInstances')
              .select('id')
              .where('childPageId', '=', pageId)
              .where('instanceKind', '=', 'synced')
              .where('status', 'in', ['active', 'syncing', 'error'])
              .executeTakeFirst();
            if (
              syncedInstance &&
              !validateTemplateInstanceMutation(lockedPage.content, tiptapJson)
            ) {
              throw new ConflictException({
                code: 'page_template_managed_content_read_only',
                message:
                  'Template-managed blocks can only be changed in the source template',
              });
            }
          }

          if (context?.pageTemplateSystemSyncRevision) {
            const revisionApplied = await trx
              .updateTable('pageTemplateInstances')
              .set({
                appliedRevision: context.pageTemplateSystemSyncRevision,
                status: 'active',
                lastErrorCode: null,
                updatedAt: new Date(),
              })
              .where('childPageId', '=', pageId)
              .where('instanceKind', '=', 'synced')
              .where('status', 'in', ['active', 'syncing', 'error'])
              .where((eb) =>
                eb.or([
                  eb('appliedRevision', 'is', null),
                  eb(
                    'appliedRevision',
                    '<',
                    context.pageTemplateSystemSyncRevision!,
                  ),
                ]),
              )
              .returning('id')
              .executeTakeFirst();
            if (!revisionApplied) {
              throw new ConflictException({
                code: 'page_template_revision_stale',
                message:
                  'A newer synchronized template revision is already applied',
              });
            }
          }

          if (mutationOperation?.operationKind === 'template_detach') {
            let detachQuery = trx
              .updateTable('pageTemplateInstances')
              .set({
                status: 'detached',
                templatePageId: null,
                detachedAt: new Date(),
                detachedById: context.user.id,
                lastErrorCode: null,
                updatedAt: new Date(),
              })
              .where('childPageId', '=', pageId)
              .where('instanceKind', '=', 'synced')
              .where('status', 'in', ['active', 'syncing', 'error']);
            if (mutationOperation.sourcePageId) {
              detachQuery = detachQuery.where(
                'templatePageId',
                '=',
                mutationOperation.sourcePageId,
              );
            }
            const detached = await detachQuery
              .returning('id')
              .executeTakeFirst();
            if (!detached) {
              throw new ConflictException({
                code: 'page_template_detach_conflict',
                message: 'The synchronized template link changed',
              });
            }
          }

          if (mutationOperation?.operationKind === 'template_apply') {
            await this.emptyPageTemplates.apply(
              trx,
              lockedPage,
              mutationOperation,
              context.user,
            );
          }

          const contributorIds = context?.pageTemplateSystemSyncRevision
            ? undefined
            : Array.from(
                new Set([
                  ...(lockedPage.contributorIds || []),
                  ...editingUserIds,
                  lockedPage.creatorId,
                ]),
              );

          if (diagramIntent) {
            await this.diagramVersions.recordBrowserVersion(trx, lockedPage, tiptapJson, diagramIntent);
          }
          await this.diagramVersions?.protectAddedReferences(trx, lockedPage, tiptapJson);
          await this.pageRepo.updatePage(
            {
              content: tiptapJson,
              textContent: textContent,
              ydoc: ydocState,
              lastUpdatedById: (diagramIntent?.user ?? context.user).id,
              contributorIds: contributorIds,
            },
            pageId,
            trx,
          );

          await this.syncTransclusionState(
            pageId,
            lockedPage.workspaceId,
            tiptapJson,
            trx,
          );

          if (mcpIntent) {
            const diagram = mcpIntent.diagram;
            if (diagram) {
              await trx.insertInto('attachments').values({
                id: diagram.attachmentId, pageId, spaceId: lockedPage.spaceId,
                workspaceId: lockedPage.workspaceId, creatorId: mcpIntent.user.id,
                type: 'file', fileName: 'diagram.drawio.svg', fileExt: '.svg',
                mimeType: 'image/svg+xml', fileSize: diagram.size, filePath: diagram.filePath,
              }).onConflict(oc => oc.column('id').doNothing()).execute();
              await this.diagramVersions.recordMcpVersion(
                trx, lockedPage, tiptapJson, diagram.attachmentId, diagram.source?.attachmentId,
              );
            }
            const receipt = await trx.updateTable('mcpWriteOperations')
              .set({
                result: {
                  pageId,
                  beforeHash: mcpIntent.baseHash,
                  afterHash: mcpIntent.afterHash,
                  ...(diagram && { attachmentId: diagram.attachmentId, modelSha256: diagram.modelSha256, svgSha256: diagram.svgSha256 }),
                },
              })
              .where('keyId', '=', mcpIntent.keyId)
              .where('operationId', '=', mcpIntent.operationId)
              .where('actorId', '=', mcpIntent.user.id)
              .where('spaceId', '=', lockedPage.spaceId)
              .where('pageId', '=', pageId)
              .where('tool', '=', 'editPageContent')
              .where('previewHash', '=', mcpIntent.previewHash)
              .where('expectedRevision', '=', mcpIntent.baseHash)
              .where('startedAt', 'is not', null)
              .returning('operationId')
              .executeTakeFirst();
            if (!receipt) throw new Error('mcp_content_receipt_missing');
          }

          if (mutationOperation) {
            const completedOperation = await trx
              .updateTable('pageTemplateOperations')
              .set({
                status: 'completed',
                afterContentHash: hashProseMirrorJson(tiptapJson),
                errorCode: null,
                leaseToken: null,
                leaseExpiresAt: null,
                updatedAt: new Date(),
              })
              .where('id', '=', mutationOperation.id)
              .where('status', '=', 'pending')
              .where(
                'leaseToken',
                '=',
                context.pageTemplateOperationLeaseToken as string,
              )
              .where('leaseExpiresAt', '>', new Date())
              .returning('id')
              .executeTakeFirst();
            if (!completedOperation) {
              throw new ConflictException({
                code: 'page_template_operation_lease_lost',
                message: 'The page template operation lease was lost',
              });
            }
          }

          page = lockedPage;
          this.logger.debug(
            `Page updated: ${pageId} - SlugId: ${lockedPage.slugId}`,
          );
        });
        persistenceError = null;
        break;
      } catch (err) {
        persistenceError = err;
        page = null;
        const integrityCode = this.getContentIntegrityErrorCode(err);
        if (integrityCode && !context?.pageTemplateMutationId && !diagramIntent) {
          await this.restorePersistedDocument(document, pageId);
          if (mcpIntent) mcpContentIntents.delete(document);
          document.broadcastStateless(
            JSON.stringify({
              type: 'page_content_integrity_error',
              code: integrityCode,
            }),
          );
          for (const socket of document.connections.keys()) {
            socket.close(4409, 'page_content_integrity_error');
          }
          this.clearDocumentDirty(documentName);
          this.removeContributors(documentName, editingUserIds);
          return;
        }
        if (context?.pageTemplateMutationId) {
          this.removeContributors(documentName, editingUserIds);
          throw err;
        }

        const code = this.getDatabaseErrorCode(err) ?? 'unknown';
        this.logger.error(
          `Failed to update page ${pageId}; code=${code}; attempt=${attempt}/${PersistenceExtension.STORE_ATTEMPTS}`,
        );
        if (
          !this.isRetryableDatabaseError(err) ||
          attempt === PersistenceExtension.STORE_ATTEMPTS
        ) {
          break;
        }
        await this.sleep(
          PersistenceExtension.STORE_RETRY_DELAYS_MS[attempt - 1],
        );
      }
    }

    if (persistenceError) {
      if (diagramIntent) {
        diagramIntent.error = persistenceError;
        diagramVersionIntents.delete(document);
        const { target, previousAttributes } = diagramIntent;
        if (target.getAttribute('attachmentId') === diagramIntent.attachmentId) {
          document.transact(() => {
            for (const [key, value] of Object.entries(previousAttributes)) {
              if (value === undefined) target.removeAttribute(key);
              else target.setAttribute(key, value);
            }
          });
        }
        return;
      }
      this.markDocumentDirty(data, backgroundRetry);
      return;
    }

    if (mcpIntent && mcpContentIntents.get(document) === mcpIntent) {
      mcpContentIntents.delete(document);
    }
    if (diagramIntent) {
      diagramIntent.committed = true;
      diagramVersionIntents.delete(document);
    }
    this.clearDocumentDirty(documentName);
    this.removeContributors(documentName, editingUserIds);

    if (page && !context?.pageTemplateSystemSyncRevision) {
      await this.runSuccessSideEffects(
        documentName,
        page,
        tiptapJson,
        editingUserIds,
      );
    }

    if (backgroundRetry) {
      setTimeout(() => {
        void data.instance.unloadDocument(document);
      }, 0);
    }
  }

  private async runSuccessSideEffects(
    documentName: string,
    page: Page,
    tiptapJson: unknown,
    editingUserIds: string[],
  ): Promise<void> {
    const pageId = page.id;

    try {
      await this.collabHistory.addContributors(pageId, editingUserIds);
    } catch (error) {
      this.restoreContributors(documentName, editingUserIds);
      this.logSideEffectFailure('contributors', pageId, error);
    }

    const mentions = extractMentions(tiptapJson);
    const pageMentions = extractPageMentions(mentions);

    try {
      await this.generalQueue.add(QueueJob.PAGE_BACKLINKS, {
        pageId,
        workspaceId: page.workspaceId,
        mentions: pageMentions,
      } as IPageBacklinkJob);
    } catch (error) {
      this.logSideEffectFailure('backlinks', pageId, error);
    }

    const userMentions = extractUserMentions(mentions);
    const oldMentions = page.content ? extractMentions(page.content) : [];
    const oldMentionedUserIds = extractUserMentions(oldMentions).map(
      (m) => m.entityId,
    );

    if (userMentions.length > 0) {
      try {
        await this.notificationQueue.add(QueueJob.PAGE_MENTION_NOTIFICATION, {
          userMentions: userMentions.map((m) => ({
            userId: m.entityId,
            mentionId: m.id,
            creatorId: m.creatorId,
          })),
          oldMentionedUserIds,
          pageId,
          spaceId: page.spaceId,
          workspaceId: page.workspaceId,
        } as IPageMentionNotificationJob);
      } catch (error) {
        this.logSideEffectFailure('mentions', pageId, error);
      }
    }

    try {
      await this.eventEmitter.emitAsync(EventName.PAGE_UPDATED, {
        pageIds: [pageId],
        workspaceId: page.workspaceId,
      });
    } catch (error) {
      this.logSideEffectFailure('page_updated', pageId, error);
    }

    try {
      await this.collabPageUpdates.publish({
        pageIds: [pageId],
        workspaceId: page.workspaceId,
      });
    } catch (error) {
      this.logSideEffectFailure('page_updated_publish', pageId, error);
    }

    try {
      await this.enqueuePageHistory(page);
    } catch (error) {
      this.logSideEffectFailure('history', pageId, error);
    }
  }

  async onChange(data: onChangePayload) {
    const documentName = data.documentName;
    const userId = data.context?.user?.id;

    if (!userId) return;

    if (!this.contributors.has(documentName)) {
      this.contributors.set(documentName, new Set());
    }

    this.contributors.get(documentName).add(userId);
  }

  async afterUnloadDocument(data: afterUnloadDocumentPayload) {
    const documentName = data.documentName;
    if (this.dirtyDocuments.has(documentName)) return;
    this.contributors.delete(documentName);
  }

  private peekContributors(documentName: string): string[] {
    const contributorSet = this.contributors.get(documentName);
    if (!contributorSet) return [];
    return [...contributorSet];
  }

  private removeContributors(documentName: string, userIds: string[]): void {
    const contributorSet = this.contributors.get(documentName);
    if (!contributorSet) return;
    for (const userId of userIds) contributorSet.delete(userId);
    if (contributorSet.size === 0) this.contributors.delete(documentName);
  }

  private restoreContributors(documentName: string, userIds: string[]): void {
    if (userIds.length === 0) return;
    const contributorSet = this.contributors.get(documentName) ?? new Set();
    for (const userId of userIds) contributorSet.add(userId);
    this.contributors.set(documentName, contributorSet);
  }

  private markDocumentDirty(
    data: onStoreDocumentPayload,
    backgroundRetry: boolean,
  ): void {
    const existing = this.dirtyDocuments.get(data.documentName);
    this.dirtyDocuments.set(data.documentName, {
      data,
      retryIndex: backgroundRetry
        ? Math.min(
            (existing?.retryIndex ?? 0) + 1,
            PersistenceExtension.DIRTY_RETRY_DELAYS_MS.length - 1,
          )
        : 0,
    });
    this.scheduleDirtyRetry(data.documentName);
  }

  private scheduleDirtyRetry(documentName: string): void {
    if (this.dirtyRetryTimers.has(documentName)) return;
    const dirty = this.dirtyDocuments.get(documentName);
    if (!dirty) return;
    const delay =
      PersistenceExtension.DIRTY_RETRY_DELAYS_MS[dirty.retryIndex] ??
      PersistenceExtension.DIRTY_RETRY_DELAYS_MS.at(-1);
    const timer = setTimeout(() => {
      this.dirtyRetryTimers.delete(documentName);
      const current = this.dirtyDocuments.get(documentName);
      if (!current) return;
      void current.data.document.saveMutex
        .runExclusive(() => this.storeDocument(current.data, true))
        .catch((error) => {
          this.logSideEffectFailure(
            'dirty_retry',
            getPageId(documentName),
            error,
          );
          this.markDocumentDirty(current.data, true);
        });
    }, delay);
    timer.unref?.();
    this.dirtyRetryTimers.set(documentName, timer);
  }

  private clearDocumentDirty(documentName: string): void {
    this.dirtyDocuments.delete(documentName);
    const timer = this.dirtyRetryTimers.get(documentName);
    if (timer) clearTimeout(timer);
    this.dirtyRetryTimers.delete(documentName);
  }

  private getDatabaseErrorCode(error: unknown): string | null {
    if (!error || typeof error !== 'object') return null;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    const cause = (error as { cause?: unknown }).cause;
    if (!cause || typeof cause !== 'object') return null;
    const causeCode = (cause as { code?: unknown }).code;
    return typeof causeCode === 'string' ? causeCode : null;
  }

  private isRetryableDatabaseError(error: unknown): boolean {
    const code = this.getDatabaseErrorCode(error);
    if (!code) return false;
    return (
      code === '40001' ||
      code === '40P01' ||
      code === '55P03' ||
      code === '53300' ||
      code === '57P01' ||
      code === '57P02' ||
      code === '57P03' ||
      code.startsWith('08')
    );
  }

  private async sleep(delayMs: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  private logSideEffectFailure(
    effect: string,
    pageId: string,
    error: unknown,
  ): void {
    const code = this.getDatabaseErrorCode(error) ?? 'unknown';
    this.logger.error(
      `Collaboration persistence effect failed; effect=${effect}; pageId=${pageId}; code=${code}`,
    );
  }

  private async enqueuePageHistory(page: Page): Promise<void> {
    const pageAge = Date.now() - new Date(page.createdAt).getTime();
    const delay =
      pageAge < HISTORY_FAST_THRESHOLD
        ? HISTORY_FAST_INTERVAL
        : HISTORY_INTERVAL;

    await this.collabHistory.enqueuePageContentHistory(
      page.id,
      delay,
      HISTORY_MAX_INTERVAL,
    );
  }

  private async syncTransclusionState(
    pageId: string,
    workspaceId: string,
    tiptapJson: unknown,
    trx: Parameters<TransclusionService['syncPageTransclusions']>[3],
  ): Promise<void> {
    await this.transclusionService.syncPageTransclusions(
      pageId,
      workspaceId,
      tiptapJson,
      trx,
    );
    await this.transclusionService.syncPageReferences(
      pageId,
      workspaceId,
      tiptapJson,
      trx,
    );
  }

  private getContentIntegrityErrorCode(error: unknown): string | null {
    if (!(error instanceof HttpException)) {
      const message = (error as Error)?.message;
      return typeof message === 'string' &&
        (message.startsWith('page_template_managed_') ||
          message === 'page_template_policy_denied')
        ? message
        : null;
    }
    const response = error.getResponse();
    if (!response || typeof response !== 'object') return null;
    const code = (response as { code?: unknown }).code;
    return typeof code === 'string' &&
      (code.startsWith('page_template_managed_') ||
        code === 'page_template_policy_denied' ||
        code === 'diagram_attachment_expired')
      ? code
      : null;
  }

  private async restorePersistedDocument(
    document: onStoreDocumentPayload['document'],
    pageId: string,
  ): Promise<void> {
    const persisted = await this.pageRepo.findById(pageId, {
      includeContent: true,
    });
    if (!persisted) return;
    const fragment = document.getXmlFragment('default');
    document.transact(() => {
      if (fragment.length > 0) fragment.delete(0, fragment.length);
      const restored = TiptapTransformer.toYdoc(
        getProsemirrorContent(persisted.content),
        'default',
        tiptapExtensions,
      );
      Y.applyUpdate(document, Y.encodeStateAsUpdate(restored));
    }, 'page_template_integrity_recovery');
  }
}
