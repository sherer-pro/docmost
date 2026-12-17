// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDatabaseRows } from "../services";
import { useDatabaseRowsQuery } from "./database-table-query";

vi.mock("@/features/database/services", () => ({ getDatabaseRows: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const page = (ids: string[], nextCursor: string | null = null) => ({
  items: ids.map((pageId) => ({ id: pageId, pageId, cells: [] })),
  nextCursor,
  hasMore: nextCursor !== null,
});

describe("database row pages", () => {
  let root: Root;
  let client: QueryClient;
  let rows: ReturnType<typeof useDatabaseRowsQuery>;
  const load = vi.mocked(getDatabaseRows);
  const ids = () => rows.data?.items.map((item) => item.pageId);

  function Harness() {
    rows = useDatabaseRowsQuery("database", { limit: 2 });
    return null;
  }

  async function update(operation: () => unknown) {
    await act(async () => {
      await operation();
      await vi.advanceTimersByTimeAsync(1);
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    load.mockReset().mockResolvedValueOnce(page(["a", "b"], "after-b"));
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(document.createElement("div"));
    act(() => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    await update(() => undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    vi.useRealTimers();
  });

  it("preserves successful pages and retries the failed cursor only on demand", async () => {
    load.mockRejectedValueOnce(new Error("Page unavailable"));
    await update(() => rows.fetchNextPage());
    expect(rows.isFetchNextPageError).toBe(true);
    expect(ids()).toEqual(["a", "b"]);
    expect(load).toHaveBeenCalledTimes(2);
    load.mockResolvedValueOnce(page(["c"]));
    await update(() => rows.fetchNextPage());
    expect(load.mock.calls.map(([, params]) => params?.cursor)).toEqual([
      undefined, "after-b", "after-b",
    ]);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(rows.isError).toBe(false);
    expect(rows.hasNextPage).toBe(false);
  });

  it("patches only the current cache pages and cannot resurrect a removed row", async () => {
    load.mockResolvedValueOnce(page(["c", "d"]));
    await update(() => rows.fetchNextPage());
    const acknowledge = rows.updateRowCells;
    const cell = { id: "amount-c", pageId: "c", propertyId: "amount", value: 4 };
    await update(() => acknowledge("c", () => [cell]));
    expect(rows.data?.items[2].cells).toEqual([cell]);
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    load
      .mockResolvedValueOnce(page(["d", "c"], "after-c"))
      .mockResolvedValueOnce(page(["b"]));
    await update(() => rows.refetch());
    expect(load.mock.calls.at(-1)?.[1]?.cursor).toBe("after-c");
    const stale = vi.fn(() => []);
    await update(() => acknowledge("a", stale));
    expect(stale).not.toHaveBeenCalled();
    expect(ids()).toEqual(["d", "c", "b"]);
    expect(rows.data?.items[1].cells).toEqual([]);
  });
});
