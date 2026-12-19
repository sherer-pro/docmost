import { Button, Container, Group, Loader, Stack, Text } from "@mantine/core";
import { lazy, Suspense, useCallback, useEffect, useMemo } from "react";
import { Helmet } from "react-helmet-async";
import { useTranslation } from "react-i18next";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { databaseAiContextAtom } from "@/features/database/atoms/database-ai-context-atom";
import { buildDatabaseUrl } from "@/features/page/page.utils.ts";
import { DatabaseTableView } from "@/features/database/components/database-table-view";
import { DatabaseDescriptionEditor } from "@/features/database/components/editors/database-description-editor.tsx";
import { DatabaseTitleEditor } from "@/features/database/components/editors/database-title-editor.tsx";
import DatabaseHeader from "@/features/database/components/header/database-header.tsx";
import HistoryModal from "@/features/page-history/components/history-modal.tsx";
import DocumentFieldsPanel from "@/features/page/components/document-fields/document-fields-panel.tsx";
import { useDatabaseTitle } from "@/features/database/hooks/use-database-title";
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from "@/features/space/permissions/permissions.type.ts";
import { useSpaceAbility } from "@/features/space/permissions/use-space-ability.ts";
import { useGetSpaceBySlugQuery } from "@/features/space/queries/space-query.ts";
import { currentUserAtom } from "@/features/user/atoms/current-user-atom.ts";
import { PageEditMode } from "@/features/user/types/user.types.ts";
import { resolvePageEditMode } from "@/features/user/utils/page-edit-mode.ts";
import { useDeferredCanonicalTitleUrlSync } from "@/features/editor/utils/canonical-title-url-sync.ts";
import { getAppName } from "@/lib/config.ts";
import { useAtomValue } from "jotai";
import { asideStateAtom } from "@/components/layouts/global/hooks/atoms/sidebar-atom.ts";
import { useSetAtom } from "jotai";
import classes from "./database-page.module.css";
import { useDatabasePageContext } from "@/features/database/hooks/use-database-page-context.ts";
import { resolvePageFullWidth } from "@/features/user/utils/page-width.ts";
import { resolveHeadingNumberingEnabled } from "@/features/page/utils/heading-numbering";
import { pageEditorAtom } from "@/features/editor/atoms/editor-atoms.ts";
import { PageReadingTime } from "@/features/page/components/reading-time/page-reading-time.tsx";
import { DeferredAiDocumentContextSync } from "@/features/ai/components/deferred-ai-document-context-sync";
import { useCommentDeepLink } from "@/features/comment/hooks/use-comment-deep-link";

const LazyPageCommentSection = lazy(
  () => import("@/features/comment/components/page-comment-section"),
);
const DatabaseRecordDrawer = lazy(() =>
  import("@/features/database/components/database-record-drawer").then(
    (module) => ({ default: module.DatabaseRecordDrawer }),
  ),
);

export default function DatabasePage() {
  const context = useDatabasePageContext();
  return <DatabaseDocument key={context.databaseId} context={context} />;
}

