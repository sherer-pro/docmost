import { useAtomValue, useStore } from "jotai";
import { createContext, useContext, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { useParams } from "react-router-dom";
import {
  activeHistoryIdAtom,
  historyAtoms,
} from "@/features/page-history/atoms/history-atoms";
import type { HistorySession } from "./use-history-session";
import type { Editor } from "@tiptap/core";
import {
  pageEditorAtom,
  titleEditorAtom,
} from "@/features/editor/atoms/editor-atoms";
import { useSpaceAbility } from "@/features/space/permissions/use-space-ability";
import { useSpaceQuery } from "@/features/space/queries/space-query";
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from "@/features/space/permissions/permissions.type";

export interface Restore {
  pageId: string;
  body: Editor;
  title: Editor;
}

export const RestoreContext = createContext<{
  pending: boolean;
  applied: (value: Restore) => void;
}>({ pending: false, applied: () => {} });

export function useHistoryRestore(session: HistorySession, readOnly = false) {
  const { t } = useTranslation();
  const store = useStore();
  const body = useAtomValue(pageEditorAtom);
  const title = useAtomValue(titleEditorAtom);
  const { spaceSlug } = useParams();
  const { data: space } = useSpaceQuery(spaceSlug);
  const ability = useSpaceAbility(space?.membership?.permissions);
  const canRestore =
    !readOnly && ability.can(SpaceCaslAction.Manage, SpaceCaslSubject.Page);
  const { current, currentId, pageId } = session;
  const { pending, applied } = useContext(RestoreContext);
  const version = current.data;
  const ready = Boolean(
    canRestore &&
      !pending &&
      currentId &&
      current.isSuccess &&
      !current.isFetching &&
      version?.id === currentId &&
      version.pageId === pageId &&
      version.content &&
      title?.isEditable &&
      !title.isDestroyed &&
      body?.isEditable &&
      !body.isDestroyed,
  );
  const latest = useRef({ ready, version, pageId });
  latest.current = { ready, version, pageId };
  useEffect(
    () => () => {
      latest.current.ready = false;
    },
    [],
  );

  const confirmRestore = () => {
    if (!ready || !version || !title || !body) return;
    modals.openConfirmModal({
      title: t("Please confirm your action"),
      children: (
        <Text size="sm">
          {t(
            "Are you sure you want to restore this version? Any changes not versioned will be lost.",
          )}
        </Text>
      ),
      labels: { confirm: t("Confirm"), cancel: t("Cancel") },
      onConfirm: () => {
        if (
          !latest.current.ready ||
          latest.current.pageId !== pageId ||
          latest.current.version !== version ||
          store.get(activeHistoryIdAtom) !== currentId ||
          store.get(titleEditorAtom) !== title ||
          store.get(pageEditorAtom) !== body ||
          title.isDestroyed ||
          body.isDestroyed ||
          !title.isEditable ||
          !body.isEditable
        ) {
          notifications.show({
            color: "red",
            message: t("Error fetching page data."),
          });
          return;
        }

        try {
          // Parse both documents before touching either live editor. Titles are plain text.
          const doc = body.schema.nodeFromJSON(version.content);
          doc.check();
          const heading = title.schema.node(
            "heading",
            { level: 1 },
            version.title ? title.schema.text(version.title) : undefined,
          );
          const titleDoc = title.schema.node("doc", null, heading);
          body.commands.setContent(doc, { emitUpdate: true });
          title.commands.setContent(titleDoc, { emitUpdate: true });
          applied({ body, title, pageId });
          store.set(historyAtoms, false);
        } catch {
          notifications.show({
            color: "red",
            message: t("Error fetching page data."),
          });
        }
      },
    });
  };
  return { canRestore, ready, confirmRestore };
}
