import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { IDatabaseRowWithCells } from "../types/database-table.types";
import {
  databaseRowWindow,
  DATABASE_ROW_VIRTUALIZATION_MIN_ROWS,
} from "./database-table-view.helpers";

function scrollParent(element: HTMLElement) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (
      /auto|scroll/.test(getComputedStyle(node).overflowY) &&
      node !== document.body
    )
      return node;
  }
  return null;
}

// The grid owns horizontal movement only. Its vertical viewport is the host document.
export function useDatabaseGrid(
  rows: IDatabaseRowWithCells[],
  activeId?: string | null,
  loadedCount = rows.length,
) {
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const heights = useRef(new Map<string, number>());
  const estimate = useRef<number | undefined>(undefined);
  const observer = useRef<ResizeObserver | null>(null);
  const [metrics, setMetrics] = useState({
    top: 0,
    height: 640,
    revision: 0,
    header: 0,
    wide: false,
  });
  // A pending delete may hide the 100th row. Keep the window active until
  // the server has reconciled the page instead of mounting 99 full rows.
  const virtual =
    Math.max(rows.length, loadedCount) >= DATABASE_ROW_VIRTUALIZATION_MIN_ROWS;
  const measured = useRef(new Set<Element>());
  useLayoutEffect(() => {
    if (!grid || !virtual || !observer.current) return;
    const current = new Set(grid.querySelectorAll("tr[data-row-id]"));
    for (const node of measured.current)
      if (!current.has(node)) observer.current.unobserve(node);
    for (const node of current)
      if (!measured.current.has(node)) observer.current.observe(node);
    measured.current = current;
  });
  useLayoutEffect(() => {
    if (!grid) return;
    const parent = scrollParent(grid);
    const head = grid.querySelector("thead")!;
    const toolbar = grid
      .closest("[data-database-root]")
      ?.querySelector<HTMLElement>('[role="toolbar"]');
    let frame = 0;
    let changed = false;
    let width = grid.clientWidth;
    const update = () => {
      frame = 0;
      const rect = grid.getBoundingClientRect();
      const root = parent?.getBoundingClientRect();
      const top = Math.max(
        0,
        root?.top ?? 0,
        toolbar?.dataset.pinned === "true"
          ? toolbar.getBoundingClientRect().bottom
          : 0,
      );
      const height = Math.max(
        1,
        Math.min(window.innerHeight, root?.bottom ?? window.innerHeight) - top,
      );
      const offset = Math.max(0, top - rect.top);
      head.style.transform =
        "translateY(" +
        Math.min(offset, Math.max(0, rect.height - head.offsetHeight - 1)) +
        "px)";
      const wide = grid.scrollWidth > grid.clientWidth + 1;
      const header = head.offsetHeight;
      const dirty = changed;
      changed = false;
      setMetrics((prev) => {
        const y = virtual ? Math.floor(offset / 24) * 24 : 0;
        if (
          !dirty &&
          prev.header === header &&
          prev.height === height &&
          prev.top === y &&
          prev.wide === wide
        )
          return prev;
        return {
          height,
          header,
          top: y,
          wide,
          revision: prev.revision + Number(dirty),
        };
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            if (width !== grid.clientWidth) {
              width = grid.clientWidth;
              heights.current.clear();
              estimate.current = undefined;
              changed = true;
            }
            for (const entry of entries) {
              const id = (entry.target as HTMLElement).dataset.rowId;
              if (!id || !virtual) continue;
              const height = entry.target.getBoundingClientRect().height;
              if (height && heights.current.get(id) !== height) {
                heights.current.set(id, height);
                changed = true;
              }
            }
            if (virtual && !estimate.current && heights.current.size) {
              const sample = [...heights.current.values()].sort(
                (a, b) => a - b,
              );
              estimate.current = sample[Math.floor(sample.length / 2)];
            }
            schedule();
          });
    observer.current = resize;
    if (virtual)
      grid
        .querySelectorAll("tr[data-row-id]")
        .forEach((node) => resize?.observe(node));
    resize?.observe(grid);
    resize?.observe(head);
    if (toolbar) resize?.observe(toolbar);
    if (parent) resize?.observe(parent);
    resize?.observe(grid.closest(".ProseMirror") ?? document.body);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    update();
    return () => {
      resize?.disconnect();
      observer.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [grid, virtual]);
  const offsets = useMemo(() => {
    const result = [0];
    for (const row of rows)
      result.push(
        result[result.length - 1] +
          (heights.current.get(row.pageId) ?? estimate.current ?? 52),
      );
    return result;
  }, [rows, metrics.revision]);
  const range = databaseRowWindow(
    offsets,
    metrics.top,
    metrics.height,
    virtual,
  );
  const active = activeId
    ? rows.findIndex((row) => row.pageId === activeId)
    : -1;
  const indices = Array.from(
    { length: range.end - range.start },
    (_, i) => i + range.start,
  );
  if (active >= 0 && active < range.start) indices.unshift(active);
  if (active >= range.end) indices.push(active);
  const reveal = useCallback(
    (index: number) => {
      if (!grid || offsets[index] === undefined) return;
      const parent = scrollParent(grid);
      const delta =
        grid.getBoundingClientRect().top +
        offsets[index] -
        (parent?.getBoundingClientRect().top ?? 0) -
        (parent?.clientHeight ?? window.innerHeight) / 3;
      (parent ?? window).scrollBy({ top: delta, behavior: "instant" });
    },
    [grid, offsets],
  );
  // Keep the document tall while WebKit unmounts one virtual window and mounts the next.
  return {
    setGrid,
    minHeight: virtual ? offsets[rows.length] + metrics.header : undefined,
    wide: metrics.wide,
    reveal,
    items: indices.map((index, i) => ({
      row: rows[index],
      index,
      gap: offsets[index] - offsets[i ? indices[i - 1] + 1 : 0],
    })),
    bottom:
      offsets[rows.length] -
      offsets[indices.length ? indices[indices.length - 1] + 1 : 0],
  };
}
