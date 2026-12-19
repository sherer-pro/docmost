import { Button, Group, Text } from "@mantine/core";
import type { HistorySession } from "../hooks/use-history-session";
import { HistoryEditor } from "@/features/page-history/components/history-editor";
import { useTranslation } from "react-i18next";
import { useSetAtom } from "jotai";
import { activeHistoryPrevIdAtom } from "../atoms/history-atoms";

function HistoryView({ session }: { session: HistorySession }) {
  const { t } = useTranslation();
  const clearComparison = useSetAtom(activeHistoryPrevIdAtom);
  const { current, comparison, previousId, pageId } = session;
  const { data } = current;
  if (current.isPending) return <Text role="status">{t("Loading...")}</Text>;
  if (
    current.isError ||
    data?.pageId !== pageId ||
    data.id !== session.currentId
  ) {
    return (
      <Group role="alert">
        {t("Error fetching page data.")}
        <Button
          loading={current.isFetching}
          onClick={() => void current.refetch()}
        >
          {t("Try again")}
        </Button>
      </Group>
    );
  }

  const unavailable =
    comparison.isError ||
    comparison.data?.pageId !== pageId ||
    comparison.data.id !== previousId;
  return (
    <div>
      {previousId &&
        (comparison.isPending ? (
          <Text role="status">{t("Loading...")}</Text>
        ) : (
          unavailable && (
            <Group role="alert">
              {t("documentUpdates.compareWith")} ·{" "}
              {t("Error fetching page data.")}
              <Button
                loading={comparison.isFetching}
                onClick={() => void comparison.refetch()}
              >
                {t("Try again")}
              </Button>
              <Button variant="default" onClick={() => clearComparison("")}>
                {t("Cancel")}
              </Button>
            </Group>
          )
        ))}
      <HistoryEditor
        historyItem={data}
        content={data.content}
        title={data.title}
        previousContent={
          previousId && !unavailable ? comparison.data?.content : undefined
        }
      />
    </div>
  );
}

export default HistoryView;
