import { ConflictException } from '@nestjs/common';
import type { ProseMirrorJson } from './ai-page-operation';
import { validate as isUuid } from 'uuid';

export const diagramTypes = ['drawio', 'excalidraw'] as const;
export type DiagramType = (typeof diagramTypes)[number];

export function findDiagramNode(
  document: unknown,
  attribute: 'id' | 'attachmentId',
  value: string,
): ProseMirrorJson | undefined {
  let match: ProseMirrorJson | undefined;
  const visit = (node: ProseMirrorJson) => {
    if (
      (node.type === 'drawio' || node.type === 'excalidraw') &&
      node.attrs?.[attribute] === value
    ) {
      if (match) throw diagramConflict();
      match = node;
    }
    for (const child of node.content ?? []) visit(child);
  };
  if (document) visit(document as ProseMirrorJson);
  return match;
}

export function diagramConflict() {
  return new ConflictException({
    code: 'diagram_version_conflict',
    message: 'The diagram changed. Reopen it and try again.',
  });
}

export function getDiagramAttachmentIds(content: unknown): Set<string> {
  const ids = new Set<string>();
  const visit = (node: ProseMirrorJson) => {
    const id = node.attrs?.attachmentId;
    if (
      (node.type === 'drawio' || node.type === 'excalidraw') &&
      typeof id === 'string' &&
      isUuid(id)
    ) {
      ids.add(id);
    }
    for (const child of node.content ?? []) visit(child);
  };
  if (content) visit(content as ProseMirrorJson);
  return ids;
}
