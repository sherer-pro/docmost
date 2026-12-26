// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { queryClient } from "@/lib/query-client";
import { reconcileClosedPageTitle, updatePageContentCache, usePageQuery } from "./page-query";
import { PAGE_QUERY_KEYS } from "./query-keys";

it.each(["identical", "stale id", "stale slug", "in-flight edit"])("settles mounted readers and shares content timestamps with %s cache entries", async (scenario) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const id = "01a19056-bc9e-7ff4-b355-2bf05bd3db1d";
  const slugId = "content-alias";
  const initial = { id, slugId, title: "Preserved title", updatedAt: new Date(1000), content: "Initial" };
  queryClient.clear();
  const now = Date.now();
  for (const [name, alias] of [["id", id], ["slug", slugId]]) {
    const stale = scenario === "stale " + name;
    queryClient.setQueryData(
      PAGE_QUERY_KEYS.page(alias),
      stale ? { ...initial, title: "Stale", updatedAt: new Date(500) } : initial,
      { updatedAt: now - (stale ? 1000 : 0) },
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let renders = 0;
  function Observer({ pageId }: { pageId: string }) {
    if (++renders > 40) throw Error("Page content cache feedback loop");
    const { data } = usePageQuery({ pageId });
    React.useLayoutEffect(() => {
      if (scenario === "in-flight edit" && pageId === id)
        updatePageContentCache(id, slugId, "Concurrent edit");
    }, [pageId]);
    return <output>{data?.content}</output>;
  }
  const flush = async () => {
    for (let turn = 0; turn < 8; turn++)
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  };
  try {
    act(() => root.render(<QueryClientProvider client={queryClient}>
      <Observer pageId={id} /><Observer pageId={slugId} /><Observer pageId={slugId} />
    </QueryClientProvider>));
    await flush();
    for (const alias of [id, slugId]) {
      expect(queryClient.getQueryData(PAGE_QUERY_KEYS.page(alias))).toMatchObject({
        title: initial.title,
        content: scenario === "in-flight edit" ? "Concurrent edit" : initial.content,
      });
    }
    act(() => updatePageContentCache(id, slugId, "Updated content"));
    const byId = queryClient.getQueryData<any>(PAGE_QUERY_KEYS.page(id));
    const bySlug = queryClient.getQueryData<any>(PAGE_QUERY_KEYS.page(slugId));
    expect(byId.updatedAt).toBe(bySlug.updatedAt);
    await flush();
    expect(Array.from(container.querySelectorAll("output"), (node) => node.textContent)).toEqual(["Updated content", "Updated content", "Updated content"]);
    expect(renders).toBeLessThan(20);
    expect(byId.title).toBe("Preserved title");
    updatePageContentCache("different-page", slugId, "Invalid cross-page update");
    expect(queryClient.getQueryData<any>(PAGE_QUERY_KEYS.page(id)).content).toBe("Updated content");
  } finally {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("reconciles a closed record title without replacing a newer edit or cached body", () => {
  const id = "01a19056-bc9e-7ff4-b355-2bf05bd3db1d";
  const slugId = "record-title";
  const saved = { id, slugId, title: "Edited" };
  queryClient.clear();
  try {
    for (const alias of [id, slugId]) {
      queryClient.setQueryData(PAGE_QUERY_KEYS.page(alias), {
        id, slugId, title: "Original", content: "Current draft",
      });
    }
    reconcileClosedPageTitle(saved, "Original");
    reconcileClosedPageTitle({ ...saved, title: "Late response" }, "Original");
    for (const alias of [id, slugId]) {
      expect(queryClient.getQueryData(PAGE_QUERY_KEYS.page(alias))).toEqual({
        ...saved, content: "Current draft",
      });
    }
    queryClient.clear();
    reconcileClosedPageTitle(saved, "Original");
    expect(queryClient.getQueryData(PAGE_QUERY_KEYS.page(id))).toBeUndefined();
  } finally {
    queryClient.clear();
  }
});
