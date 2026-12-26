// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseKanbanView } from "./database-kanban-view";
import type { IDatabaseProperty } from "../types/database.types";

const fixture = vi.hoisted(() => ({
  create: vi.fn(),
  created: vi.fn(),
  update: vi.fn(),
  select: vi.fn(),
  enterSelection: vi.fn(),
  open: vi.fn(),
  rows: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ default: {} }));
vi.mock("./database-cell-renderer", () => ({
  DatabaseCellRenderer: () => null,
}));
vi.mock("../queries/database-table-query", () => ({
  useDatabaseRowsQuery: (_id: string, query: { groupKey: string }) => {
    fixture.rows(query.groupKey);
    const items =
      query.groupKey === '"todo"'
        ? [{ id: "r", pageId: "p", pageTitle: "Task" }]
        : [];
    return { data: { items } };
  },
  useBatchUpdateDatabaseCellsMutation: () => ({ mutateAsync: fixture.update }),
  useCreateDatabaseRowMutation: () => ({ mutateAsync: fixture.create }),
}));

const status = {
  id: "status",
  type: "select",
  name: "Status",
  settings: { options: [{ value: "todo", label: "Planned" }] },
} as IDatabaseProperty;

describe("Kanban card actions", () => {
  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;
  let mobile: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    mobile = true;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: mobile && query.includes("max-width: 767px"),
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient();
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
  });

  async function render(selectionMode = false, editable = true) {
    await act(async () =>
      root.render(
        <MantineProvider env="test">
          <QueryClientProvider client={client}>
            <DatabaseKanbanView
              databaseId="db"
              spaceId="space"
              state={{
                version: 3,
                groupBy: "status",
                sorts: [],
                visibleColumns: {},
                calculations: {},
                kanban: {
                  cardProperties: [],
                  hiddenColumns: [],
                  columnOrder: [],
                },
              }}
              summary={{
                count: 1,
                values: {},
                groups: [
                  { key: '"todo"', label: "Planned", count: 1, values: {} },
                ],
              }}
              properties={[status]}
              isEditable={editable}
              selectionMode={selectionMode}
              selection={{ p: selectionMode }}
              onChange={vi.fn()}
              onCreated={fixture.created}
              onOpen={fixture.open}
              onEnterSelection={fixture.enterSelection}
              onSelect={fixture.select}
            />
          </QueryClientProvider>
        </MantineProvider>,
      ),
    );
  }

  const click = async (selector: string) =>
    act(async () =>
      container.querySelector<HTMLButtonElement>(selector)!.click(),
    );
  const input = () =>
    container.querySelector<HTMLInputElement>("[data-card-title]");
  const fill = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input(), value);
      input()!.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("creates directly in the mobile column with the option value and no follow-up edit", async () => {
    await render();
    expect(new Set(fixture.rows.mock.calls.map(([key]) => key))).toEqual(
      new Set(['"todo"']),
    );
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await click("[data-card-create]");
    expect(document.activeElement).toBe(input());
    fill("  ");
    await click("[data-card-submit]");
    expect(fixture.create).not.toHaveBeenCalled();
    fill("  Prepare release  ");
    await click("[data-card-submit]");
    expect(fixture.create).toHaveBeenCalledWith({
      title: "Prepare release",
      initialGroup: { propertyId: "status", value: "todo" },
    });
    expect(fixture.created).toHaveBeenCalledOnce();
    expect(fixture.update).not.toHaveBeenCalled();
    expect(input()).toBeNull();
    expect(
      container
        .querySelector("[data-column-key]")
        ?.getAttribute("data-column-key"),
    ).toBe('"todo"');
  });

  it("keeps separate column drafts, allows retry and omits the empty group", async () => {
    await render();
    await click("[data-card-create]");
    fill("Draft");
    await click('[role="tab"][aria-selected="false"]');
    expect(input()).toBeNull();
    await click("[data-card-create]");
    fill("No status");
    fixture.create.mockRejectedValueOnce(new Error("failure"));
    await click("[data-card-submit]");
    expect(input()?.value).toBe("No status");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "dbBoard.createFailed",
    );
    expect(fixture.created).not.toHaveBeenCalled();
    await click("[data-card-submit]");
    expect(fixture.create).toHaveBeenLastCalledWith({ title: "No status" });
    expect(fixture.created).toHaveBeenCalledOnce();
    await click('[role="tab"][aria-selected="false"]');
    expect(input()?.value).toBe("Draft");
  });

  it("enters selection from the same card menu that offers status changes", async () => {
    await render();
    await click('[data-card-id="p"] [aria-label="dbBoard.moveTo"]');
    const items = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ];
    expect(
      items.some((item) => item.textContent === "dbBoard.emptyColumn"),
    ).toBe(true);
    await act(async () =>
      items.find((item) => item.textContent === "Select row")!.click(),
    );
    expect(fixture.enterSelection).toHaveBeenCalledWith("p");
    expect(fixture.update).not.toHaveBeenCalled();
    expect(fixture.open).not.toHaveBeenCalled();
  });

  it("selects rather than opening cards in mobile selection mode and respects read-only access", async () => {
    await render(true);
    expect(container.querySelector('input[type="checkbox"]')).toBeTruthy();
    expect(container.querySelector("[data-card-create]")).toBeNull();
    await click('[data-card-id="p"] button');
    expect(fixture.select).toHaveBeenCalledWith("p", false);
    expect(fixture.open).not.toHaveBeenCalled();
    await render(false, false);
    expect(container.querySelector("[data-card-create]")).toBeNull();
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await click('[data-card-id="p"] button');
    expect(fixture.open).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "p" }),
      '"todo"',
      0,
    );
  });

  it("keeps desktop checkboxes and a separate create control for each column", async () => {
    mobile = false;
    await render();
    expect(container.querySelectorAll("[data-card-create]")).toHaveLength(2);
    expect(container.querySelector('input[type="checkbox"]')).toBeTruthy();
  });
});
