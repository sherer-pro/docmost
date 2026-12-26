// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { createStore, Provider } from "jotai";
import { Editor } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { expect, it, vi } from "vitest";
import { pageEditorAtom, titleEditorAtom } from "./atoms/editor-atoms";
import { TitleEditor } from "./title-editor";

vi.mock("@/features/page/queries/page-query", () => ({
  useUpdateTitlePageMutation: () => ({
    mutateAsync: async ({ title }: { title: string }) => ({ title }),
  }),
  updatePageData: vi.fn(),
  reconcileClosedPageTitle: vi.fn(),
}));
vi.mock("@/features/websocket/use-query-emit.ts", () => ({
  useQueryEmit: () => vi.fn(),
}));
vi.mock("@/features/user/atoms/current-user-atom.ts", async () => ({
  currentUserAtom: (await import("jotai")).atom({
    user: { settings: { preferences: { defaultPageEditMode: "edit" } } },
  }),
}));
vi.mock("@/features/editor/extensions/emoji-command.ts", async () => ({
  default: (await import("@tiptap/core")).Extension.create({ name: "emoji" }),
}));
vi.mock("@/features/search/constants.ts", () => ({ searchSpotlight: {} }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it.each([false, true])(
  "handles Enter before the live editor connects (moved focus: %s)",
  async (movedFocus) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = createStore();
    const container = document.body.appendChild(document.createElement("div"));
    const other = document.body.appendChild(document.createElement("button"));
    const target = document.body.appendChild(document.createElement("div"));
    const body = new Editor({
      element: target,
      extensions: [StarterKit],
      editorProps: { attributes: { "data-editor-page-id": "new-page" } },
    });
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <Provider store={store}>
            <MemoryRouter>
              <TitleEditor
                pageId="new-page"
                slugId="new"
                spaceSlug="space"
                title=""
                editable
              />
            </MemoryRouter>
          </Provider>,
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const title = store.get(titleEditorAtom)!;
      act(() => {
        // jsdom has no DOM range geometry for ProseMirror's scroll operation.
        title.setOptions({
          editorProps: {
            ...title.options.editorProps,
            handleScrollToSelection: () => true,
          },
        });
        title.view.focus();
        title.commands.insertContent("Meeting");
        title.view.dom.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
        title.commands.insertContent("Agenda");
        if (movedFocus) other.focus();
      });
      act(() => store.set(pageEditorAtom, body));
      if (movedFocus) {
        expect(document.activeElement).toBe(other);
        expect(body.isEmpty).toBe(true);
        expect(title.getText()).toBe("MeetingAgenda");
      } else {
        expect(document.activeElement).toBe(body.view.dom);
        expect(title.getText()).toBe("Meeting");
        expect(body.state.doc.firstChild?.textContent).toBe("Agenda");
        expect(body.state.selection.$head.parentOffset).toBe(6);
      }
    } finally {
      act(() => root.unmount());
      body.destroy();
      container.remove();
      target.remove();
      other.remove();
      vi.unstubAllGlobals();
    }
  },
);
