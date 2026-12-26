import { Group, Menu, Text, Tooltip } from "@mantine/core";
import classes from "./page-header-menu.module.css";
import {
  IconArrowsExchange,
  IconDatabase,
  IconDots,
  IconInfoCircle,
  IconList,
  IconMessage,
  IconTrash,
  IconWifiOff,
  IconSparkles,
  IconTemplate,
  IconPresentation,
} from "@tabler/icons-react";
import React, { useEffect, useRef, useState } from "react";
import useToggleAside from "@/hooks/use-toggle-aside.tsx";
import { useAtom, useAtomValue } from "jotai";
import { userAtom } from "@/features/user/atoms/current-user-atom.ts";
import { CustomAvatar } from "@/components/ui/custom-avatar.tsx";
import {
  historyAtoms,
  historyTriggerAtom,
} from "@/features/page-history/atoms/history-atoms.ts";
import { useDisclosure, useHotkeys, useMediaQuery } from "@mantine/hooks";
import { useClipboard } from "@/hooks/use-clipboard";
import { useNavigate, useParams } from "react-router-dom";
import {
  useConvertPageToDatabaseMutation,
  usePageQuery,
} from "@/features/page/queries/page-query.ts";
import { useConvertDatabaseToPageMutation } from "@/features/database/queries/database-query.ts";
import { useDocumentConversionActions } from "@/features/page/hooks/use-document-conversion-actions.ts";
import { buildDatabaseUrl, buildPageUrl } from "@/features/page/page.utils.ts";
import {
  copyPageMarkdownWithComments,
  duplicatePage,
  getPageById,
} from "@/features/page/services/page-service.ts";
import { notifications } from "@mantine/notifications";
import { modals } from "@mantine/modals";
import { getAppUrl } from "@/lib/config.ts";
import { extractPageSlugId } from "@/lib";
import { treeApiAtom } from "@/features/page/tree/atoms/tree-api-atom.ts";
import { useDeletePageModal } from "@/features/page/hooks/use-delete-page-modal.tsx";
import { Trans, useTranslation } from "react-i18next";
import ExportModal from "@/components/common/export-modal";
import {
  activePageUsersAtom,
  pageEditorAtom,
  yjsConnectionStatusAtom,
} from "@/features/editor/atoms/editor-atoms.ts";
import { formattedDate } from "@/lib/time.ts";
import { PageStateSegmentedControl } from "@/features/user/components/page-state-pref.tsx";
import MovePageModal from "@/features/page/components/move-page-modal.tsx";
import { useTimeAgo } from "@/hooks/use-time-ago.tsx";
import ShareModal from "@/features/share/components/share-modal.tsx";
import { DocumentCommonActionItems } from "@/features/common/header/document-common-action-items.tsx";
import PageAccessModal from "@/features/page/components/page-access-modal.tsx";
import { canOpenPageAccessModal } from "@/features/page/utils/page-access-ui.ts";
import { resolvePageFullWidth } from "@/features/user/utils/page-width.ts";
import FavoriteButton from "@/features/favorite/components/favorite-button";
import PageDetailsModal from "@/features/page/components/page-details-modal";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon.tsx";
import { useSpaceQuery } from "@/features/space/queries/space-query";
import {
  resolveHeadingNumberingEnabled,
  resolveSpaceHeadingNumberingEnabled,
} from "@/features/page/utils/heading-numbering";
import { getEditorMarkdown } from "@/features/editor/utils/editor-markdown";
import CopyPageModal from "@/features/page/components/copy-page-modal.tsx";
import { PageOperationMenuItems } from "@/features/page/components/page-operation-menu-items.tsx";
import {
  invalidatePageEntity,
  invalidateSidebarTree,
} from "@/features/page/queries/cache-invalidation.ts";
import { queryClient } from "@/lib/query-client.ts";
import { canExportDocument } from "@/features/space/permissions/export-access.ts";
import { useAiAssistantIdentity } from "@/features/ai/hooks/use-ai-assistant-identity.ts";
import { usePageTemplateCapabilitiesQuery } from "@/features/page-template/queries/page-template-query";
import { usePageTemplateProvenanceQuery } from "@/features/page/queries/page-details-query";
import {
  useMenuModalHandoff,
  type MenuModalHandoff,
} from "@/components/common/use-menu-modal-handoff";

