import "@/features/editor/styles/index.css";
import React, { useEffect, useRef } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Text } from "@tiptap/extension-text";
import { Placeholder } from "@tiptap/extension-placeholder";
import { History } from "@tiptap/extension-history";
import { Selection } from "@tiptap/pm/state";
import { useTranslation } from "react-i18next";
import { searchSpotlight } from "@/features/search/constants.ts";
import { shouldApplyFocusSafeTitleSync } from "@/features/editor/utils/title-editor-sync.ts";
import EmojiCommand from "@/features/editor/extensions/emoji-command.ts";
import { useAtom } from "jotai";
import { titleEditorAtom } from "@/features/editor/atoms/editor-atoms.ts";

export interface DatabaseTitleEditorProps {
  databaseId: string;
  value: string;
  editable: boolean;
  onValueChange?: (value: string) => void;
  onAutoSave: () => void;
  onFocusChange?: (isFocused: boolean) => void;
}

function titleContent(value: string) {
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: value ? [{ type: "text", text: value }] : [],
      },
    ],
  };
}

/**
 * Database header editor.
 *
 * The adapter repeats the key UX logic of `TitleEditor`:
 * - H1-structure and placeholder `Untitled`;
 * - flush on blur and explicit save;
 * - initial focus for an empty header when no other control was chosen;
 * - `mod+s` saving and `mod+k` support.
 */
export function DatabaseTitleEditor({
  databaseId,
  value,
  editable,
  onValueChange,
  onAutoSave,
  onFocusChange,
}: DatabaseTitleEditorProps) {
  const { t } = useTranslation();
  const [, setGlobalTitleEditor] = useAtom(titleEditorAtom);
  const didInitFocusRef = useRef(false);
  const lastSyncedDatabaseIdRef = useRef(databaseId);

  const titleEditor = useEditor({
    extensions: [
      Document.extend({
        content: "heading",
      }),
      Heading.configure({
        levels: [1],
      }),
      Text,
      Placeholder.configure({
        placeholder: t("database.editor.untitled"),
        showOnlyWhenEditable: false,
      }),
      History.configure({
        depth: 20,
      }),
      EmojiCommand,
    ],
    onUpdate({ editor }) {
      const nextTitle = editor.getText();
      onValueChange?.(nextTitle);
    },
    editable,
    content: titleContent(value),
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      handleDOMEvents: {
        focus: () => {
          onFocusChange?.(true);
          return false;
        },
        blur: () => {
          onFocusChange?.(false);
          onAutoSave();
          return false;
        },
        keydown: (_view, event) => {
          if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
            event.preventDefault();
            onAutoSave();
            return true;
          }

          if ((event.ctrlKey || event.metaKey) && event.code === "KeyK") {
            searchSpotlight.open();
            return true;
          }

          return false;
        },
      },
    },
  });

  useEffect(() => {
    if (!titleEditor) {
      return;
    }

    const nextTitle = value ?? "";
    const currentTitle = titleEditor.getText();
    const { from, to } = titleEditor.state.selection;

    const shouldApplySync = shouldApplyFocusSafeTitleSync({
      entityId: databaseId,
      lastSyncedEntityId: lastSyncedDatabaseIdRef.current,
      nextTitle,
      currentTitle,
      isFocused: titleEditor.isFocused,
      hasCollapsedSelection: from === to,
    });

    if (!shouldApplySync) {
      if (nextTitle === currentTitle) {
        lastSyncedDatabaseIdRef.current = databaseId;
      }
      return;
    }

    titleEditor.commands.setContent(titleContent(nextTitle), {
      emitUpdate: false,
    });
    lastSyncedDatabaseIdRef.current = databaseId;
  }, [databaseId, titleEditor, value]);

  useEffect(() => {
    if (!titleEditor) {
      return;
    }

    setGlobalTitleEditor(titleEditor);
    return () => {
      setGlobalTitleEditor((current) =>
        current === titleEditor ? null : current,
      );
    };
  }, [setGlobalTitleEditor, titleEditor]);

  useEffect(() => {
    if (!titleEditor) {
      return;
    }

    titleEditor.setEditable(editable, false);
  }, [editable, titleEditor]);

  useEffect(() => {
    if (!titleEditor || didInitFocusRef.current) {
      return;
    }

    didInitFocusRef.current = true;

    const focusTimer = setTimeout(() => {
      if (
        titleEditor.isDestroyed ||
        !titleEditor.isInitialized ||
        !editable ||
        !titleEditor.isEmpty ||
        document.activeElement !== document.body
      ) {
        return;
      }

      // Tiptap focus queues a second focus that can override a later user choice.
      titleEditor.commands.setTextSelection(
        Selection.atEnd(titleEditor.state.doc).from,
      );
      titleEditor.view.focus();
    }, 300);

    return () => {
      clearTimeout(focusTimer);
    };
  }, [editable, titleEditor]);

  return <EditorContent editor={titleEditor} />;
}
