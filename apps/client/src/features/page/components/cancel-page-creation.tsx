import { Button } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconArrowBackUp } from "@tabler/icons-react";
import type { Editor } from "@tiptap/react";
import { useAtomValue } from "jotai";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  activePageUsersAtom,
  pageEditorAtom,
  pageEditorUnsyncedChangesAtom,
  titleEditorAtom,
  yjsConnectionStatusAtom,
} from "@/features/editor/atoms/editor-atoms";
import { useDeletePageModal } from "@/features/page/hooks/use-delete-page-modal";
import { invalidateOnDeletePage } from "@/features/page/queries/page-query";
import { discardEmptyPage } from "@/features/page/services/page-service";
import { useQueryEmit } from "@/features/websocket/use-query-emit";
import classes from "@/features/editor/styles/editor.module.css";

interface Props {
  pageId: string;
  spaceId: string;
  userId: string;
  onConflict: () => void;
}

// The editor atoms can become available after the first render, before
// either editor has emitted a transaction.
function useEmptyEditor(editor: Editor | null) {
  const subscribe = useCallback(
    (notify: () => void) => {
      editor?.on("transaction", notify);
      return () => {
        editor?.off("transaction", notify);
      };
    },
    [editor],
  );
  return useSyncExternalStore(subscribe, () =>
    Boolean(editor && !editor.isDestroyed && editor.isEmpty),
  );
}

export function CancelPageCreation({
  pageId,
  spaceId,
  userId,
  onConflict,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const emit = useQueryEmit();
  const { openDeleteModal } = useDeletePageModal();
  const body = useAtomValue(pageEditorAtom);
  const title = useAtomValue(titleEditorAtom);
  const users = useAtomValue(activePageUsersAtom);
  const unsynced = useAtomValue(pageEditorUnsyncedChangesAtom);
  const status = useAtomValue(yjsConnectionStatusAtom);
  const [pending, setPending] = useState(false);
  const [changed, setChanged] = useState(false);
  const blankTitle = useEmptyEditor(title);
  const blankBody = useEmptyEditor(body);
  const canDiscard = Boolean(
    !changed &&
      blankTitle &&
      blankBody &&
      !unsynced &&
      status === "connected" &&
      !users.some((user) => user.id !== userId),
  );
  const allowed = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    allowed.current = canDiscard && !pending;
    return () => {
      allowed.current = false;
      mounted.current = false;
    };
  }, [canDiscard, pending]);

  const discard = async () => {
    if (!allowed.current || !title?.isEmpty || !body?.isEmpty) return;
    allowed.current = false;
    setPending(true);
    try {
      await discardEmptyPage(pageId);
      const node = invalidateOnDeletePage(pageId);
      if (node)
        emit({ operation: "deleteTreeNode", spaceId, payload: { node } });
      if (mounted.current) navigate(-1);
    } catch (error) {
      const conflict = error?.response?.status === 409;
      notifications.show({
        message: conflict ? t("page.noLongerEmpty") : t("page.cancelFailed"),
        color: conflict ? "blue" : "red",
      });
      if (mounted.current) {
        setChanged(conflict);
        setPending(false);
        if (conflict) onConflict();
      }
    }
  };

  if (!canDiscard && !pending) return null;
  return (
    <div className={classes.editorContentInset}>
      <Button
        variant="subtle"
        color="gray"
        data-testid="cancel-page-creation"
        loading={pending}
        leftSection={<IconArrowBackUp size={18} />}
        onClick={() => openDeleteModal({ onConfirm: discard })}
      >
        {t("page.cancelCreation")}
      </Button>
    </div>
  );
}