interface PageHeaderMenuProps {
  compact?: boolean;
  readOnly?: boolean;
  canMoveDeleteShare?: boolean;
}
export default function PageHeaderMenu({
  compact,
  readOnly,
  canMoveDeleteShare,
}: PageHeaderMenuProps) {
  const { t } = useTranslation();
  const toggleAside = useToggleAside();
  const { pageSlug } = useParams();
  const { data: page } = usePageQuery({
    pageId: extractPageSlugId(pageSlug),
  });
  const assistantIdentity = useAiAssistantIdentity(page?.spaceId, page?.id);
  const isMobileViewport =
    Boolean(useMediaQuery("(max-width: 48em)")) || compact === true;
  const detailsTriggerRef = useRef<HTMLButtonElement>(null);
  const menuHandoff = useMenuModalHandoff<"details" | "export">(
    page?.id,
    (modal) => (modal === "details" ? detailsTriggerRef.current : null),
  );
  const pageCapabilities = page?.access?.capabilities;
  const canWritePage = !readOnly && (pageCapabilities?.canWrite ?? true);
  const canMoveDeleteSharePage =
    pageCapabilities?.canMoveDeleteShare ?? canMoveDeleteShare ?? !readOnly;
  const isReadOnly = !canWritePage;
  const [
    accessModalOpened,
    { open: openAccessModal, close: closeAccessModal },
  ] = useDisclosure(false);
  const canOpenAccessModal = canOpenPageAccessModal({
    pageId: page?.id,
    canManageAccess: page?.access?.capabilities?.canManageAccess,
  });

  useHotkeys([
    [
      "mod+F",
      () => {
        const event = new CustomEvent("openFindDialogFromEditor", {});
        document.dispatchEvent(event);
      },
    ],
    [
      "Escape",
      () => {
        const event = new CustomEvent("closeFindDialogFromEditor", {});
        document.dispatchEvent(event);
      },
      { preventDefault: false },
    ],
  ]);

  return (
    <>
      <ConnectionWarning />

      <ActivePageUsers />

      {!isReadOnly && (
        <PageStateSegmentedControl
          size="xs"
          pageId={page?.id}
          compact={isMobileViewport}
        />
      )}

      {!isReadOnly && (
        <Tooltip
          label={assistantIdentity.text("openPanel")}
          openDelay={250}
          withArrow
        >
          <AccessibleActionIcon
            label={assistantIdentity.text("openPanel")}
            tooltip={false}
            variant="subtle"
            color="dark"
            data-page-header-action="ai"
            onClick={() => toggleAside("ai")}
          >
            <IconSparkles size={20} stroke={2} />
          </AccessibleActionIcon>
        </Tooltip>
      )}

      <Tooltip label={t("Table of contents")} openDelay={250} withArrow>
        <AccessibleActionIcon
          label={t("Table of contents")}
          tooltip={false}
          variant="subtle"
          color="dark"
          data-page-header-action="toc"
          onClick={() => toggleAside("toc")}
        >
          <IconList size={20} stroke={2} />
        </AccessibleActionIcon>
      </Tooltip>

      <Tooltip label={t("Comments")} openDelay={250} withArrow>
        <AccessibleActionIcon
          label={t("Comments")}
          tooltip={false}
          variant="subtle"
          color="dark"
          data-page-header-action="comments"
          onClick={() => toggleAside("comments")}
        >
          <IconMessage size={20} stroke={2} />
        </AccessibleActionIcon>
      </Tooltip>

      {!isMobileViewport && <PageFavoriteAction readOnly={isReadOnly} />}

      <ShareModal
        readOnly={!canMoveDeleteSharePage}
        onManageAccess={canOpenAccessModal ? openAccessModal : undefined}
      />

      {!isMobileViewport && page?.id && (
        <Tooltip label={t("Page details")} openDelay={250} withArrow>
          <AccessibleActionIcon
            ref={detailsTriggerRef}
            label={t("Page details")}
            tooltip={false}
            variant="subtle"
            color="dark"
            data-page-header-action="details"
            onClick={() => menuHandoff.openModal("details")}
          >
            <IconInfoCircle size={20} stroke={2} />
          </AccessibleActionIcon>
        </Tooltip>
      )}

      <PageActionMenu
        readOnly={isReadOnly}
        canMoveDeleteShare={canMoveDeleteSharePage}
        mobile={isMobileViewport}
        handoff={menuHandoff}
        onOpenAccess={canOpenAccessModal ? openAccessModal : undefined}
      />
      {page?.id && (
        <PageAccessModal
          pageId={page.id}
          open={accessModalOpened}
          onClose={closeAccessModal}
        />
      )}

      {page?.id && (
        <PageDetailsModal
          pageId={page.id}
          page={page}
          readOnly={isReadOnly}
          {...menuHandoff.getModalProps("details")}
        />
      )}
    </>
  );
}

