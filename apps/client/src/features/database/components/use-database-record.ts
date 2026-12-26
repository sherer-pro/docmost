import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { IDatabaseRowWithCells } from "../types/database-table.types";

type Origin = {
  embedded: boolean;
  owner: string;
  groupKey?: string;
  index: number;
  left: number;
  pushed: boolean;
};
type Source = {
  embedded: boolean;
  rows: IDatabaseRowWithCells[];
  pageSize: number;
  count: number;
  board: boolean;
  groupKey?: string;
  reveal: (index: number) => void;
  expand: (n: number) => void;
  hasNext: boolean;
  fetching: boolean;
  fetch: () => void;
};

// Only the originating instance may open the overlay or restore the cursor.
// The owner token lives for the lifetime of this mounted block.
export function useDatabaseRecord(source: Source) {
  const location = useLocation();
  const navigate = useNavigate();
  const owner = useId();
  const root = useRef<HTMLDivElement>(null);
  const params = new URLSearchParams(location.search);
  const marker = location.state?.databaseOrigin as Origin | undefined;
  const ours = marker?.owner === owner;
  const pageId =
    (!source.embedded && !marker?.embedded) || ours
      ? params.get("record")
      : null;
  const session = useRef<Origin | null>(null);
  const [returnTo, setReturnTo] = useState<{
    id: string;
    index: number;
    left: number;
    groupKey?: string;
  }>();
  const last = useRef<string | null>(null);
  const index = source.rows.findIndex((row) => row.pageId === pageId);
  const position =
    index >= 0 ? index : (session.current?.index ?? marker?.index ?? -1);
  useEffect(() => {
    if (pageId) {
      if (!session.current && ours) session.current = { ...marker };
      last.current = pageId;
      if (index >= 0 && session.current) session.current.index = index;
      if (index >= source.count && source.pageSize) {
        source.expand(Math.floor(index / source.pageSize) * source.pageSize);
      }
      if (
        session.current &&
        position >= source.rows.length - 1 &&
        source.hasNext &&
        !source.fetching
      )
        source.fetch();
      return;
    }
    // Selecting a board column may render before the router commits the overlay.
    if (!last.current) return;
    if (session.current) {
      const { index, left, groupKey } = session.current;
      setReturnTo({ id: last.current, index, left, groupKey });
    }
    last.current = null;
    session.current = null;
  }, [
    pageId,
    index,
    position,
    source.count,
    source.rows.length,
    source.hasNext,
    source.fetching,
    source.pageSize,
    source.fetch,
    source.expand,
  ]);

  useEffect(() => {
    if (!returnTo || pageId || source.fetching) return;
    const { left, groupKey } = returnTo;
    const found = source.rows.findIndex((row) => row.pageId === returnTo.id);
    if (found < 0 && returnTo.index >= source.rows.length && source.hasNext) {
      source.fetch();
      return;
    }
    const target =
      found >= 0 ? found : Math.min(returnTo.index, source.rows.length - 1);
    if (target < 0) {
      setReturnTo(undefined);
      return;
    }
    if (source.pageSize && target >= source.count) {
      source.expand(Math.floor(target / source.pageSize) * source.pageSize);
      return;
    }
    const id = source.rows[target]?.pageId;
    const grid = root.current?.querySelector<HTMLElement>(
      "[data-database-grid]",
    );
    const lane = Array.from(
      document.querySelectorAll<HTMLElement>("[data-column-key]"),
    ).find(
      (el) =>
        el.dataset.columnKey === groupKey &&
        (root.current?.contains(el) || el.closest('[data-expanded="true"]')),
    );
    const find = () =>
      source.board
        ? lane?.querySelector<HTMLElement>('[data-card-id="' + id + '"] button')
        : grid?.querySelector<HTMLElement>('tr[data-row-id="' + id + '"] a');
    if (!find() && grid) source.reveal(target);
    let frame = 0,
      attempts = 0;
    const restore = () => {
      const target = find();
      if (!target && attempts++ < 12) {
        frame = requestAnimationFrame(restore);
        return;
      }
      if (target) {
        target.focus({ preventScroll: true });
        // Firefox refuses to focus links inside a non-editable atom within
        // contenteditable. Its title cell is also keyboard actionable.
        if (target.matches("a") && document.activeElement !== target) {
          target.closest("td")?.focus({ preventScroll: true });
        }
        const box = target.getBoundingClientRect();
        const bounds = lane?.getBoundingClientRect();
        if (
          box.top < Math.max(source.board ? 192 : 144, bounds?.top ?? 0) ||
          box.bottom > Math.min(innerHeight, bounds?.bottom ?? innerHeight)
        ) {
          target.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "instant",
          });
        }
        if (grid) grid.scrollLeft = left;
      }
      setReturnTo(undefined);
    };
    frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [
    returnTo,
    pageId,
    source.fetching,
    source.rows,
    source.pageSize,
    source.count,
    source.board,
    source.reveal,
    source.expand,
    source.hasNext,
    source.fetch,
  ]);

  const open = (
    id: string,
    groupKey = source.groupKey,
    rowIndex = source.rows.findIndex((row) => row.pageId === id),
  ) => {
    const origin: Origin = {
      embedded: source.embedded,
      owner,
      groupKey,
      index: rowIndex,
      pushed: !pageId || !!session.current?.pushed,
      left:
        root.current?.querySelector("[data-database-grid]")?.scrollLeft ?? 0,
    };
    session.current = { ...origin };
    setReturnTo(undefined);
    params.set("record", id);
    navigate(
      { search: params.toString(), hash: location.hash },
      {
        state: { ...location.state, databaseOrigin: origin },
        replace: !!pageId,
        preventScrollReset: true,
      },
    );
  };
  const go = (id: string, direction: -1 | 1) => {
    const origin = session.current;
    let state = location.state;
    if (origin) {
      const loaded = source.rows.findIndex((row) => row.pageId === id);
      const next = loaded >= 0 ? loaded : Math.max(0, position + direction);
      session.current = { ...origin, index: next };
      state = { ...state, databaseOrigin: { ...session.current } };
    }
    params.set("record", id);
    navigate(
      { search: params.toString(), hash: location.hash },
      { state, replace: true, preventScrollReset: true },
    );
  };
  const close = () => {
    if (session.current?.pushed && ours) {
      navigate(-1);
      return;
    }
    params.delete("record");
    const { databaseOrigin, ...state } = location.state ?? {};
    navigate(
      { search: params.toString(), hash: location.hash },
      { state, replace: true, preventScrollReset: true },
    );
  };
  const adjacent =
    pageId &&
    index < 0 &&
    position >= 0 &&
    session.current &&
    (!source.hasNext || position < source.rows.length) &&
    !source.fetching
      ? [source.rows[position - 1]?.pageId, source.rows[position]?.pageId]
      : undefined;
  return {
    root,
    pageId,
    open,
    go,
    close,
    adjacent,
    groupKey: ours ? marker?.groupKey : source.groupKey,
  };
}
