import type { Document } from '@hocuspocus/server';
import type { XmlElement } from 'yjs';
import type { DiagramVersionCommand } from './collaboration-document.port';
import type { DiagramType } from '../common/helpers/prosemirror/diagram-node';

export { diagramTypes, type DiagramType } from '../common/helpers/prosemirror/diagram-node';

export const diagramFileName = (type: DiagramType) => `diagram.${type}.svg`;
export const diagramOriginalExtensions = [
  '.svg',
  '.png',
  '.drawio',
  '.xml',
  '.excalidraw',
  '.json',
];
export const diagramFileExtensions = (type: DiagramType) =>
  type === 'drawio'
    ? ['.svg', '.png', '.drawio', '.xml']
    : ['.svg', '.png', '.excalidraw', '.json'];
export const diagramFileUrl = (id: string, name: string) =>
  `/api/attachments/files/${id}/${encodeURIComponent(name)}`;

export type DiagramVersionIntent = DiagramVersionCommand & {
  target: XmlElement;
  previousAttributes: Record<string, any>;
  committed?: boolean;
  error?: unknown;
};

// Only the internal collaboration command can attach an intent to a document.
export const diagramVersionIntents = new WeakMap<
  Document,
  DiagramVersionIntent
>();
