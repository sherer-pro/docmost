import { Button, Group, Select } from "@mantine/core";
import { useAtom, useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import {
  activeHistoryIdAtom,
  activeHistoryPrevIdAtom,
} from "../atoms/history-atoms";
import type { HistorySession } from "../hooks/use-history-session";
import { formattedDate } from "@/lib/time";

export function HistoryComparisonSelect({
  session,
}: {
  session: HistorySession;
}) {
  const { t } = useTranslation();
  const current = useAtomValue(activeHistoryIdAtom);
  const [previous, setPrevious] = useAtom(activeHistoryPrevIdAtom);
  const { query, items } = session;
  if (items.length < 2 && !query.hasNextPage) return null;
  return (
    <Group p="xs" align="flex-end">
      <Select
        label={t("documentUpdates.compareWith")}
        value={previous || null}
        searchable
        data={items
          .filter((item) => item.id !== current)
          .map((item) => ({
            value: item.id,
            label: `${formattedDate(new Date(item.createdAt))} · ${item.lastUpdatedBy?.name ?? ""}`,
          }))}
        onChange={(id) => setPrevious(id ?? "")}
        clearable
        style={{ flex: 1, minWidth: 0 }}
      />
      {query.isFetchNextPageError && (
        <span role="alert">{t("Error loading page history.")}</span>
      )}
      {query.hasNextPage && (
        <Button
          variant="subtle"
          loading={query.isFetchingNextPage}
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage({ cancelRefetch: false })}
        >
          {query.isFetchNextPageError ? t("Try again") : t("Load more")}
        </Button>
      )}
    </Group>
  );
}
