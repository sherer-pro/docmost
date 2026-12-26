import { Node, mergeAttributes } from '@tiptap/core';

export function databaseEmbedLimit(value: unknown) {
  if (value === 'all') return 'all';
  return [5, 10, 25, 50].includes(Number(value)) ? Number(value) : 10;
}

export const DatabaseEmbed = Node.create<{ view: any }>({
  name: 'databaseEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions() {
    return { view: null };
  },
  addAttributes() {
    return {
      databaseId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-database-id'),
        renderHTML: (attrs) => ({ 'data-database-id': attrs.databaseId }),
      },
      rowLimit: {
        default: 10,
        parseHTML: (el) =>
          databaseEmbedLimit(el.getAttribute('data-row-limit')),
        renderHTML: (attrs) => ({
          'data-row-limit': databaseEmbedLimit(attrs.rowLimit),
        }),
      },
      viewId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-view-id'),
        renderHTML: (attrs) => ({ 'data-view-id': attrs.viewId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="databaseEmbed"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-type': this.name }, HTMLAttributes)];
  },
  renderText() {
    return '';
  },
  addNodeView() {
    return this.options.view;
  },
});
