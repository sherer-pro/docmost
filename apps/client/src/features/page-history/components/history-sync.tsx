import { RestoreContext, type Restore } from "../hooks/use-history-restore";
import { Button, Group, Paper, Portal, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getPageById } from "@/features/page/services/page-service";
import { PendingChangesGuard } from "@/features/page/components/pending-changes-guard";

export function HistorySync({
  children,
  titlePending,
}: {
  children: ReactNode;
  titlePending?: () => boolean;
}) {
  const { t } = useTranslation();
  const [restore, setRestore] = useState<Restore>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!restore) return;
    const { pageId, title, body } = restore;
    let cancelled = false;
    let checking = false;
    let checks = 0;
    let timer: ReturnType<typeof setTimeout>;
    const retry = () => {
      clearTimeout(timer);
      timer = setTimeout(check, 2000);
    };

    // A Yjs acknowledgement only covers delivery to collaboration. Wait for
    // the persisted title AND document, including edits made since applying.
    async function check() {
      if (checking || cancelled || !navigator.onLine) return;
      checking = true;
      try {
        const page = await getPageById({ pageId });
        if (cancelled || body.isDestroyed || title.isDestroyed) return;
        const content =
          typeof page.content === "string"
            ? JSON.parse(page.content)
            : page.content;
        if (
          page.id === pageId &&
          (page.title ?? "") === title.getText() &&
          body.schema.nodeFromJSON(content).eq(body.state.doc)
        ) {
          setRestore(undefined);
          notifications.show({ message: t("database.editor.saved") });
          return;
        }
      } catch {
        // Reads can race a reconnect. Never replay a version over newer input.
      } finally {
        checking = false;
      }
      if (cancelled) return;
      if (++checks >= 15) setFailed(true);
      else retry();
    }
    setFailed(false);
    retry();
    window.addEventListener("online", check);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("online", check);
    };
  }, [restore, attempt, t]);

  return (
    <RestoreContext.Provider
      value={{ pending: !!restore, applied: setRestore }}
    >
      {(restore || titlePending) && (
        <PendingChangesGuard
          isPending={() => !!restore || !!titlePending?.()}
        />
      )}
      {restore && (
        <Portal>
          <Paper
            withBorder
            shadow="sm"
            p="sm"
            pos="fixed"
            bottom="md"
            left="50%"
            w="max-content"
            maw="calc(100vw - 2rem)"
            style={{ transform: "translateX(-50%)", zIndex: 300 }}
          >
            <Group role={failed ? "alert" : "status"} justify="center">
              <Text size="sm">
                {failed
                  ? t("history.syncUnconfirmed")
                  : t("history.syncPending")}
              </Text>
              {failed && (
                <Button
                  variant="light"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  {t("Try again")}
                </Button>
              )}
            </Group>
          </Paper>
        </Portal>
      )}
      {children}
    </RestoreContext.Provider>
  );
}
