import { useMediaQuery } from "@mantine/hooks";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Anchor,
  Button,
  Drawer,
  Group,
  Loader,
  Stack,
  Text,
} from "@mantine/core";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { usePageQuery } from "@/features/page/queries/page-query";
import DocumentFieldsPanel from "@/features/page/components/document-fields/document-fields-panel";
import PageEditor from "@/features/editor/page-editor";
import { TitleEditor } from "@/features/editor/title-editor";
import { IsolatedEditorScope } from "@/features/editor/isolated-editor-scope";
import { useAtom, useAtomValue } from "jotai";
import {
  pageEditorAtom,
  titleEditorAtom,
  pageEditorUnsyncedChangesAtom,
  yjsConnectionStatusAtom,
} from "@/features/editor/atoms/editor-atoms";
import { searchAndReplaceStateAtom } from "@/features/editor/components/search-and-replace/atoms/search-and-replace-state-atom";
import { historyAtoms } from "@/features/page-history/atoms/history-atoms";
import { showCommentPopupAtom } from "@/features/comment/atoms/comment-atom";
import { asideStateAtom } from "@/components/layouts/global/hooks/atoms/sidebar-atom";
import { PageStateSegmentedControl } from "@/features/user/components/page-state-pref";
import { useSpaceQuery } from "@/features/space/queries/space-query";
import { currentUserAtom } from "@/features/user/atoms/current-user-atom";
import { resolveHeadingNumberingEnabled } from "@/features/page/utils/heading-numbering";
import { EmptyState } from "@/components/ui/empty-state";
import HistoryModal from "@/features/page-history/components/history-modal";
import { IconFileOff } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type { DatabaseViewState } from "@docmost/api-contract";
import { getDatabaseRows } from "../services/database-service";
import { useDatabaseRowContextQuery } from "../queries/database-table-query";

type RecordScope = {
  databaseId: string;
  viewState: DatabaseViewState;
  viewId?: string;
  groupKey?: string;
  adjacent?: (string | undefined)[];
};

const Comments = lazy(
  () => import("@/features/comment/components/page-comment-section"),
);

type RecordDrawerProps = {
  pageId: string | null;
  scope: RecordScope;
  spaceSlug: string;
  isEditable: boolean;
  onNavigate: (pageId: string, direction: -1 | 1) => void;
  onClose: () => void;
};

export function DatabaseRecordDrawer(props: RecordDrawerProps) {
  const [propertiesOpened, setPropertiesOpened] = useState(true);
  const [params] = useSearchParams();
  const location = useLocation();
  const findProperty = params.get("findProperty");
  useEffect(() => {
    if (!props.pageId) setPropertiesOpened(true);
    else if (findProperty && /^[0-9a-f-]{36}$/i.test(findProperty))
      setPropertiesOpened(true);
  }, [props.pageId, findProperty, location.key]);
  useEffect(() => {
    if (!props.pageId || !propertiesOpened) return;
    const frame = requestAnimationFrame(() =>
      document.dispatchEvent(
        new CustomEvent("docmost:reveal-search-property", {
          detail: { pageId: props.pageId },
        }),
      ),
    );
    return () => cancelAnimationFrame(frame);
  }, [props.pageId, propertiesOpened, findProperty, location.key]);
  return props.pageId ? (
    <IsolatedEditorScope key={props.pageId}>
      <ScopedRecordDrawer
        {...props}
        propertiesOpened={propertiesOpened}
        onToggleProperties={() => setPropertiesOpened((opened) => !opened)}
      />
    </IsolatedEditorScope>
  ) : null;
}