function DatabaseDocument({
  context,
}: {
  context: ReturnType<typeof useDatabasePageContext>;
}) {
  const { t } = useTranslation();
  const { spaceSlug } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const recordPageId = searchParams.get("record");
  const databaseContexts = useAtomValue(databaseAiContextAtom);
  const setAsideState = useSetAtom(asideStateAtom);
  const asideState = useAtomValue(asideStateAtom);
  const {
    databaseId,
    databasePageId,
    pageByRoute: databasePage,
    database,
  } = context;
  useCommentDeepLink(databasePageId ?? undefined);
  const { data: space } = useGetSpaceBySlugQuery(spaceSlug);
  const currentUser = useAtomValue(currentUserAtom);
  const pageEditor = useAtomValue(pageEditorAtom);

  const spaceRules = space?.membership?.permissions;
  const spaceAbility = useSpaceAbility(spaceRules);

  const readOnly = spaceAbility.cannot(
    SpaceCaslAction.Manage,
    SpaceCaslSubject.Page,
  );

  const userPageEditMode = resolvePageEditMode({
    pageId: databasePageId,
    preferences: currentUser?.user?.settings?.preferences,
  });

  /**
   * Width mode precedence for a database page mirrors a regular page:
   * 1) user page-level override;
   * 2) user default preference;
   * 3) safe fallback to `false`.
   */
  const resolvedFullWidth = resolvePageFullWidth({
    pageId: databasePageId,
    preferences: currentUser?.user?.settings?.preferences,
  });

  const isEditable = !readOnly && userPageEditMode === PageEditMode.Edit;
  const recordScope = databaseId ? databaseContexts[databaseId] : undefined;
  const showRecord = (pageId?: string) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (pageId) next.set("record", pageId);
        else next.delete("record");
        return next;
      },
      { flushSync: true, preventScrollReset: true },
    );
  const fixedToolbarEnabled = Boolean(
    isEditable && currentUser?.user?.settings?.preferences?.fixedToolbar,
  );
  const headingNumberingEnabled = resolveHeadingNumberingEnabled({
    pageId: databasePageId,
    preferences: currentUser?.user?.settings?.preferences,
    spaceSettings: space?.settings,
  });
  const isCommentsAsideOpen =
    asideState.tab === "comments" && asideState.isAsideOpen;

  useEffect(() => {
    const shouldOpenCommentsAside = Boolean(
      (location.state as { openCommentsAside?: boolean } | null)
        ?.openCommentsAside,
    );

    if (!databasePageId || !shouldOpenCommentsAside) {
      return;
    }

    setAsideState({ tab: "comments", isAsideOpen: true });
    navigate(location.pathname, { replace: true, state: null });
  }, [
    databasePageId,
    location.pathname,
    location.state,
    navigate,
    setAsideState,
  ]);

  const { onTitleFocusChange, syncCanonicalUrl } =
    useDeferredCanonicalTitleUrlSync(
      useCallback(
        (nextUrl: string) => {
          navigate(nextUrl, { replace: true });
        },
        [navigate],
      ),
    );

  const title = useDatabaseTitle(database, (updated) => {
    if (!spaceSlug || !updated.pageSlugId) return;
    const path = buildDatabaseUrl(spaceSlug, updated.pageSlugId, updated.name);
    syncCanonicalUrl({
      currentUrl: `${location.pathname}${location.search}${location.hash}`,
      nextUrl: `${path}${location.search}${location.hash}`,
    });
  });
  const draftName = title.value;
  const databaseDisplayName = useMemo(() => {
    const normalizedDraft = draftName.trim();
    if (normalizedDraft) {
      return normalizedDraft;
    }

    return database?.name?.trim() || t("database.editor.untitled");
  }, [database?.name, draftName, t]);
  const resolvedSpaceId = database?.spaceId ?? space?.id;

  if (!databaseId || !spaceSlug) {
    return null;
  }

  return (
    <>
      {recordPageId && recordScope && (
        <Suspense fallback={<Loader aria-label={t("Loading...")} />}>
          <DatabaseRecordDrawer
            pageId={recordPageId}
            scope={recordScope}
            spaceSlug={spaceSlug}
            isEditable={!readOnly}
            onNavigate={showRecord}
            onClose={() => showRecord()}
          />
        </Suspense>
      )}
      {databasePageId && resolvedSpaceId && (
        <DeferredAiDocumentContextSync
          databaseId={databaseId}
          pageId={databasePageId}
          spaceId={resolvedSpaceId}
          spaceSlug={spaceSlug}
          title={databaseDisplayName}
          canWrite={!readOnly}
        />
      )}
      <Helmet>
        <title>
          {databaseDisplayName} - {getAppName()}
        </title>
      </Helmet>

      <DatabaseHeader
        databaseId={databaseId}
        databasePageId={databasePageId}
        spaceSlug={spaceSlug}
        readOnly={readOnly}
      />

      {database?.pageId && (
        <HistoryModal
          pageId={database.pageId}
          pageTitle={databaseDisplayName}
          readOnly={
            readOnly || databasePage?.access?.capabilities?.canWrite !== true
          }
          titlePending={title.pending ? title.isPending : undefined}
        />
      )}

      <Container
        fluid={resolvedFullWidth}
        size={!resolvedFullWidth ? "xl" : undefined}
        py="xl"
        pt={fixedToolbarEnabled ? 116 : 60}
      >
        <Stack gap="xs" mb="md">
          <div className={classes.titleEditorContainer}>
            <DatabaseTitleEditor
              databaseId={databaseId}
              value={draftName}
              editable={isEditable && !!database}
              onValueChange={title.change}
              onAutoSave={title.save}
              onFocusChange={onTitleFocusChange}
            />
            {title.status === "error" ? (
              <Group gap="xs" role="alert">
                <Text size="sm" c="red">
                  {draftName.trim()
                    ? t("database.editor.error")
                    : t("database.editor.nameRequired")}
                </Text>
                {draftName.trim() && (
                  <Button size="xs" variant="light" onClick={title.save}>
                    {t("Try again")}
                  </Button>
                )}
              </Group>
            ) : title.status === "saving" || title.status === "saved" ? (
              <Text size="xs" c="dimmed" role="status">
                {title.status === "saving"
                  ? t("database.editor.saving")
                  : t("database.editor.saved")}
              </Text>
            ) : null}
          </div>

          {databasePageId && (
            <PageReadingTime
              editor={pageEditor}
              enabled={space?.settings?.documentFields?.readingTime === true}
              pageId={databasePageId}
              className={classes.readingTimeContainer}
            />
          )}

          {databasePage && (
            <DocumentFieldsPanel page={databasePage} readOnly={readOnly} />
          )}

          {databasePageId && (
            <DatabaseDescriptionEditor
              key={databasePageId}
              pageId={databasePageId}
              content={databasePage?.content}
              editable={isEditable}
              cacheSlugId={databasePage?.slugId}
              spaceId={space?.id}
              dictionaryEnabled={space?.settings?.dictionary?.enabled === true}
              tagSettings={space?.settings?.tags}
              canCreateInlineComments={!readOnly}
              headingNumberingEnabled={headingNumberingEnabled}
              spaceHeadingNumberingEnabled={
                space?.settings?.headingNumbering?.enabled === true
              }
            />
          )}
        </Stack>

        {database?.spaceId && (
          <DatabaseTableView
            key={databaseId}
            databaseId={databaseId}
            spaceId={database.spaceId}
            spaceSlug={spaceSlug}
            isEditable={isEditable}
            dictionaryEnabled={space?.settings?.dictionary?.enabled === true}
            canManageDictionary={!readOnly}
          />
        )}

        {databasePageId && !isCommentsAsideOpen && (
          <Suspense fallback={null}>
            <LazyPageCommentSection pageId={databasePageId} />
          </Suspense>
        )}
      </Container>
    </>
  );
}
