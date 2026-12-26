// @vitest-environment happy-dom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoadedPageCommentSection } from "./page-comment-section";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const query = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../queries/comment-query", () => ({
  useCommentsQuery: query,
  useCreateCommentMutation: () => ({}),
}));
vi.mock("@/features/websocket/use-query-emit", () => ({
  useQueryEmit: () => vi.fn(),
}));
vi.mock("@/features/space/queries/space-query", () => ({
  useGetSpaceBySlugQuery: () => ({}),
}));
vi.mock("@/features/database/hooks/use-database-page-context", () => ({
  useDatabasePageContext: () => ({
    pageByRoute: { access: { capabilities: { canWrite: true } } },
  }),
}));
vi.mock("./comment-editor", () => ({
  default: ({ autofocus }: { autofocus: boolean }) => (
    <textarea autoFocus={autofocus} />
  ),
}));
vi.mock("./comment-thread-list", () => ({
  CommentThreadList: ({ rootComments }: { rootComments: { id: string }[] }) =>
    rootComments.map((item) => <p key={item.id}>{item.id}</p>),
}));

describe("document footer discussions", () => {
  let container: HTMLDivElement;
  let root: Root;

  function render(props = {}) {
    act(() => {
      root.render(
        <MantineProvider env="test">
          <LoadedPageCommentSection pageId="page" documentFooter {...props} />
        </MantineProvider>,
      );
    });
  }

  beforeEach(() => {
    query.mockReturnValue({ data: { items: [] } });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens the empty composer in one click and keeps it mounted as comments arrive", () => {
    render();
    expect(container.querySelector("textarea")).toBeNull();
    const button = container.querySelector("button")!;
    expect(button.textContent).toContain("Add a comment");
    act(() => button.click());
    const composer = container.querySelector("textarea");
    expect(composer).not.toBeNull();
    expect(document.activeElement).toBe(composer);
    query.mockReturnValue({
      data: { items: [{ id: "thread", type: "page", parentCommentId: null }] },
    });
    render();
    expect(container.querySelector("textarea")).toBe(composer);
    expect(container.textContent).toContain("thread");
  });

  it("exposes existing discussions to readers without a composer", () => {
    render({ readOnly: true });
    expect(container.querySelector("button, textarea")).toBeNull();
    query.mockReturnValue({
      data: { items: [{ id: "thread", type: "page", parentCommentId: null }] },
    });
    render({ readOnly: true });
    expect(container.textContent).toContain("thread");
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("shows a failed load and keeps the panel and record composers available", () => {
    query.mockReturnValue({ isError: true });
    render();
    expect(container.textContent).toContain("Error loading comments.");
    query.mockReturnValue({ data: { items: [] } });
    for (const inPanel of [true, false]) {
      render({ documentFooter: false, inPanel });
      expect(container.querySelector("textarea")).not.toBeNull();
    }
  });
});
