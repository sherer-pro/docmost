// @vitest-environment jsdom

import React, { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RestoreContext, type Restore } from "../hooks/use-history-restore";
import { HistorySync } from "./history-sync";

const { read, notify } = vi.hoisted(() => ({ read: vi.fn(), notify: vi.fn() }));
vi.mock("@/features/page/services/page-service", () => ({ getPageById: read }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: notify } }));
vi.mock("@/features/page/components/pending-changes-guard", () => ({
  PendingChangesGuard: () => null,
}));
vi.mock("../hooks/use-history-restore", async () => ({
  RestoreContext: (await import("react")).createContext(null),
}));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

const page = { id: "page", title: "Restored", content: { text: "Body" } };
let root: Root;
let container: HTMLElement;
let apply: (restore: Restore) => void;
let currentText: string;

function Editor() {
  apply = useContext(RestoreContext).applied;
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  currentText = page.content.text;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root.render(
      <MantineProvider>
        <HistorySync>
          <Editor />
        </HistorySync>
      </MantineProvider>,
    ),
  );
  act(() =>
    apply({
      pageId: page.id,
      title: { getText: () => page.title },
      body: {
        schema: {
          nodeFromJSON: ({ text }: typeof page.content) => ({
            eq: (doc: string) => doc === text,
          }),
        },
        state: {
          get doc() {
            return currentText;
          },
        },
      },
    } as unknown as Restore),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  read.mockReset();
  notify.mockClear();
});

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it("waits for the right page, title and latest edits after reconnecting", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await advance(10000);
  expect(read).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("history.syncPending");
  currentText = "Edited after restoring";
  const edited = { ...page, content: { text: currentText } };
  read
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...edited, id: "another" })
    .mockResolvedValueOnce({ ...edited, title: "Old" })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(edited);
  online.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await advance(6000);
  expect(read).toHaveBeenCalledTimes(4);
  expect(notify).not.toHaveBeenCalled();
  await advance(2000);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain("history.syncPending");
});

it("bounds automatic checks and lets the user verify persistence again", async () => {
  read.mockRejectedValue(new Error("unavailable"));
  await advance(45000);
  expect(read).toHaveBeenCalledTimes(15);
  expect(notify).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("history.syncUnconfirmed");
  read.mockResolvedValue({ ...page, content: JSON.stringify(page.content) });
  act(() => document.querySelector("button")!.click());
  await advance(2000);
  expect(read).toHaveBeenLastCalledWith({ pageId: page.id });
  expect(notify).toHaveBeenCalledTimes(1);
});
