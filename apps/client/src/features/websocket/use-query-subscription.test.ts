import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { ISpace } from "@/features/space/types/space.types";
import { applySpaceUpdateToCache } from "./space-query-cache";
import {
  handleAccessInvalidation,
  invalidateAccessSensitiveCaches,
} from "./access-sensitive-search-cache";

function space(identifier: string): ISpace {
  return {
    id: identifier,
    slug: "general",
    settings: { dictionary: { enabled: false } },
  } as ISpace;
}

describe("applySpaceUpdateToCache", () => {
  it("updates id and slug cache entries when the event omits the slug", () => {
    const queryClient = new QueryClient();
    const cachedSpace = space("space-1");
    queryClient.setQueryData(["space", "space-1"], cachedSpace);
    queryClient.setQueryData(["space", "general"], cachedSpace);

    applySpaceUpdateToCache(queryClient, "space-1", {
      settings: { dictionary: { enabled: true } },
    });

    expect(
      queryClient.getQueryData<ISpace>(["space", "space-1"])?.settings
        ?.dictionary?.enabled,
    ).toBe(true);
    expect(
      queryClient.getQueryData<ISpace>(["space", "general"])?.settings
        ?.dictionary?.enabled,
    ).toBe(true);
  });
});

describe("invalidateAccessSensitiveCaches", () => {
  it("drops inactive results for search and dynamic page lookups", async () => {
    const queryClient = new QueryClient();
    const queryRoots = [
      "unified-search",
      "page-search",
      "search-tag-facets",
      "attachment-search",
      "search-suggestion",
      "space-home",
      "space-home-candidates",
      "page-list",
      "page-list-labels",
    ];

    for (const queryRoot of queryRoots) {
      queryClient.setQueryData([queryRoot, { query: "private" }], {
        secret: true,
      });
    }

    invalidateAccessSensitiveCaches(queryClient);

    await Promise.resolve();
    for (const queryRoot of queryRoots) {
      expect(queryClient.getQueriesData({ queryKey: [queryRoot] })).toEqual([]);
    }
  });

  it("reloads an active document so editor and collaboration access are rechecked", () => {
    const queryClient = new QueryClient();
    const reload = vi.fn();

    handleAccessInvalidation(queryClient, {
      hasActiveDocument: true,
      reload,
    });

    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload non-document routes", () => {
    const queryClient = new QueryClient();
    const reload = vi.fn();

    handleAccessInvalidation(queryClient, {
      hasActiveDocument: false,
      reload,
    });

    expect(reload).not.toHaveBeenCalled();
  });
});
