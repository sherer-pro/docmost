import { Node, type JSONContent } from '@tiptap/core';

export type PageListKind = 'labels' | 'recent';

export const DEFAULT_PAGE_LIST_LIMIT = 5;
export const MAX_PAGE_LIST_LIMIT = 20;
export const MAX_PAGE_LIST_LABELS = 10;

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function normalizePageListConfig(attrs: Record<string, unknown>) {
  const kind: PageListKind = attrs.kind === 'labels' ? 'labels' : 'recent';
  const limit =
    typeof attrs.limit === 'number' &&
    Number.isInteger(attrs.limit) &&
    attrs.limit >= 1 &&
    attrs.limit <= MAX_PAGE_LIST_LIMIT
      ? attrs.limit
      : DEFAULT_PAGE_LIST_LIMIT;
  const labelIds =
    kind === 'labels' && Array.isArray(attrs.labelIds)
      ? [
          ...new Set(
            attrs.labelIds
              .slice(0, MAX_PAGE_LIST_LABELS)
              .filter(
                (id): id is string => typeof id === 'string' && uuid.test(id),
              )
              .map((id) => id.toLowerCase()),
          ),
        ]
      : [];
  return { kind, limit, labelIds };
}

export const PageList = Node.create({
  name: 'pageList',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      kind: { default: 'recent', rendered: false },
      labelIds: { default: [], rendered: false },
      limit: { default: DEFAULT_PAGE_LIST_LIMIT, rendered: false },
    };
  },

  // HTML is used outside the document, including by Markdown projections.
  renderHTML() {
    return ['p', 'Dynamic page list'];
  },

  renderText() {
    return '';
  },
});

export function makePageListsStatic(
  content: unknown,
  mode: 'share' | 'archive',
): unknown {
  if (!content || typeof content !== 'object') return content;
  const node = content as JSONContent;
  if (node.type === PageList.name) {
    return mode === 'share'
      ? {
          type: PageList.name,
          attrs: { kind: normalizePageListConfig(node.attrs ?? {}).kind },
        }
      : {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Dynamic page list' }],
        };
  }
  if (!Array.isArray(node.content)) return content;
  return {
    ...node,
    content: node.content.map((child) => makePageListsStatic(child, mode)),
  };
}
