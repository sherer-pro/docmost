export const Heading = {} as any;
export const Callout = {} as any;
export const Comment = {} as any;
export const CustomCodeBlock = {} as any;
export const Details = {} as any;
export const DetailsContent = {} as any;
export const DetailsSummary = {} as any;
export const LinkExtension = {} as any;
export const MathBlock = {} as any;
export const MathInline = {} as any;
export const TableHeader = {} as any;
export const TableCell = {} as any;
export const TableRow = {} as any;
export const CustomTable = {} as any;
export const TiptapImage = {} as any;
export const TiptapVideo = {} as any;
export const TrailingNode = { configure: () => ({}) } as any;
export const Attachment = {} as any;
export const Drawio = {} as any;
export const Excalidraw = {} as any;
export const Embed = {} as any;
export const DatabaseEmbed = {} as any;
export const IntegrationPreview = {} as any;
export const IntegrationMention = {} as any;
export { parseIntegrationPreviewUrl } from '../../../../packages/editor-ext/src/lib/integration-preview-url';
export const Footnote = {} as any;
export const TextDirection = {} as any;
export { BLOCK_DIRECTION_EXPORT_STYLES } from '../../../../packages/editor-ext/src/lib/text-direction';
export const Tabs = {} as any;
export const TabItem = {} as any;
export { assertTabStructure } from '../../../../packages/editor-ext/src/lib/tabs';
export { prepareFootnotesForExport } from '../../../../packages/editor-ext/src/lib/footnote/export';
export const Mention = {} as any;
export const Subpages = {} as any;
export const Highlight = {} as any;
export const UniqueID = { configure: () => ({}) } as any;
export const Indent = { configure: () => ({}) } as any;
export const PageBreak = {} as any;
export {
  PageList,
  makePageListsStatic,
  MAX_PAGE_LIST_LABELS,
  MAX_PAGE_LIST_LIMIT,
} from '../../../../packages/editor-ext/src/lib/page-list/page-list';
export const Tag = {} as any;
export const builtInTagValues = [
  'tbd',
  'todo',
  'done',
  'core',
  'future',
  'pilot',
];
export const TiptapAudio = {} as any;
export const TiptapPdf = {} as any;
export const TableReadonlySort = {} as any;
export const TableView = {} as any;
export const TransclusionSource = {} as any;
export const TransclusionReference = {} as any;
export const TemplateField = {} as any;
export const TemplateManagedBlock = {} as any;
export const TRANSCLUSION_LABEL_STYLE = 'font-weight: 600';

export {
  assertNormalizedTemplateDraft,
  collectTemplateFields,
  createTemplateInstanceContent,
  detachTemplateContent,
  formatTemplateDraftId,
  isTemplateFieldFilled,
  normalizeTemplateDraft,
  isEmptyTemplateTarget,
  serializeTemplateDraftSeed,
  serializeTemplateInstanceContentForHash,
  summarizeTemplateDiff,
  validateTemplateInstanceMutation,
} from '../../../../packages/editor-ext/src/lib/page-template/template-content';

export function getTransclusionReferenceKey(
  sourcePageId?: string | null,
  transclusionId?: string | null,
) {
  return `${sourcePageId ?? ''}:${transclusionId ?? ''}`;
}

export function materializeTransclusionsForPresentation(
  document: any,
  resolutions: Map<string, any>,
  strings: { unavailable: string },
) {
  const visit = (node: any): any => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(visit);
    if (node.type === 'transclusionReference') {
      const resolution = resolutions.get(
        getTransclusionReferenceKey(
          node.attrs?.sourcePageId,
          node.attrs?.transclusionId,
        ),
      );
      return {
        type: 'transclusionSource',
        attrs: { id: node.attrs?.transclusionId ?? null },
        content: resolution?.content?.content ?? [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: strings.unavailable }],
          },
        ],
      };
    }
    return {
      ...node,
      ...(Array.isArray(node.content)
        ? { content: node.content.map(visit) }
        : {}),
    };
  };
  return visit(document);
}

export function addUniqueIdsToDoc(doc: any) {
  return doc;
}
export function addHeadingNumbersToJson(doc: any) {
  const cloned = JSON.parse(JSON.stringify(doc));
  let section = 0;
  let child = 0;

  for (const node of cloned.content ?? []) {
    if (node.type !== 'heading') continue;
    if (node.attrs?.level === 2) {
      section += 1;
      child = 0;
      node.content?.unshift({ type: 'text', text: `${section}. ` });
    } else if (node.attrs?.level === 3) {
      child += 1;
      node.content?.unshift({
        type: 'text',
        text: `${section || 1}.${child}. `,
      });
    }
  }

  return cloned;
}
export function htmlToMarkdown(input: string) {
  return input;
}
export function markdownToHtml(input: string) {
  return input;
}
export function normalizeBuiltInTagValues(values: unknown) {
  const supported = new Set(['tbd', 'todo', 'done', 'core', 'future', 'pilot']);
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim().toLowerCase())
        .filter((value) => supported.has(value)),
    ),
  );
}
export function sanitizeUrl(input: string | undefined) {
  if (!input) return '';
  const normalized = input.trim();
  return /^(https?:|mailto:|tel:|\/|#)/i.test(normalized) ? normalized : '';
}
export function diffProseMirrorDocuments() {
  return {
    summary: { inserted: 0, deleted: 0, blocksChanged: 0 },
    integrity: {
      images: [0, 0],
      links: [0, 0],
      tables: [0, 0],
      callouts: [0, 0],
    },
    changes: [],
    precise: true,
  };
}
export function getEmbedUrlAndProvider(url: string) {
  return { embedUrl: url, provider: 'iframe' };
}
