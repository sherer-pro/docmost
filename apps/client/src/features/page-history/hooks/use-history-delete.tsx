import { useCallback, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import useUserRole from "@/hooks/use-user-role";
import {
  invalidateDeletedPageHistory,
  useDeletePageHistoryMutation,
} from "../queries/page-history-query";
import { getPageHistoryById } from "../services/page-history-service";
import type { HistorySession } from "./use-history-session";

export function useHistoryDelete({ pageId, items }: HistorySession) {
  const { t } = useTranslation();
  const { isAdmin } = useUserRole();
  const { mutateAsync, isPending } = useDeletePageHistoryMutation(pageId);
  const uncertain = useRef(new Set<string>());
  const [forbidden, setForbidden] = useState(false);
  const [retryId, setRetryId] = useState("");
  const busy = useRef(false);

  const handleDelete = useCallback(
    async (historyId: string) => {
      if (
        busy.current ||
        forbidden ||
        !items.some((item) => item.id === historyId)
      )
        return;
      busy.current = true;
      setRetryId("");
      try {
        if (uncertain.current.has(historyId)) {
          const version = await getPageHistoryById(historyId);
          if (version.id !== historyId || version.pageId !== pageId) {
            await invalidateDeletedPageHistory(pageId, historyId);
            return;
          }
        }
        await mutateAsync(historyId);
        notifications.show({ message: t("Version deleted successfully") });
      } catch (error) {
        const status = isAxiosError(error) ? error.response?.status : undefined;
        if (status === 404) {
          await invalidateDeletedPageHistory(pageId, historyId);
        } else if (status === 403 || status === 401) {
          setForbidden(true);
          notifications.show({
            color: "red",
            message: t("Action is not allowed"),
          });
        } else {
          uncertain.current.add(historyId);
          setRetryId(historyId);
        }
      } finally {
        busy.current = false;
      }
    },
    [items, mutateAsync, pageId, forbidden, t],
  );

  const confirmDelete = useCallback(
    (historyId: string) => {
      modals.openConfirmModal({
        title: t("Delete version"),
        children: (
          <Text size="sm">
            {t(
              "Are you sure you want to delete this version? This action is irreversible.",
            )}
          </Text>
        ),
        centered: true,
        labels: { confirm: t("Delete"), cancel: t("Cancel") },
        confirmProps: { color: "red" },
        onConfirm: () => handleDelete(historyId),
      });
    },
    [handleDelete, t],
  );

  return {
    canDelete: isAdmin && !forbidden,
    retryId,
    confirmDelete,
    isDeleting: isPending,
  };
}