function ScopedRecordDrawer({
  pageId,
  scope,
  spaceSlug,
  isEditable,
  onNavigate,
  onClose,
  propertiesOpened,
  onToggleProperties,
}: RecordDrawerProps & {
  propertiesOpened: boolean;
  onToggleProperties: () => void;
}) {
  const { t } = useTranslation();
  const mobile = useMediaQuery("(max-width: 767px)");
  const { data: drawerPage } = usePageQuery({ pageId: pageId ?? undefined });
  const content = useRef<HTMLDivElement>(null);
  const editor = useAtomValue(pageEditorAtom);
  const [find, setFind] = useAtom(searchAndReplaceStateAtom);
  const history = useAtomValue(historyAtoms);
  const commentPopup = useAtomValue(showCommentPopupAtom);
  return (
    <Drawer
      opened={Boolean(pageId)}
      onClose={onClose}
      position="right"
      size={mobile ? "100%" : "min(640px, 56vw)"}
      withOverlay={!!mobile}
      lockScroll={!!mobile}
      trapFocus={!!mobile}
      returnFocus={false}
      transitionProps={{ duration: 140 }}
      styles={{
        inner: { pointerEvents: mobile ? "auto" : "none" },
        content: {
          pointerEvents: "auto",
          height: "100dvh",
          maxHeight: "100dvh",
          borderLeft: "1px solid var(--mantine-color-default-border)",
        },
        header: {
          position: "absolute",
          right: 8,
          top: 6,
          padding: 0,
          minHeight: 32,
          zIndex: 2,
        },
        title: {
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clipPath: "inset(50%)",
        },
        body: {
          paddingTop: 8,
          paddingInline: mobile ? 12 : 20,
          paddingBottom: "max(16px,env(safe-area-inset-bottom))",
        },
      }}
      title={
        <Text
          component="span"
          fw={600}
          lineClamp={2}
          title={drawerPage?.title || t("dbBoard.record")}
        >
          {drawerPage?.title || t("dbBoard.record")}
        </Text>
      }
      closeButtonProps={{ "aria-label": t("Close") }}
      closeOnEscape={false}
      closeOnClickOutside={false}
    >
      <div
        ref={content}
        onKeyDown={(event) => {
          if (!content.current?.contains(event.target as Node)) return;
          if (
            !event.defaultPrevented &&
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "f" &&
            editor
          ) {
            event.preventDefault();
            event.stopPropagation();
            document.dispatchEvent(
              new CustomEvent("openFindDialogFromEditor", {
                detail: { editor },
              }),
            );
          } else if (event.key === "Escape" && !event.defaultPrevented) {
            if (find.isOpen) {
              event.preventDefault();
              event.stopPropagation();
              setFind({ isOpen: false });
            } else if (
              !history &&
              !commentPopup &&
              !(event.target as Element).closest(
                'input,textarea,[contenteditable="true"]',
              ) &&
              !Array.from(
                document.querySelectorAll(
                  '#slash-command, #emoji-command, [role="menu"]',
                ),
              ).some((element) => element.getClientRects().length > 0)
            )
              onClose();
          }
        }}
      >
        {pageId && (
          <Record
            key={pageId}
            pageId={pageId}
            scope={scope}
            spaceSlug={spaceSlug}
            isEditable={isEditable}
            onNavigate={onNavigate}
            propertiesOpened={propertiesOpened}
            onToggleProperties={onToggleProperties}
          />
        )}
      </div>
    </Drawer>
  );
}

