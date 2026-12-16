import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Hocuspocus, Document } from '@hocuspocus/server';
import { TiptapTransformer } from '@hocuspocus/transformer';
import {
  prosemirrorNodeToYElement,
  prosemirrorNodeToYJson,
  tiptapExtensions,
} from './collaboration.util';
import * as Y from 'yjs';
import { updateYFragment } from 'y-prosemirror';
import {
  AiPageOperation,
  applyAiPageOperation,
  hashProseMirrorJson,
} from '../common/helpers/prosemirror/ai-page-operation';
import { hashPageTemplateInstanceContent } from '../common/helpers/prosemirror/page-template-content-hash';
import { strictJsonToNode } from './collaboration.util';
import { applyMcpContentEdit } from '../common/helpers/prosemirror/mcp-content-edit';
import { mcpContentIntents } from './mcp-content-intent';
import { DrawioSourceService } from './services/drawio-source.service';
import { diagramConflict } from '../common/helpers/prosemirror/diagram-node';
import {
  diagramFileUrl,
  diagramVersionIntents,
  type DiagramVersionIntent,
} from './diagram-version-intent';
import type {
  CollaborationActor,
  CollaborationCommandHandlers,
} from './collaboration-document.port';

export type CollabEventHandlers = CollaborationCommandHandlers;

@Injectable()
export class CollaborationHandler {
  constructor(private readonly drawioSource?: DrawioSourceService) {}
  private readonly logger = new Logger(CollaborationHandler.name);

