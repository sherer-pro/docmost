import { useAtom, useSetAtom } from "jotai";
import { useEffect, useMemo, useRef } from "react";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import {
  activeHistoryIdAtom,
  activeHistoryPrevIdAtom,
  diffCountsAtom,
} from "../atoms/history-atoms";
import {
  usePageHistoryListQuery,
  usePageHistoryQuery,
} from "../queries/page-history-query";
import { useHistoryReset } from "./use-history-reset";

export function useHistorySession(pageId: string) {
  const { t } = useTranslation();
  useHistoryReset(pageId);
  const query = usePageHistoryListQuery(pageId);
  const [active, setActive] = useAtom(activeHistoryIdAtom);
  const [previous, setPrevious] = useAtom(activeHistoryPrevIdAtom);
  const setDiff = useSetAtom(diffCountsAtom);
  const items = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  const currentId = items.find((item) => item.id === active)?.id ?? "";
  const previousId =
    currentId &&
    previous !== active &&
    items.some((item) => item.id === previous)
      ? previous
      : "";
  const current = usePageHistoryQuery(currentId);
  const comparison = usePageHistoryQuery(previousId);
  const focusOnRetry = useRef(false);

  const before = useRef(items);
  useEffect(() => {
    if (!query.data) return;
    const prevItems = before.current;
    before.current = items;
    const ids = new Set(items.map((item) => item.id));
    const removed = prevItems.some((item) => !ids.has(item.id));
    const index = Math.max(
      0,
      prevItems.findIndex((item) => item.id === active),
    );
    const next = currentId || (items[index] ?? items.at(-1))?.id || "";
    if (!currentId) {
      setActive(next);
      setPrevious(!active ? (items[1]?.id ?? "") : previousId);
      if (removed && next)
        notifications.show({ message: t("history.selectionChanged") });
    } else if (previous && !previousId) {
      setPrevious("");
    }
    if (removed && next) {
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(
            `[data-history-version="${CSS.escape(next)}"]`,
          )
          ?.focus({ preventScroll: true });
      });
    }
    if (items.length && focusOnRetry.current) {
      focusOnRetry.current = false;
      document.querySelector<HTMLElement>("[data-history-version]")?.focus();
    }
  }, [
    items,
    active,
    previous,
    currentId,
    previousId,
    setActive,
    setPrevious,
    query.data,
    t,
  ]);

  useEffect(() => {
    if (!current.isSuccess || !comparison.isSuccess) setDiff(null);
  }, [current.isSuccess, comparison.isSuccess, setDiff]);

  return {
    pageId,
    query,
    items,
    current,
    comparison,
    currentId,
    previousId,
    focusOnRetry,
  };
}

export type HistorySession = ReturnType<typeof useHistorySession>;
