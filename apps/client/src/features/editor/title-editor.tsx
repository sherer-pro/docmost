import "@/features/editor/styles/index.css";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Text } from "@tiptap/extension-text";
import { Placeholder } from "@tiptap/extension-placeholder";
import { useAtomValue } from "jotai";
import {
  pageEditorAtom,
  titleEditorAtom,
} from "@/features/editor/atoms/editor-atoms";
import {
  reconcileClosedPageTitle,
  updatePageData,
  useUpdateTitlePageMutation,
} from "@/features/page/queries/page-query";
import { useDebouncedCallback, getHotkeyHandler } from "@mantine/hooks";
import { useAtom } from "jotai";
import { useQueryEmit } from "@/features/websocket/use-query-emit.ts";
import { History } from "@tiptap/extension-history";
import { buildPageUrl } from "@/features/page/page.utils.ts";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useTranslation } from "react-i18next";
import EmojiCommand from "@/features/editor/extensions/emoji-command.ts";
import { UpdateEvent } from "@/features/websocket/types";
import localEmitter from "@/lib/local-emitter.ts";
import { currentUserAtom } from "@/features/user/atoms/current-user-atom.ts";
import { PageEditMode } from "@/features/user/types/user.types.ts";
import { resolvePageEditMode } from "@/features/user/utils/page-edit-mode.ts";
import { searchSpotlight } from "@/features/search/constants.ts";
import { shouldApplyFocusSafeTitleSync } from "@/features/editor/utils/title-editor-sync.ts";
import { useDeferredCanonicalTitleUrlSync } from "@/features/editor/utils/canonical-title-url-sync.ts";

export interface TitleEditorProps {
  pageId: string;
  slugId: string;
  title: string;
  spaceSlug: string;
  editable: boolean;
  syncUrl?: boolean;
}

