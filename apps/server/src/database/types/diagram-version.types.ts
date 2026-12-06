import type { Attachments, Timestamp } from './db';

export type AttachmentWithDiagramState = Attachments & {
  diagramState: 'staged' | 'immutable' | null;
};

export interface DiagramVersionRow {
  pageId: string;
  nodeId: string;
  attachmentId: string;
  createdAt: Timestamp;
  authorId: string | null;
}