  getHandlers(hocuspocus: Hocuspocus): CollaborationCommandHandlers {
    return {
      applyDiagramVersion: async (documentName, command) => {
        let intent: DiagramVersionIntent;
        await this.withYdocConnection(hocuspocus, documentName, { user: command.user }, (doc) => {
          if (diagramVersionIntents.has(doc) || mcpContentIntents.has(doc)) throw diagramConflict();
          const matches: Y.XmlElement[] = [];
          const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
            for (const child of parent.toArray()) {
              if (!(child instanceof Y.XmlElement)) continue;
              if (child.nodeName === command.type && child.getAttribute('id') === command.nodeId) {
                matches.push(child);
              }
              visit(child);
            }
          };
          visit(doc.getXmlFragment('default'));
          const [target] = matches;
          if (matches.length !== 1 || (target.getAttribute('attachmentId') || null) !== command.baseAttachmentId) {
            throw diagramConflict();
          }
          const fileName = command.fileName;
          const changes = {
            attachmentId: command.attachmentId,
            src: diagramFileUrl(command.attachmentId, fileName),
            size: command.fileSize,
            ...(!target.getAttribute('title') && { title: fileName }),
          };
          intent = {
            ...command,
            target,
            previousAttributes: Object.fromEntries(Object.keys(changes).map((key) => [key, target.getAttribute(key)])),
          };
          diagramVersionIntents.set(doc, intent);
          doc.transact(() => {
            for (const [key, value] of Object.entries(changes)) target.setAttribute(key, value as any);
          });
        });
        if (intent?.error) throw intent.error;
        if (!intent?.committed) throw diagramConflict();
      },
      applyMcpContentEdit: async (documentName, payload) => {
        const { edit, ...intent } = payload;
        const mutate = () => this.withYdocConnection(
          hocuspocus,
          documentName,
          { user: intent.user },
          (doc) => {
            if (diagramVersionIntents.has(doc)) throw diagramConflict();
            const pending = mcpContentIntents.get(doc);
            if (pending) {
              if (
                pending.keyId === intent.keyId &&
                pending.operationId === intent.operationId &&
                pending.previewHash === intent.previewHash
              )
                return;
              throw new ConflictException(
                'A previous MCP edit is waiting for persistence',
              );
            }
            const current = TiptapTransformer.fromYdoc(doc, 'default');
            if (hashProseMirrorJson(current) !== intent.baseHash) {
              throw new ConflictException({
                code: 'MCP_WRITE_STALE',
                message: 'The live document changed',
              });
            }
            const { next, after, drawioPatch } = applyMcpContentEdit(
              current,
              edit,
            );
            const nextNode = strictJsonToNode(next as any);
            nextNode.check();
            const result = drawioPatch ? next : prosemirrorNodeToYJson(nextNode);
            if (hashProseMirrorJson(result) !== intent.afterHash) {
              throw new ConflictException('The edit differs from the preview');
            }
            const fragment = doc.getXmlFragment('default');
            if (drawioPatch) {
              const { fromIndex, toIndex } = drawioPatch;
              const existing = fromIndex === undefined
                ? undefined
                : fragment.get(fromIndex);
              if (fromIndex !== undefined &&
                !(existing instanceof Y.XmlElement && existing.nodeName === 'drawio')) {
                throw diagramConflict();
              }
              // Keep the Yjs identities and relative positions of all other blocks.
              const node = existing?.clone() ?? prosemirrorNodeToYElement(after);
              doc.transact(() => {
                if (fromIndex !== undefined) fragment.delete(fromIndex, 1);
                fragment.insert(toIndex, [node]);
                mcpContentIntents.set(doc, intent);
              });
              return;
            }
            doc.transact(() => {
              updateYFragment(doc, fragment, nextNode, {
                mapping: new Map(),
                isOMark: new Map(),
              });
              mcpContentIntents.set(doc, intent);
            });
          },
        );
        if (edit.kind === 'replaceDrawio' || edit.kind === 'moveDrawio') {
          const source = edit.kind === 'replaceDrawio'
            ? intent.diagram?.source
            : intent.moveDrawioSource;
          if (!this.drawioSource || !source ||
            source.attachmentId !== edit.attachmentId ||
            documentName !== `page.${source.pageId}`) {
            throw new Error('Draw.io source verification unavailable');
          }
          await this.drawioSource.withCurrentSource(source, mutate);
        } else await mutate();
      },
      updatePageContent: async (
        documentName: string,
        payload: {
          prosemirrorJson: any;
          operation: string;
          user: CollaborationActor;
        },
      ) => {
        const { prosemirrorJson, operation, user } = payload;
        try {
          strictJsonToNode(prosemirrorJson).check();
        } catch {
          throw new BadRequestException({
            code: 'invalid_page_content',
            message: 'Invalid page content',
          });
        }
        this.logger.debug('Updating page content via yjs', documentName);
        let originalContent: unknown;
        let mutationAfterHash: string | undefined;
        let mutationApplied = false;
        try {
          await this.withYdocConnection(
            hocuspocus,
            documentName,
            { user },
            (doc) => {
              originalContent = TiptapTransformer.fromYdoc(doc, 'default');
              const fragment = doc.getXmlFragment('default');

              if (operation === 'replace') {
                if (fragment.length > 0) {
                  fragment.delete(0, fragment.length);
                }

                const newDoc = TiptapTransformer.toYdoc(
                  prosemirrorJson,
                  'default',
                  tiptapExtensions,
                );
                Y.applyUpdate(doc, Y.encodeStateAsUpdate(newDoc));
              } else {
                const newContent = prosemirrorJson.content || [];
                const yElements = newContent.map(prosemirrorNodeToYElement);
                const position = operation === 'prepend' ? 0 : fragment.length;
                fragment.insert(position, yElements);
              }
              mutationAfterHash = hashProseMirrorJson(
                TiptapTransformer.fromYdoc(doc, 'default'),
              );
              mutationApplied = true;
            },
          );
        } catch (error) {
          if (!mutationApplied || !mutationAfterHash || !originalContent) {
            throw error;
          }
          try {
            await this.withYdocConnection(
              hocuspocus,
              documentName,
              { user, pageTemplateRecovery: true },
              (doc) => {
                const current = TiptapTransformer.fromYdoc(doc, 'default');
                if (hashProseMirrorJson(current) !== mutationAfterHash) {
                  return false;
                }
                this.replaceDocumentContent(doc, originalContent);
                return true;
              },
            );
          } catch (recoveryError) {
            this.logger.error(
              `Failed to restore rejected page content update for ${documentName}`,
              recoveryError as Error,
            );
          }
          throw error;
        }
      },
      applyAiPageOperation: async (
        documentName: string,
        payload: {
          operation: AiPageOperation;
          baseContentHash: string;
          expectedAfterHash: string;
          user: CollaborationActor;
        },
      ) => {
        const { operation, baseContentHash, expectedAfterHash, user } = payload;
        this.logger.debug('Applying approved AI page operation', documentName);
        return this.withYdocConnection(
          hocuspocus,
          documentName,
          { user },
          (doc) => {
            const current = TiptapTransformer.fromYdoc(doc, 'default');
            const beforeHash = hashProseMirrorJson(current);
            if (beforeHash !== baseContentHash) {
              throw new Error('agent_write_stale');
            }
            const next = applyAiPageOperation(current, operation);
            const nextNode = strictJsonToNode(next as any);
            // Resolve schema defaults and Yjs serialization before mutation.
            const afterHash = hashProseMirrorJson(
              prosemirrorNodeToYJson(nextNode),
            );
            if (afterHash !== expectedAfterHash) {
              throw new Error('agent_write_recovery_mismatch');
            }
            const fragment = doc.getXmlFragment('default');
            updateYFragment(doc, fragment, nextNode, {
              mapping: new Map(),
              isOMark: new Map(),
            });
            const liveAfterHash = hashProseMirrorJson(
              TiptapTransformer.fromYdoc(doc, 'default'),
            );
            if (liveAfterHash !== expectedAfterHash) {
              throw new Error('agent_write_recovery_mismatch');
            }
            return {
              beforeHash,
              afterHash: liveAfterHash,
            };
          },
        );
      },
      applyPageTemplateMutation: async (
        documentName: string,
        payload: {
          originalContent: unknown;
          nextContent: unknown;
          baseContentHash: string;
          mutationId: string;
          operationLeaseToken: string;
          workspaceId: string;
          systemSyncRevision?: number;
          user: CollaborationActor;
        },
      ) => {
        const {
          originalContent,
          nextContent,
          baseContentHash,
          mutationId,
          operationLeaseToken,
          systemSyncRevision,
          user,
        } = payload;
        strictJsonToNode(nextContent as any);
        const mutationAfterHash = hashProseMirrorJson(nextContent as any);
        let mutationApplied = false;
        try {
          return await this.withYdocConnection(
            hocuspocus,
            documentName,
            {
              user,
              pageTemplateMutationId: mutationId,
              pageTemplateOperationLeaseToken: operationLeaseToken,
              pageTemplateSystemSyncRevision: systemSyncRevision,
            },
            (doc) => {
              const current = TiptapTransformer.fromYdoc(doc, 'default');
              const beforeHash = hashPageTemplateInstanceContent(current);
              if (beforeHash !== baseContentHash) {
                throw new ConflictException({
                  code: 'page_template_stale',
                  message: 'The document changed',
                });
              }
              this.replaceDocumentContent(doc, nextContent);
              mutationApplied = true;
              return {
                beforeHash,
                afterHash: mutationAfterHash,
              };
            },
          );
        } catch (error) {
          if (!mutationApplied) throw error;
          // A failed persistence hook must not leave an unpersisted live node in
          // the shared Yjs document. Restore only while this mutation is still
          // the current state so a concurrent winner can never be overwritten.
          try {
            await this.withYdocConnection(
              hocuspocus,
              documentName,
              { user, pageTemplateRecovery: true },
              (doc) => {
                const current = TiptapTransformer.fromYdoc(doc, 'default');
                if (hashProseMirrorJson(current) !== mutationAfterHash) {
                  return false;
                }
                this.replaceDocumentContent(doc, originalContent);
                return true;
              },
            );
          } catch (recoveryError) {
            this.logger.error(
              `Failed to restore page template mutation ${mutationId}`,
              recoveryError as Error,
            );
          }
          throw error;
        }
      },
      getAiPageContentHash: async (
        documentName: string,
        payload: { user: CollaborationActor },
      ) => {
        return this.withYdocConnection(
          hocuspocus,
          documentName,
          { user: payload.user },
          (doc) =>
            hashProseMirrorJson(TiptapTransformer.fromYdoc(doc, 'default')),
        );
      },
      getAiPageContent: async (
        documentName: string,
        payload: { user: CollaborationActor },
      ) => {
        return this.withYdocConnection(
          hocuspocus,
          documentName,
          { user: payload.user },
          (doc) => TiptapTransformer.fromYdoc(doc, 'default'),
        );
      },
    };
  }

  async withYdocConnection<T = void>(
    hocuspocus: Hocuspocus,
    documentName: string,
    context: any = {},
    fn: (doc: Document) => T,
  ): Promise<T> {
    const connection = await hocuspocus.openDirectConnection(
      documentName,
      context,
    );
    let result: T;
    try {
      await connection.transact((doc) => {
        result = fn(doc);
      });
      return result!;
    } finally {
      await connection.disconnect();
    }
  }

  private replaceDocumentContent(doc: Document, content: unknown): void {
    const fragment = doc.getXmlFragment('default');
    if (fragment.length > 0) fragment.delete(0, fragment.length);
    const next = TiptapTransformer.toYdoc(
      content as any,
      'default',
      tiptapExtensions,
    );
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(next));
  }
}
