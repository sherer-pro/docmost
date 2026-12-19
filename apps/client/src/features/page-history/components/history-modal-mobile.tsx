import {
  ActionIcon,
  Box,
  Button,
  Group,
  Paper,
  ScrollArea,
  Select,
  Switch,
  Text,
} from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import {
  activeHistoryIdAtom,
  activeHistoryPrevIdAtom,
  diffCountsAtom,
  highlightChangesAtom,
  historyAtoms,
} from "@/features/page-history/atoms/history-atoms";
import HistoryView from "@/features/page-history/components/history-view";
import { HistoryComparisonSelect } from "./history-comparison-select";
import { useCallback, useMemo, useRef } from "react";
import { IconCheck, IconChevronDown, IconChevronUp } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useHistorySession } from "../hooks/use-history-session";
import { HistoryListStatus } from "./history-list-status";
import { formattedDate } from "@/lib/time";
import {
  useDiffNavigation,
  useHistoryDelete,
  useHistoryRestore,
} from "@/features/page-history/hooks";
import classes from "./css/history-mobile.module.css";

interface Props {
  pageId: string;
  pageTitle?: string;
  readOnly?: boolean;
}

export default function HistoryModalMobile({
  pageId,
  pageTitle,
  readOnly,
}: Props) {
  const { t } = useTranslation();

  const [activeHistoryId, setActiveHistoryId] = useAtom(activeHistoryIdAtom);
  const setActiveHistoryPrevId = useSetAtom(activeHistoryPrevIdAtom);
  const [highlightChanges, setHighlightChanges] = useAtom(highlightChangesAtom);
  const diffCounts = useAtomValue(diffCountsAtom);
  const setHistoryModalOpen = useSetAtom(historyAtoms);

  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const dropdownViewportRef = useRef<HTMLDivElement>(null);

  const session = useHistorySession(pageId);
  const { items: historyItems } = session;
  const {
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    isFetchNextPageError,
  } = session.query;

  const selectData = useMemo(
    () =>
      historyItems.map((item) => {
        return {
          value: item.id,
          label: formattedDate(new Date(item.createdAt)),
          userName: item.lastUpdatedBy?.name,
        };
      }),
    [historyItems],
  );

  const { canRestore, ready, confirmRestore } = useHistoryRestore(
    session,
    readOnly,
  );
  const { canDelete, confirmDelete, isDeleting, retryId } =
    useHistoryDelete(session);
  const { currentChangeIndex, handlePrevChange, handleNextChange } =
    useDiffNavigation(scrollViewportRef);

  const handleDropdownScroll = useCallback(() => {
    const viewport = dropdownViewportRef.current;
    if (!viewport || !hasNextPage || isFetchNextPageError || isFetchingNextPage)
      return;

    const { scrollTop, scrollHeight, clientHeight } = viewport;
    const isNearBottom = scrollTop + clientHeight >= scrollHeight - 50;

    if (isNearBottom) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError]);

  const handleSelectVersion = useCallback(
    (value: string | null) => {
      if (!value) return;
      const index = historyItems.findIndex((item) => item.id === value);
      if (index >= 0) {
        setActiveHistoryId(value);
        setActiveHistoryPrevId(historyItems[index + 1]?.id ?? "");
      }
    },
    [historyItems, setActiveHistoryId, setActiveHistoryPrevId],
  );

  if (!historyItems.length) return <HistoryListStatus session={session} />;

  return (
    <Box className={classes.container}>
      <Box className={classes.selectorWrapper}>
        <HistoryComparisonSelect session={session} />
        <Select
          data-history-version={activeHistoryId}
          aria-label={t("Select version")}
          data={selectData}
          value={activeHistoryId}
          onChange={handleSelectVersion}
          placeholder={t("Select version")}
          checkIconPosition="right"
          maxDropdownHeight={300}
          renderOption={({ option, checked }) => (
            <Group justify="space-between" wrap="nowrap" w="100%">
              <div>
                <Text size="sm">{option.label}</Text>
                <Text size="xs" c="dimmed" lineClamp={1}>
                  {(option as { userName?: string }).userName}
                </Text>
              </div>
              {checked && <IconCheck size={16} />}
            </Group>
          )}
          comboboxProps={{ withinPortal: false }}
          scrollAreaProps={{
            viewportRef: dropdownViewportRef,
            onScrollPositionChange: handleDropdownScroll,
          }}
        />
      </Box>

      <ScrollArea
        className={classes.editorArea}
        viewportRef={scrollViewportRef}
        scrollbarSize={5}
      >
        <Box className={classes.editorContent}>
          {activeHistoryId && <HistoryView session={session} />}
        </Box>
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

      {!readOnly && (canRestore || canDelete) && (
        <Group className={classes.actionButtons} justify="flex-end" gap="sm">
          {canRestore && (
            <>
              <Button
                variant="default"
                onClick={() => setHistoryModalOpen(false)}
              >
                {t("Cancel")}
              </Button>
              <Button disabled={!ready || isDeleting} onClick={confirmRestore}>
                {t("Restore")}
              </Button>
            </>
          )}
          {canDelete && activeHistoryId && (
            <Button
              loading={isDeleting}
              color="red"
              variant="light"
              onClick={() => confirmDelete(activeHistoryId)}
            >
              {t("Delete version")}
            </Button>
          )}
        </Group>
      )}

      {session.previousId &&
        session.current.isSuccess &&
        session.comparison.isSuccess && (
          <Paper
            shadow="sm"
            radius="xl"
            px="md"
            py="xs"
            className={classes.floatingBar}
          >
            <Group gap="xs" justify="center">
              <Switch
                label={t("Highlight changes")}
                checked={highlightChanges}
                onChange={(e) => setHighlightChanges(e.currentTarget.checked)}
                size="sm"
                styles={{ label: { userSelect: "none" } }}
              />
              {highlightChanges && diffCounts && diffCounts.total > 0 && (
                <Group gap={4} wrap="nowrap">
                  <Text size="sm" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                    {t("history.changePosition", {
                      current: currentChangeIndex,
                      total: diffCounts.total,
                    })}
                  </Text>
                  <ActionIcon
                    variant="subtle"
                    size={32}
                    aria-label={t("history.previousChange")}
                    onClick={handlePrevChange}
                  >
                    <IconChevronUp size={16} />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    size={32}
                    aria-label={t("history.nextChange")}
                    onClick={handleNextChange}
                  >
                    <IconChevronDown size={16} />
                  </ActionIcon>
                </Group>
              )}
            </Group>
          </Paper>
        )}
    </Box>
  );
}