function Record({
  pageId,
  scope,
  spaceSlug,
  isEditable,
  onNavigate,
  propertiesOpened,
  onToggleProperties,
}: {
  pageId: string;
  scope: RecordScope;
  spaceSlug: string;
  isEditable: boolean;
  onNavigate: (id: string, direction: -1 | 1) => void;
  propertiesOpened: boolean;
  onToggleProperties: () => void;
}) {
  const { t } = useTranslation();
  const pageQuery = usePageQuery({ pageId });
  const { data: page } = pageQuery;
  const [retrying, setRetrying] = useState(false);
  const { data: space } = useSpaceQuery(page?.spaceId);
  const user = useAtomValue(currentUserAtom);
  const context = useDatabaseRowContextQuery(pageId);
  const state = JSON.stringify(scope.viewState);
  const neighbors = useQuery({
    queryKey: [
      "database",
      scope.databaseId,
      "neighbors",
      pageId,
      state,
      scope.viewId,
      scope.groupKey,
    ],
    queryFn: async () => {
      const params = {
        viewState: state,
        viewId: scope.viewId,
        groupKey: scope.groupKey,
        limit: 1,
        neighborOf: pageId,
      };
      const values = await Promise.all(
        (["previous", "next"] as const).map((neighborDirection) =>
          getDatabaseRows(scope.databaseId, { ...params, neighborDirection }),
        ),
      );
      return values.map(
        (response) =>
          (Array.isArray(response) ? response : response.items)[0]?.pageId,
      );
    },
  });
  const adjacent = scope.adjacent ?? neighbors.data;
  const [, setHistory] = useAtom(historyAtoms);
  const editor = useAtomValue(pageEditorAtom);
  const titleEditor = useAtomValue(titleEditorAtom);
  const unsynced = useAtomValue(pageEditorUnsyncedChangesAtom);
  const connection = useAtomValue(yjsConnectionStatusAtom);
  const aside = useAtomValue(asideStateAtom);
  const comments = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (aside.isAsideOpen && aside.tab === "comments")
      comments.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [aside]);
  const missingPage = !page || pageQuery.isError;
  const missingContext =
    context.isError || context.data?.database.id !== scope.databaseId;
  const recovered = useRef(false);
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (retrying || !recovered.current || missingPage || missingContext) return;
    recovered.current = false;
    actions.current?.focus({ preventScroll: true });
  }, [retrying, missingPage, missingContext]);

  if (!retrying && (pageQuery.isPending || context.isPending))
    return <Loader aria-label={t("Loading...")} />;
  if (missingPage || missingContext || retrying) {
    const denied = [pageQuery.error, context.error].some((error) =>
      [403, 401].includes(
        (error as { response?: { status?: number } })?.response?.status,
      ),
    );
    return (
      <EmptyState
        icon={IconFileOff}
        title={
          denied
            ? t("Action is not allowed")
            : [
                missingPage && t("Failed to load page. An error occurred."),
                missingContext && t("database.editor.contextFailed"),
              ]
                .filter(Boolean)
                .join(" ")
        }
        action={
          !denied && (
            <Button
              loading={retrying}
              disabled={pageQuery.isFetching || context.isFetching}
              onClick={async () => {
                recovered.current = true;
                setRetrying(true);
                try {
                  await Promise.allSettled([
                    missingPage && pageQuery.refetch({ cancelRefetch: false }),
                    missingContext && context.refetch({ cancelRefetch: false }),
                  ]);
                } finally {
                  setRetrying(false);
                }
              }}
            >
              {t("Retry")}
            </Button>
          )
        }
      />
    );
  }
  const canWrite = isEditable && page.access?.capabilities?.canWrite === true;
  return (
    <Stack gap="xs">
      <Group ref={actions} tabIndex={-1} gap={4} pr={38}>
        <Group gap={4}>
          <Button
            size="compact-sm"
            variant="default"
            disabled={!adjacent?.[0]}
            onClick={() => onNavigate(adjacent![0]!, -1)}
          >
            {t("dbBoard.previous")}
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            disabled={!adjacent?.[1]}
            onClick={() => onNavigate(adjacent![1]!, 1)}
          >
            {t("Next")}
          </Button>
        </Group>
        <Anchor component={Link} to={`/s/${spaceSlug}/p/${page.slugId}`}>
          {t("dbBoard.openPage")}
        </Anchor>
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={() => setHistory(true)}
        >
          {t("Page history")}
        </Button>
        <Button
          variant="subtle"
          size="compact-sm"
          disabled={!editor}
          onClick={() =>
            document.dispatchEvent(
              new CustomEvent("openFindDialogFromEditor", {
                detail: { editor },
              }),
            )
          }
        >
          {t("Find")}
        </Button>
        {canWrite && <PageStateSegmentedControl pageId={page.id} size="xs" />}
      </Group>
      {connection === "disconnected" ? (
        <Text role="status" c="orange" size="sm">
          {t("Real-time editor connection lost. Retrying...")}
        </Text>
      ) : (
        unsynced > 0 && (
          <Text role="status" c="dimmed" size="sm">
            {t("Saving...")}
          </Text>
        )
      )}
      {neighbors.isError && (
        <Button variant="subtle" onClick={() => void neighbors.refetch()}>
          {t("Retry")}
        </Button>
      )}
      <TitleEditor
        title={page.title ?? ""}
        pageId={page.id}
        slugId={page.slugId}
        spaceSlug={spaceSlug}
        editable={canWrite}
        syncUrl={false}
      />
      <Button
        size="compact-sm"
        variant="subtle"
        color="gray"
        style={{ alignSelf: "flex-start" }}
        onClick={onToggleProperties}
        aria-expanded={propertiesOpened}
        aria-controls={`record-properties-${page.id}`}
      >
        {t(
          propertiesOpened
            ? "dbBoard.hideProperties"
            : "dbBoard.showProperties",
        )}
      </Button>
      <div hidden={!propertiesOpened} id={`record-properties-${page.id}`}>
        <DocumentFieldsPanel page={page} readOnly={!canWrite} compact />
      </div>
      <PageEditor
        pageId={page.id}
        content={page.content}
        editable={canWrite}
        cacheSlugId={page.slugId}
        spaceId={page.spaceId}
        showBottomSpacer={false}
        allowTemplateApplication={false}
        dictionaryEnabled={space?.settings?.dictionary?.enabled === true}
        tagSettings={space?.settings?.tags}
        canCreateInlineComments={canWrite}
        canManageDictionary={canWrite}
        headingNumberingEnabled={resolveHeadingNumberingEnabled({
          pageId,
          preferences: user?.user.settings?.preferences,
          spaceSettings: space?.settings,
        })}
        spaceHeadingNumberingEnabled={
          space?.settings?.headingNumbering?.enabled === true
        }
      />
      <div ref={comments}>
        <Suspense fallback={<Loader />}>
          <Comments pageId={page.id} readOnly={!canWrite} />
        </Suspense>
      </div>
      <HistoryModal
        pageId={page.id}
        pageTitle={page.title ?? ""}
        readOnly={!canWrite || !editor || !titleEditor}
      />
    </Stack>
  );
}
