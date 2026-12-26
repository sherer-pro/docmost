import { useMemo } from "react";
import type { JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import { createReadOnlyExtensions } from "@/features/editor/extensions/extensions";
import { IsolatedEditorScope } from "@/features/editor/isolated-editor-scope";
import { DocumentReadOnlyContext } from "@/features/editor/components/database-embed/database-embed-context";
import { TransclusionLookupProvider } from "@/features/editor/components/transclusion/transclusion-lookup-context";
import { PageReferenceProvider } from "@/features/editor/components/mention/page-reference-context";
import classes from "./template-revision-preview.module.css";

export function TemplateRevisionPreview({
  content,
  label,
  pageId,
}: {
  content: unknown;
  label?: string;
  pageId?: string;
}) {
  const extensions = useMemo(() => createReadOnlyExtensions(), []);
  const editor = useEditor(
    {
      extensions,
      editable: false,
      immediatelyRender: false,
      content: content as JSONContent,
      onBeforeCreate: ({ editor }) => {
        (editor.storage as any).pageId = pageId;
      },
    },
    [content, pageId],
  );

  return (
    <div role="region" aria-label={label} className={classes.preview}>
      <IsolatedEditorScope>
        <DocumentReadOnlyContext.Provider value>
          <PageReferenceProvider>
            <TransclusionLookupProvider>
              <EditorContent editor={editor} />
            </TransclusionLookupProvider>
          </PageReferenceProvider>
        </DocumentReadOnlyContext.Provider>
      </IsolatedEditorScope>
    </div>
  );
}