function PageFavoriteAction({
  readOnly,
  presentation = "action-icon",
}: PageHeaderMenuProps & {
  presentation?: "action-icon" | "menu-item";
}) {
  const { pageSlug } = useParams();
  const { data: page } = usePageQuery({
    pageId: extractPageSlugId(pageSlug),
  });

  if (readOnly || !page?.id) {
    return null;
  }

  return (
    <FavoriteButton
      type="page"
      id={page.id}
      spaceId={page.spaceId}
      presentation={presentation}
    />
  );
}

export function ActivePageUsers() {
  const { t } = useTranslation();
  const activePageUsers = useAtomValue(activePageUsersAtom);

  if (!activePageUsers.length) return null;

  return (
    <Group
      gap={6}
      wrap="nowrap"
      className={classes.activeUsers}
      aria-label={t("Active page users")}
    >
      {activePageUsers.map((user) => (
        <Tooltip key={user.id} label={user.name} withArrow openDelay={250}>
          <CustomAvatar
            avatarUrl={user.avatarUrl}
            name={user.name}
            size={26}
            radius="xl"
          />
        </Tooltip>
      ))}
    </Group>
  );
}

interface PageActionMenuProps {
  readOnly?: boolean;
  canMoveDeleteShare?: boolean;
  mobile?: boolean;
  handoff: MenuModalHandoff<"details" | "export">;
  onOpenAccess?: () => void;
}
const PresentationModal = React.lazy(
  () => import("@/features/editor/components/presentation/presentation-modal"),
);

