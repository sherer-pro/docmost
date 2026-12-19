import { Button, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { HistorySession } from "../hooks/use-history-session";

export function HistoryListStatus({ session }: { session: HistorySession }) {
  const { t } = useTranslation();
  const { query, focusOnRetry } = session;
  return (
    <Stack p="md" role={query.isError ? "alert" : "status"} align="flex-start">
      <Text>
        {query.isFetching
          ? t("Loading...")
          : query.isError
            ? t("Error loading page history.")
            : t("No page history saved yet.")}
      </Text>
      {query.isError && (
        <Button
          loading={query.isFetching}
          onClick={() => {
            focusOnRetry.current = true;
            void query.refetch({ cancelRefetch: false });
          }}
        >
          {t("Try again")}
        </Button>
      )}
    </Stack>
  );
}
