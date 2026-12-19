import type { HistorySession } from "../hooks/use-history-session";
import { prefetchPageHistory } from "@/features/page-history/queries/page-history-query";
import HistoryItem from "@/features/page-history/components/history-item";
import {
  activeHistoryIdAtom,
  activeHistoryPrevIdAtom,
  historyAtoms,
} from "@/features/page-history/atoms/history-atoms";
import { useAtom, useSetAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import {
  Button,
  ScrollArea,
  Group,
  Divider,
  Loader,
  Center,
} from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  useHistoryDelete,
  useHistoryRestore,
} from "@/features/page-history/hooks";
import classes from "./css/history.module.css";

const PREFETCH_DELAY_MS = 150;

interface Props {
  session: HistorySession;
  readOnly?: boolean;
}

function HistoryList({ session, readOnly }: Props) {
  const { t } = useTranslation();
  const [activeHistoryId, setActiveHistoryId] = useAtom(activeHistoryIdAtom);
  const setActiveHistoryPrevId = useSetAtom(activeHistoryPrevIdAtom);
  const setHistoryModalOpen = useSetAtom(historyAtoms);

  const { query, items: historyItems } = session;
  const {
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = query;
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const prefetchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { canRestore, ready, confirmRestore } = useHistoryRestore(
    session,
    readOnly,
  );
  const { canDelete, confirmDelete, isDeleting, retryId } =
    useHistoryDelete(session);

  const clearPrefetchTimeout = useCallback(() => {
    if (prefetchTimeoutRef.current) {
      clearTimeout(prefetchTimeoutRef.current);
      prefetchTimeoutRef.current = null;
    }
  }, []);

  const handleHover = useCallback(
    (historyId: string, index: number) => {
      clearPrefetchTimeout();
      prefetchTimeoutRef.current = setTimeout(() => {
        prefetchPageHistory(historyId);
        const prevId = historyItems[index + 1]?.id;
        if (prevId) {
          prefetchPageHistory(prevId);
        }
      }, PREFETCH_DELAY_MS);
    },
    [clearPrefetchTimeout, historyItems],
  );

  useEffect(() => {
    return clearPrefetchTimeout;
  }, [clearPrefetchTimeout]);

  const handleSelect = useCallback(
    (id: string, index: number) => {
      setActiveHistoryId(id);
      setActiveHistoryPrevId(historyItems[index + 1]?.id ?? "");
    },
    [historyItems, setActiveHistoryId, setActiveHistoryPrevId],
  );

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || !hasNextPage || isFetchNextPageError) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !isFetchingNextPage) {
          void fetchNextPage({ cancelRefetch: false });
        }
      },
      { threshold: 0.1 },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError]);

  return (
    <div className={classes.historyList}>
      <ScrollArea
        className={classes.historyScroll}
        w="100%"
        type="scroll"
        scrollbarSize={5}
      >
        {historyItems.map((historyItem, index) => (
          <HistoryItem
            key={historyItem.id}
            historyItem={historyItem}
            index={index}
            onSelect={handleSelect}
            onHover={handleHover}
            onHoverEnd={clearPrefetchTimeout}
            isActive={historyItem.id === activeHistoryId}
            canDelete={!readOnly && canDelete && !isDeleting}
            onDelete={confirmDelete}
          />
        ))}
        {hasNextPage && <div ref={loadMoreRef} style={{ height: 1 }} />}
        {isFetchNextPageError && (
          <Group p="xs" role="alert">
            {t("Error loading page history.")}
            <Button
              loading={isFetchingNextPage}
              onClick={() => void fetchNextPage({ cancelRefetch: false })}
            >
              {t("Try again")}
            </Button>
          </Group>
        )}
        {isFetchingNextPage && (
          <Center py="sm">
            <Loader size="sm" />
          </Center>
        )}
      </ScrollArea>

      {retryId && canDelete && !readOnly && (
        <Group role="alert" p="xs">
          {t("history.deleteFailed")}
          <Button
            size="xs"
            color="red"
            variant="light"
            onClick={() => confirmDelete(retryId)}
          >
            {t("Try again")}
          </Button>
        </Group>
      )}

      {!readOnly && canRestore && (
        <>
          <Divider />
          <Group p="xs" className={classes.historyActions}>
            <Button
              variant="default"
              size="compact-md"
              mih={32}
              onClick={() => setHistoryModalOpen(false)}
            >
              {t("Cancel")}
            </Button>
            <Button
              size="compact-md"
              mih={32}
              disabled={!ready || isDeleting}
              onClick={confirmRestore}
            >
              {t("Restore")}
            </Button>
          </Group>
        </>
      )}
    </div>
  );
}

export default HistoryList;