function PageActionMenu({
  readOnly,
  canMoveDeleteShare,
  mobile = false,
  handoff,
  onOpenAccess,
}: PageActionMenuProps) {
  const { t } = useTranslation();
  const [, setHistoryModalOpen] = useAtom(historyAtoms);
  const [, setHistoryTrigger] = useAtom(historyTriggerAtom);
  const clipboard = useClipboard({ timeout: 500 });
  const { pageSlug, spaceSlug } = useParams();
  const { data: page } = usePageQuery({
    pageId: extractPageSlugId(pageSlug),
  });
  const templateCapabilitiesQuery = usePageTemplateCapabilitiesQuery(
    page?.spaceId,
  );
  const templateCapabilities = templateCapabilitiesQuery.data;
  const templateCapabilitiesAvailable =
    templateCapabilitiesQuery.isSuccess && !templateCapabilitiesQuery.isError;
  const templateProvenanceQuery = usePageTemplateProvenanceQuery(page?.id);
  const templateProvenance = templateProvenanceQuery.data;
  const { openDeleteModal } = useDeletePageModal();
  const [tree] = useAtom(treeApiAtom);
  const [
    movePageModalOpened,
    { open: openMovePageModal, close: closeMoveSpaceModal },
  ] = useDisclosure(false);
  const [
    copyPageModalOpened,
    { open: openCopyPageModal, close: closeCopySpaceModal },
  ] = useDisclosure(false);
  const [pageEditor] = useAtom(pageEditorAtom);
  const [presentation, setPresentation] = useState<{
    content: any;
    title: string;
    pageId: string;
  } | null>(null);
  const [user] = useAtom(userAtom);
  const isWorkspaceAdmin = user?.role === "owner" || user?.role === "admin";
  const canMoveDeleteSharePage =
    page?.access?.capabilities?.canMoveDeleteShare ??
    canMoveDeleteShare ??
    !readOnly;
  const canWritePage =
    !readOnly && (page?.access?.capabilities?.canWrite ?? true);
  const canCreateChild = page?.access?.capabilities?.canCreateChild === true;
  const isTemplateSource = Boolean(page?.templateKind);
  const isManagedSyncedInstance =
    templateProvenance?.createdFromTemplate === true &&
    templateProvenance.kind === "synced" &&
    ["active", "syncing", "error"].includes(templateProvenance.status);
  const templateProvenanceUnavailable =
    templateProvenanceQuery.isLoading || templateProvenanceQuery.isError;
  const canCreateTemplateFromPage =
    canWritePage &&
    !isTemplateSource &&
    !templateProvenanceUnavailable &&
    !isManagedSyncedInstance &&
    templateCapabilitiesAvailable &&
    templateCapabilities?.createTemplate === true;
  const canCreateChildFromTemplate =
    canCreateChild &&
    !isTemplateSource &&
    templateCapabilitiesAvailable &&
    templateCapabilities?.enabled === true &&
    (templateCapabilities.useRegular || templateCapabilities.useSynced);
  const { data: currentSpace } = useSpaceQuery(page?.spaceId ?? "");
  const canExportPage = canExportDocument({
    parentPageId: page?.parentPageId,
    workspaceRole: user?.role,
    spaceRole: currentSpace?.membership?.role,
  });

  /**
   * Explicit priority for calculating page width:
   * 1) user page-level override;
   * 2) user global default;
   * 3) safe fallback `false`.
   */
  const fullPageWidth = resolvePageFullWidth({
    pageId: page?.id,
    preferences: user?.settings?.preferences,
  });
  const resolvedSpaceSettings = currentSpace?.settings ?? page?.space?.settings;
  const spaceHeadingNumberingEnabled = resolveSpaceHeadingNumberingEnabled(
    resolvedSpaceSettings,
  );
  const headingNumberingEnabled = resolveHeadingNumberingEnabled({
    pageId: page?.id,
    preferences: user?.settings?.preferences,
    spaceSettings: resolvedSpaceSettings,
  });
  const pageUpdatedAt = useTimeAgo(page?.updatedAt);
  const navigate = useNavigate();
  const {
    mutateAsync: convertPageToDatabaseAsync,
    isPending: isConvertingPageToDatabase,
  } = useConvertPageToDatabaseMutation();
  const {
    mutateAsync: convertDatabaseToPageAsync,
    isPending: isConvertingDatabaseToPage,
  } = useConvertDatabaseToPageMutation(
    page?.spaceId,
    page?.databaseId ?? undefined,
  );

  const { openConvertDatabaseToPageConfirm } = useDocumentConversionActions({
    spaceSlug,
    pageTitle: page?.title,
    isConvertingDatabaseToPage,
    convertDatabaseToPageAsync,
  });

  const handleCopyLink = () => {
    const pageUrl =
      getAppUrl() + buildPageUrl(spaceSlug, page.slugId, page.title);

    clipboard.copy(pageUrl);
    notifications.show({ message: t("Link copied") });
  };

  const handleCopyAsMarkdown = async () => {
    if (!pageEditor) return;
    try {
      const markdown = await getEditorMarkdown(
        pageEditor,
        spaceHeadingNumberingEnabled,
      );
      const title = page?.title ? `# ${page.title}\n\n` : "";
      clipboard.copy(`${title}${markdown}`);
      notifications.show({ message: t("Copied") });
    } catch {
      notifications.show({
        message: t("Failed to copy as Markdown"),
        color: "red",
      });
    }
  };

  const handleCopyMarkdownWithComments = async () => {
    if (!page?.id) return;

    try {
      const markdown = await copyPageMarkdownWithComments(page.id);
      clipboard.copy(markdown);
      notifications.show({ message: t("Copied") });
    } catch {
      notifications.show({
        message: t("Failed to copy Markdown with comments"),
        color: "red",
      });
    }
  };

  const handlePrint = () => {
    if (!pageEditor) {
      window.print();
      return;
    }

    pageEditor.commands.setHeadingNumberingEnabled(
      spaceHeadingNumberingEnabled,
    );

    setTimeout(() => {
      let restored = false;
      const restorePersonalNumbering = () => {
        if (restored) {
          return;
        }

        restored = true;
        window.removeEventListener("afterprint", restorePersonalNumbering);
        pageEditor.commands.setHeadingNumberingEnabled(headingNumberingEnabled);
      };

      window.addEventListener("afterprint", restorePersonalNumbering, {
        once: true,
      });

      try {
        window.print();
      } finally {
        window.setTimeout(restorePersonalNumbering, 0);
      }
    }, 250);
  };

  const openHistoryModal = () => {
    setHistoryTrigger(handoff.triggerRef.current);
    setHistoryModalOpen(true);
  };

  const handleDeletePage = () => {
    openDeleteModal({ onConfirm: () => tree?.delete(page.id) });
  };

  const handleDuplicatePage = async () => {
    if (!page?.id) {
      return;
    }

    try {
      const duplicatedPage = await duplicatePage({ pageId: page.id });
      invalidateSidebarTree(
        { spaceId: duplicatedPage.spaceId },
        { client: queryClient },
      );
      navigate(
        buildPageUrl(
          duplicatedPage.space?.slug ?? spaceSlug,
          duplicatedPage.slugId,
          duplicatedPage.title,
        ),
      );
      notifications.show({ message: t("Page duplicated successfully") });
    } catch (err) {
      notifications.show({
        message: err.response?.data.message || "An error occurred",
        color: "red",
      });
    }
  };

  const handleConvertToPage = () => {
    if (!page?.databaseId) {
      return;
    }

    openConvertDatabaseToPageConfirm();
  };

  const handleCreateTemplateFromPage = () => {
    if (!page?.id || !spaceSlug) return;
    navigate(
      `/s/${spaceSlug}/templates?sourcePageId=${encodeURIComponent(page.id)}`,
      { state: { templateSourcePageId: page.id } },
    );
  };

  const handleCreateFromTemplate = () => {
    window.dispatchEvent(
      new CustomEvent("docmost:page-template-picker", {
        detail: { mode: "create", pageId: page?.id },
      }),
    );
  };

  const handleConvertToDatabase = () => {
    if (!page?.id) {
      return;
    }

    modals.openConfirmModal({
      title: t("Convert page to database?"),
      centered: true,
      children: (
        <Text size="sm">
          {t(
            "The current page will become a database root. Existing child pages will be attached as database rows and keep their nested structure.",
          )}
        </Text>
      ),
      labels: { confirm: t("Convert to database"), cancel: t("Cancel") },
      confirmProps: {
        loading: isConvertingPageToDatabase,
        leftSection: <IconDatabase size={14} />,
      },
      onConfirm: async () => {
        const result = await convertPageToDatabaseAsync(page.id);
        notifications.show({ message: t("Page converted to database") });

        const convertedDatabasePage = await getPageById({
          pageId: result.pageId,
        });
        navigate(
          buildDatabaseUrl(
            spaceSlug,
            convertedDatabasePage.slugId,
            convertedDatabasePage.title,
          ),
        );
      },
    });
  };

  return (
    <>
      <Menu
        {...handoff.menuProps}
        shadow="xl"
        position="bottom-end"
        offset={8}
        width={mobile ? "min(23rem, calc(100vw - 16px))" : 264}
        arrowPosition="center"
      >
        <Menu.Target>
          <AccessibleActionIcon
            ref={handoff.triggerRef}
            label={t("Open menu")}
            variant="subtle"
            color="dark"
            data-page-header-action="menu"
          >
            <IconDots size={20} />
          </AccessibleActionIcon>
        </Menu.Target>

        <Menu.Dropdown className={classes.documentMenu}>
          {mobile && page?.id && (
            <>
              <PageFavoriteAction
                readOnly={readOnly}
                presentation="menu-item"
              />
              <Menu.Item
                leftSection={<IconInfoCircle size={16} />}
                onClick={() => handoff.openModal("details")}
                data-page-header-menu-action="details"
              >
                {t("Page details")}
              </Menu.Item>
            </>
          )}

          {!page?.databaseId &&
            (canCreateTemplateFromPage || canCreateChildFromTemplate) && (
              <>
                <Menu.Divider />
                {canCreateTemplateFromPage && (
                  <Menu.Item
                    leftSection={<IconTemplate size={16} />}
                    onClick={handleCreateTemplateFromPage}
                  >
                    {t("Create template from this page")}
                  </Menu.Item>
                )}
                {canCreateChildFromTemplate && (
                  <Menu.Item
                    leftSection={<IconTemplate size={16} />}
                    onClick={handleCreateFromTemplate}
                  >
                    {t("Create child from template")}
                  </Menu.Item>
                )}
                <Menu.Divider />
              </>
            )}

          {page?.id && !page.databaseId && (
            <Menu.Item
              leftSection={<IconPresentation size={16} />}
              onClick={() =>
                setPresentation({
                  content:
                    (pageEditor?.storage as any)?.pageId === page.id
                      ? pageEditor.getJSON()
                      : page.content,
                  title: page.title || t("Untitled"),
                  pageId: page.id,
                })
              }
            >
              {t("docBlocks.presentation")}
            </Menu.Item>
          )}

          <DocumentCommonActionItems
            onCopyLink={handleCopyLink}
            onCopyAsMarkdown={handleCopyAsMarkdown}
            onCopyMarkdownWithComments={
              isWorkspaceAdmin ? handleCopyMarkdownWithComments : undefined
            }
            onOpenHistory={openHistoryModal}
            onOpenExport={
              canExportPage ? () => handoff.openModal("export") : undefined
            }
            onOpenAccess={onOpenAccess}
            onPrint={handlePrint}
            pageId={page?.id}
            fullPageWidth={fullPageWidth}
            headingNumbering={
              page?.id && page.spaceId
                ? {
                    pageId: page.id,
                    checked: headingNumberingEnabled,
                    editor: pageEditor,
                    canWrite: canWritePage,
                  }
                : undefined
            }
          />

          {canMoveDeleteSharePage &&
            !isTemplateSource &&
            !templateProvenanceUnavailable &&
            !isManagedSyncedInstance && (
              <>
                <Menu.Divider />
                <PageOperationMenuItems
                  onDuplicate={() => void handleDuplicatePage()}
                  onMove={openMovePageModal}
                  onCopyToSpace={openCopyPageModal}
                />
                {!page?.databaseId && (
                  <>
                    <Menu.Divider />
                    <Menu.Item
                      leftSection={<IconArrowsExchange size={16} />}
                      onClick={handleConvertToDatabase}
                      disabled={isConvertingPageToDatabase}
                    >
                      {t("Convert to database")}
                    </Menu.Item>
                  </>
                )}
              </>
            )}

          {canMoveDeleteSharePage && page?.databaseId && (
            <>
              <Menu.Divider />
              <Menu.Item
                leftSection={<IconArrowsExchange size={16} />}
                onClick={handleConvertToPage}
                disabled={isConvertingDatabaseToPage}
              >
                {t("Convert to page")}
              </Menu.Item>
            </>
          )}

          {canMoveDeleteSharePage && !isTemplateSource && (
            <>
              <Menu.Divider />
              <Menu.Item
                color={"red"}
                leftSection={<IconTrash size={16} />}
                onClick={handleDeletePage}
              >
                {t("Move to trash")}
              </Menu.Item>
            </>
          )}

          <Menu.Divider />

          <>
            <Group px="sm" wrap="nowrap" style={{ cursor: "pointer" }}>
              <Tooltip
                label={t("Edited by {{name}} {{time}}", {
                  name: page.lastUpdatedBy.name,
                  time: pageUpdatedAt,
                })}
                position="left-start"
              >
                <div style={{ width: 210 }}>
                  <Text size="xs" c="dimmed" truncate="end">
                    {t("Word count: {{wordCount}}", {
                      wordCount: pageEditor?.storage?.characterCount?.words(),
                    })}
                  </Text>

                  <Text size="xs" c="dimmed" lineClamp={1}>
                    <Trans
                      defaults="Created by: <b>{{creatorName}}</b>"
                      values={{ creatorName: page?.creator?.name }}
                      components={{ b: <Text span fw={500} /> }}
                    />
                  </Text>
                  <Text size="xs" c="dimmed" truncate="end">
                    {t("Created at: {{time}}", {
                      time: formattedDate(page.createdAt),
                    })}
                  </Text>
                </div>
              </Tooltip>
            </Group>
          </>
        </Menu.Dropdown>
      </Menu>

      {presentation && (
        <React.Suspense fallback={null}>
          <PresentationModal
            {...presentation}
            onClose={() => setPresentation(null)}
          />
        </React.Suspense>
      )}
      <ExportModal
        type="page"
        id={page.id}
        {...handoff.getModalProps("export")}
      />

      <MovePageModal
        pageId={page.id}
        slugId={page.slugId}
        currentSpaceSlug={spaceSlug}
        onClose={closeMoveSpaceModal}
        open={movePageModalOpened}
      />

      <CopyPageModal
        pageId={page.id}
        currentSpaceSlug={spaceSlug}
        onClose={closeCopySpaceModal}
        open={copyPageModalOpened}
      />
    </>
  );
}

export function ConnectionWarning() {
  const { t } = useTranslation();
  const yjsConnectionStatus = useAtomValue(yjsConnectionStatusAtom);
  const [showWarning, setShowWarning] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const isDisconnected = ["disconnected", "connecting"].includes(
      yjsConnectionStatus,
    );

    if (isDisconnected) {
      if (!timeoutRef.current) {
        timeoutRef.current = setTimeout(() => setShowWarning(true), 5000);
      }
    } else {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      setShowWarning(false);
    }
  }, [yjsConnectionStatus]);

  // Cleanup only on unmount
  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  if (!showWarning) return null;

  return (
    <Tooltip
      label={t("Real-time editor connection lost. Retrying...")}
      openDelay={250}
      withArrow
    >
      <AccessibleActionIcon
        label={t("Real-time editor connection lost. Retrying...")}
        tooltip={false}
        variant="default"
        c="red"
        style={{ border: "none" }}
      >
        <IconWifiOff size={20} stroke={2} />
      </AccessibleActionIcon>
    </Tooltip>
  );
}
