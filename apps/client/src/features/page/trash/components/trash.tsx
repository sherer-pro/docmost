import { useParams } from "react-router-dom";
import { useGetSpaceBySlugQuery } from "@/features/space/queries/space-query";
import {
  Table,
  Group,
  Text,
  Alert,
  Stack,
  Menu,
  ThemeIcon,
  UnstyledButton,
  Button,
} from "@mantine/core";
import {
  IconInfoCircle,
  IconDots,
  IconRestore,
  IconTrash,
  IconFileDescription,
} from "@tabler/icons-react";
import {
  useDeletedPagesQuery,
  useRestorePageMutation,
  useDeletePageMutation,
} from "@/features/page/queries/page-query";
import { modals } from "@mantine/modals";
import { useTranslation } from "react-i18next";
import { formattedDate } from "@/lib/time";
import { useState } from "react";
import TrashPageContentModal from "@/features/page/trash/components/trash-page-content-modal";
import { UserInfo } from "@/components/common/user-info.tsx";
import Paginate from "@/components/common/paginate.tsx";
import { useCursorPaginate } from "@/hooks/use-cursor-paginate";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import tableClasses from "@/components/ui/responsive-table.module.css";
import {
  getResponsiveActionCellProps,
  getResponsiveMetaCellProps,
  getResponsivePrimaryCellProps,
} from "@/components/ui/responsive-table";
import { PageFrame, SectionHeader } from "@/components/ui/page-frame.tsx";