export function TitleEditor({
  pageId,
  slugId,
  title,
  spaceSlug,
  editable,
  syncUrl = true,
}: TitleEditorProps) {
  const { t } = useTranslation();
  const { mutateAsync: updateTitlePageMutationAsync } =
    useUpdateTitlePageMutation();
  const pageEditor = useAtomValue(pageEditorAtom);
  const [, setTitleEditor] = useAtom(titleEditorAtom);
  const emit = useQueryEmit();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [activePageId, setActivePageId] = useState(pageId);
  const initialFocusPageId = useRef<string | null>(null);
  const pendingEnter = useRef<{
    pageId: string;
    position: number;
    prefix: string;
  } | null>(null);
  const lastSyncedPageIdRef = useRef(pageId);
  const [currentUser] = useAtom(currentUserAtom);
  const userPageEditMode = resolvePageEditMode({
    pageId,
    preferences: currentUser?.user?.settings?.preferences,
  });
  const isTitleEditable = editable && userPageEditMode === PageEditMode.Edit;

  const { onTitleFocusChange, syncCanonicalUrl } =
    useDeferredCanonicalTitleUrlSync(
      useCallback(
        (nextUrl: string) => {
          navigate(nextUrl, { replace: true });
        },
        [navigate],
      ),
    );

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
        placeholder: t("Untitled"),
        showOnlyWhenEditable: false,
      }),
      History.configure({
        depth: 20,
      }),
      EmojiCommand,
    ],
    onCreate({ editor }) {
      if (editor) {
        // @ts-ignore
        setTitleEditor(editor);
        setActivePageId(pageId);
      }
    },
    onUpdate({ editor }) {
      debounceUpdate();
    },
    editable: isTitleEditable,
    content: title,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        "aria-label": t("Title"),
        "data-page-title": "",
      },
      handleDOMEvents: {
        focus: () => {
          onTitleFocusChange(true);
          return false;
        },
        blur: () => {
          pendingEnter.current = null;
          onTitleFocusChange(false);
          return false;
        },
        keydown: (_view, event) => {
          if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
            event.preventDefault();
            return true;
          }
          if ((event.ctrlKey || event.metaKey) && event.code === "KeyK") {
            searchSpotlight.open();
            return true;
          }
        },
      },
    },
  });

  useEffect(() => {
    return () => {
      setTitleEditor((current) => (current === titleEditor ? null : current));
    };
  }, [setTitleEditor, titleEditor]);

  useEffect(() => {
    if (!syncUrl) return;
    const currentUrl = `${location.pathname}${location.search}${location.hash}`;
    const canonicalPath = buildPageUrl(spaceSlug, slugId, title);

    syncCanonicalUrl({
      currentUrl,
      nextUrl: `${canonicalPath}${location.search}${location.hash}`,
    });
  }, [
    location.hash,
    location.pathname,
    location.search,
    slugId,
    spaceSlug,
    syncCanonicalUrl,
    title,
    syncUrl,
  ]);

  const saveTitle = useCallback(() => {
    if (!titleEditor || titleEditor.isDestroyed || activePageId !== pageId)
      return;

    if (
      titleEditor.getText() === title ||
      (titleEditor.getText() === "" && title === null)
    ) {
      return;
    }

    updateTitlePageMutationAsync({
      pageId: pageId,
      title: titleEditor.getText(),
    }).then((page) => {
      const event: UpdateEvent = {
        operation: "updateOne",
        spaceId: page.spaceId,
        entity: ["pages"],
        id: page.id,
        payload: {
          title: page.title,
          slugId: page.slugId,
          parentPageId: page.parentPageId,
          icon: page.icon,
        },
      };

      if (titleEditor.isDestroyed) {
        reconcileClosedPageTitle(page, title);
        return;
      }
      if (page.title !== titleEditor.getText()) return;

      updatePageData(page);

      localEmitter.emit("message", event);
      emit(event);
    });
  }, [pageId, title, titleEditor]);

  const debounceUpdate = useDebouncedCallback(saveTitle, 500);

  useEffect(() => {
    if (!titleEditor || titleEditor.isDestroyed) {
      return;
    }

    const nextTitle = title ?? "";
    const currentTitle = titleEditor.getText();
    const { from, to } = titleEditor.state.selection;

    const shouldApplySync = shouldApplyFocusSafeTitleSync({
      entityId: pageId,
      lastSyncedEntityId: lastSyncedPageIdRef.current,
      nextTitle,
      currentTitle,
      isFocused: titleEditor.isFocused,
      hasCollapsedSelection: from === to,
    });

    if (!shouldApplySync) {
      if (nextTitle === currentTitle) {
        lastSyncedPageIdRef.current = pageId;
      }
      return;
    }

    titleEditor.commands.setContent(nextTitle);
    lastSyncedPageIdRef.current = pageId;
  }, [pageId, title, titleEditor]);

  const newBlankPage =
    syncUrl &&
    navigationType === "PUSH" &&
    location.state?.newBlankPageId === pageId;
  useLayoutEffect(() => {
    if (
      !newBlankPage ||
      !titleEditor ||
      !isTitleEditable ||
      initialFocusPageId.current === pageId
    )
      return;
    initialFocusPageId.current = pageId;
    const active = document.activeElement;
    if (active !== document.body && !active?.closest("[data-create-page]"))
      return;
    if (!titleEditor.isDestroyed && titleEditor.isEmpty) {
      titleEditor.view.focus();
    }
  }, [isTitleEditable, newBlankPage, pageId, titleEditor]);

  useEffect(() => {
    // Keep the independent record drawer's existing focus behavior.
    if (syncUrl || !titleEditor) return;
    const focusTimer = setTimeout(() => {
      // guard against Cannot access view['hasFocus'] error
      if (
        titleEditor.isDestroyed ||
        !titleEditor.isInitialized ||
        !titleEditor.isEmpty
      )
        return;
      // Do not steal focus after the user has selected another control.
      if (document.activeElement !== document.body) return;
      titleEditor.commands.focus("end");
    }, 300);

    return () => {
      clearTimeout(focusTimer);
    };
  }, [syncUrl, titleEditor]);

  useEffect(() => {
    return () => {
      // force-save title on navigation
      saveTitle();
    };
  }, [pageId]);

  useEffect(() => {
    if (titleEditor) {
      titleEditor.setEditable(isTitleEditable);
    }
  }, [isTitleEditable, titleEditor]);

  const openSearchDialog = () => {
    const event = new CustomEvent("openFindDialogFromEditor", {
      detail: { editor: pageEditor },
    });
    document.dispatchEvent(event);
  };

  // A new title is editable while the document still shows the static preview.
  // Only hand the split to this page's live editor, including any text typed
  // after Enter while the collaboration connection was starting.
  const completeEnter = useCallback(() => {
    const split = pendingEnter.current;
    if (
      !split ||
      split.pageId !== pageId ||
      !isTitleEditable ||
      !titleEditor ||
      titleEditor.isDestroyed ||
      !pageEditor ||
      pageEditor.isDestroyed ||
      !pageEditor.isEditable ||
      !pageEditor.view.dom.isConnected ||
      pageEditor.view.dom.dataset.editorPageId !== pageId
    )
      return;

    pendingEnter.current = null;
    const text = titleEditor.getText();
    if (!titleEditor.isFocused || !text.startsWith(split.prefix)) return;

    const suffix = text.slice(split.prefix.length);
    const typed = Math.max(
      0,
      titleEditor.state.selection.from - split.position,
    );
    const inserted = pageEditor
      .chain()
      .command(({ tr }) => {
        tr.setMeta("addToHistory", false);
        return true;
      })
      .insertContentAt(0, {
        type: "paragraph",
        content: suffix ? [{ type: "text", text: suffix }] : undefined,
      })
      .setTextSelection(1 + Math.min(typed, suffix.length))
      .run();
    if (!inserted) return;
    if (suffix) {
      titleEditor.commands.deleteRange({
        from: split.position,
        to: titleEditor.state.doc.content.size,
      });
    }
    pageEditor.view.focus();
  }, [isTitleEditable, pageEditor, pageId, titleEditor]);

  useEffect(completeEnter, [completeEnter]);

  function handleTitleKeyDown(event: any) {
    if (!titleEditor || !isTitleEditable || event.shiftKey) return;

    // Prevent focus shift when IME composition is active
    // `keyCode === 229` is added to support Safari where `isComposing` may not be reliable
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;

    const { key } = event;
    const { $head } = titleEditor.state.selection;

    if (key === "Enter") {
      event.preventDefault();
      if (pendingEnter.current || event.repeat) return;
      const { $from } = titleEditor.state.selection;
      pendingEnter.current = {
        pageId,
        position: $from.pos,
        prefix: titleEditor.getText().slice(0, $from.parentOffset),
      };
      completeEnter();
      return;
    }

    const shouldFocusEditor =
      key === "ArrowDown" || (key === "ArrowRight" && !$head.nodeAfter);

    if (shouldFocusEditor && pageEditor && !pageEditor.isDestroyed) {
      pageEditor.commands.focus("start");
    }
  }

  return (
    <EditorContent
      editor={titleEditor}
      onKeyDown={(event) => {
        // First handle the search hotkey
        getHotkeyHandler([["mod+F", openSearchDialog]])(event);

        // Then handle other key events
        handleTitleKeyDown(event);
      }}
    />
  );
}
