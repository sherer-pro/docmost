import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  composerHtmlToMarkdown,
  isSupportedMarkdownPaste,
  markdownToComposerHtml,
  shouldSubmitAiComposer,
} from "./ai-markdown-composer.utils.ts";
import {
  createAiMarkdownComposerExtensions,
  insertMarkdownAtSelection,
} from "./ai-markdown-composer.extensions.ts";
import classes from "./ai-panel.module.css";

export function AiMarkdownComposer({
  value,
  onChange,
  onSubmit,
  onKeyDown,
  onEditorChange,
  ariaLabel,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (markdown: string) => void;
  onKeyDown?: (event: KeyboardEvent) => boolean;
  onEditorChange?: (editor: Editor | null) => void;
  ariaLabel: string;
  placeholder: string;
}) {
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmit);
  const onKeyDownRef = useRef(onKeyDown);
  const lastValueRef = useRef(value);

  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onSubmitRef.current = onSubmit;
    onKeyDownRef.current = onKeyDown;
  }, [onChange, onSubmit, onKeyDown]);

  const editor = useEditor({
    extensions: createAiMarkdownComposerExtensions(placeholder),
    content: markdownToComposerHtml(value),
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        "aria-label": ariaLabel,
        "aria-multiline": "true",
        role: "textbox",
      },
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!isSupportedMarkdownPaste(text)) {
          return false;
        }

        return insertMarkdownAtSelection(view, text);
      },
      handleKeyDown: (_view, event) => {
        if (onKeyDownRef.current?.(event)) {
          return true;
        }

        if (shouldSubmitAiComposer(event)) {
          event.preventDefault();
          onSubmitRef.current(lastValueRef.current);
          return true;
        }

        return false;
      },
    },
    onUpdate: ({ editor: nextEditor }) => {
      const nextValue = composerHtmlToMarkdown(nextEditor.getHTML());
      lastValueRef.current = nextValue;
      onChangeRef.current(nextValue);
    },
  });

  useLayoutEffect(() => {
    if (!editor || value === lastValueRef.current) {
      return;
    }

    const currentValue = composerHtmlToMarkdown(editor.getHTML());
    lastValueRef.current = value;
    if (currentValue !== value) {
      editor.commands.setContent(markdownToComposerHtml(value), {
        emitUpdate: false,
      });
    }
  }, [editor, value]);

  useEffect(() => {
    onEditorChange?.(editor ?? null);
    return () => onEditorChange?.(null);
  }, [editor, onEditorChange]);

  return <EditorContent editor={editor} className={classes.markdownComposer} />;
}