export default function Trash() {
  const { t } = useTranslation();
  const { spaceSlug } = useParams();
  const { cursor, goNext, goPrev } = useCursorPaginate();
  const spaceQuery = useGetSpaceBySlugQuery(spaceSlug);
  const trashQuery = useDeletedPagesQuery(spaceQuery.data?.id, {
    cursor,
    limit: 50,
  });
  const deletedPages = trashQuery.data;
  const restorePageMutation = useRestorePageMutation();
  const deletePageMutation = useDeletePageMutation();

  const [selectedPage, setSelectedPage] = useState<{
    title: string;
    content: any;
  } | null>(null);
  const [modalOpened, setModalOpened] = useState(false);

  const handleRestorePage = async (pageId: string) => {
    await restorePageMutation.mutateAsync(pageId);
  };

  const handleDeletePage = async (pageId: string) => {
    await deletePageMutation.mutateAsync(pageId);
  };

  const openDeleteModal = (pageId: string, pageTitle: string) => {
    modals.openConfirmModal({
      title: t("Are you sure you want to delete this page?"),
      children: (
        <Text size="sm">
          {t(
            "Are you sure you want to permanently delete '{{title}}'? This action cannot be undone.",
            { title: pageTitle || "Untitled" },
          )}
        </Text>
      ),
      centered: true,
      labels: { confirm: t("Delete"), cancel: t("Cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => handleDeletePage(pageId),
    });
  };

  const openRestoreModal = (pageId: string, pageTitle: string) => {
    modals.openConfirmModal({
      title: t("Restore page"),
      children: (
        <Text size="sm">
          {t("Restore '{{title}}' and its sub-pages?", {
            title: pageTitle || "Untitled",
          })}
        </Text>
      ),
      centered: true,
      labels: { confirm: t("Restore"), cancel: t("Cancel") },
      confirmProps: { color: "blue" },
      onConfirm: () => handleRestorePage(pageId),
    });
  };

  const hasPages = deletedPages && deletedPages.items.length > 0;

  const handlePageClick = (page: any) => {
    setSelectedPage({ title: page.title, content: page.content });
    setModalOpened(true);
  };

  return (
    <PageFrame size="document">
      <Stack gap="md">
        <SectionHeader title={t("Trash")} />

        <Alert icon={<IconInfoCircle size={16} />} variant="light" color="red">
          <Text size="sm">
            {t("Pages in trash will be permanently deleted after 30 days.")}
          </Text>
        </Alert>

        {spaceQuery.isError || (trashQuery.isError && !deletedPages) ? (
          <Group>
            <Text size="sm" role="alert">
              {t("Error fetching page data.")}
            </Text>
            <Button
              size="compact-sm"
              variant="light"
              onClick={() =>
                void (spaceQuery.isError
                  ? spaceQuery.refetch()
                  : trashQuery.refetch())
              }
            >
              {t("Try again")}
            </Button>
          </Group>
        ) : !deletedPages ? (
          <Text size="sm" c="dimmed" role="status">
            {t("Loading...")}
          </Text>
        ) : hasPages ? (
          <Table.ScrollContainer
            minWidth={500}
            className={tableClasses.responsiveScroll}
          >
            <Table
              highlightOnHover
              verticalSpacing="sm"
              className={tableClasses.responsiveTable}
            >
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("Page")}</Table.Th>
                  <Table.Th style={{ whiteSpace: "nowrap" }}>
                    {t("Deleted by")}
                  </Table.Th>
                  <Table.Th style={{ whiteSpace: "nowrap" }}>
                    {t("Deleted at")}
                  </Table.Th>
                  <Table.Th></Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {deletedPages.items.map((page) => (
                  <Table.Tr key={page.id}>
                    <Table.Td {...getResponsivePrimaryCellProps(t("Page"))}>
                      <UnstyledButton
                        type="button"
                        aria-haspopup="dialog"
                        w="100%"
                        styles={{ root: { outlineOffset: -2 } }}
                        onClick={() => handlePageClick(page)}
                      >
                        <Group component="span" wrap="nowrap">
                          <span aria-hidden="true">
                            {page.icon || (
                              <ThemeIcon
                                component="span"
                                variant="transparent"
                                color="gray"
                                size={18}
                              >
                                <IconFileDescription size={18} />
                              </ThemeIcon>
                            )}
                          </span>
                          <Text component="span" fw={500} size="sm" lineClamp={1}>
                            {page.title || t("Untitled")}
                          </Text>
                        </Group>
                      </UnstyledButton>
                    </Table.Td>
                    <Table.Td {...getResponsiveMetaCellProps(t("Deleted by"))}>
                      <UserInfo user={page.deletedBy} size="sm" />
                    </Table.Td>
                    <Table.Td {...getResponsiveMetaCellProps(t("Deleted at"))}>
                      <Text
                        c="dimmed"
                        style={{ whiteSpace: "nowrap" }}
                        size="xs"
                        fw={500}
                      >
                        {formattedDate(page.deletedAt)}
                      </Text>
                    </Table.Td>
                    <Table.Td {...getResponsiveActionCellProps()}>
                      <Menu>
                        <Menu.Target>
                          <AccessibleActionIcon
                            label={t("More options")}
                            variant="subtle"
                            color="gray"
                          >
                            <IconDots size={20} stroke={1.5} />
                          </AccessibleActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item
                            leftSection={<IconRestore size={16} />}
                            onClick={() =>
                              openRestoreModal(page.id, page.title)
                            }
                          >
                            {t("Restore")}
                          </Menu.Item>
                          <Menu.Item
                            color="red"
                            leftSection={<IconTrash size={16} />}
                            onClick={() => openDeleteModal(page.id, page.title)}
                          >
                            {t("Delete")}
                          </Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        ) : (
          <EmptyState icon={IconTrash} title={t("No pages in trash")} />
        )}

        {deletedPages && deletedPages.items.length > 0 && (
          <Paginate
            hasPrevPage={deletedPages.meta?.hasPrevPage}
            hasNextPage={deletedPages.meta?.hasNextPage}
            onNext={() => goNext(deletedPages.meta?.nextCursor)}
            onPrev={goPrev}
          />
        )}
      </Stack>

      <TrashPageContentModal
        opened={modalOpened}
        onClose={() => setModalOpened(false)}
        pageTitle={selectedPage?.title ?? ""}
        pageContent={selectedPage?.content}
      />
    </PageFrame>
  );
}
