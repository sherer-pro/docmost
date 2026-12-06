import { useContext, useState } from "react";
import {
  Anchor,
  Button,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { IconClock, IconSettings, IconTags } from "@tabler/icons-react";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { normalizePageListConfig } from "@docmost/editor-ext";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon";
import api from "@/lib/api-client";
import { userAtom } from "@/features/user/atoms/current-user-atom";
import { useEditorPageId } from "@/features/editor/hooks/use-editor-page-id";
import { buildPageUrl } from "@/features/page/page.utils";
import type { SpacePageLink } from "@/features/space/services/space-home-service";
import {
  DocumentReadOnlyContext,
  PublicDocumentContext,
} from "../database-embed/database-embed-context";
import { useEditorEditable } from "../transclusion/use-editor-editable";
import { PageListSettings } from "./page-list-settings";
import classes from "./page-list.module.css";

type PageListResult = {
  spaceId: string;
  spaceSlug: string;
  pages: SpacePageLink[];
  selectedLabels?: { id: string; name: string }[];
};

export default function PageListView({
  node,
  editor,
  updateAttributes,
}: NodeViewProps) {
  const { t } = useTranslation();
  const user = useAtomValue(userAtom);
  const isPublic = useContext(PublicDocumentContext);
  const readOnly = useContext(DocumentReadOnlyContext);
  const pageId = useEditorPageId(editor);
  const editable = useEditorEditable(editor) && !readOnly && !isPublic;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const config = normalizePageListConfig(node.attrs);
  const byLabels = config.kind === "labels";
  const Icon = byLabels ? IconTags : IconClock;
  const title = t(byLabels ? "spaceHome.byLabels" : "spaceHome.recent");
  const canResolve = !isPublic && !!user?.id && !!pageId;
  const result = useQuery({
    queryKey: ["page-list", user?.id, pageId, config],
    queryFn: async ({ signal }) => {
      const { data } = await api.post<PageListResult>(
        `/pages/${pageId}/actions/resolve-page-list`,
        config,
        { signal },
      );
      return data;
    },
    enabled: canResolve,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const data = canResolve && !result.isError ? result.data : undefined;

  return (
    <NodeViewWrapper className={classes.wrapper} contentEditable={false}>
      <Paper withBorder p="sm" component="section" aria-label={title}>
        <Stack gap="xs">
          <Group gap="xs" wrap="nowrap">
            <Icon size={18} aria-hidden="true" />
            <Text fw={600} className={classes.title}>
              {title}
            </Text>
            {editable && data && (
              <AccessibleActionIcon
                label={t("spaceHome.configure")}
                variant="subtle"
                onClick={() => setSettingsOpen(true)}
              >
                <IconSettings size={17} />
              </AccessibleActionIcon>
            )}
          </Group>
          {!canResolve && (
            <Text size="sm" c="dimmed">
              {t("spaceHome.staticList")}
            </Text>
          )}
          {canResolve && result.isPending && (
            <Loader size="xs" aria-label={t("page.access.state.loading")} />
          )}
          {canResolve && result.isError && (
            <Group gap="xs">
              <Text size="sm" c="dimmed" role="status">
                {t("spaceHome.listUnavailable")}
              </Text>
              <Button
                variant="subtle"
                size="compact-xs"
                onClick={() => void result.refetch()}
              >
                {t("Retry")}
              </Button>
            </Group>
          )}
          {data && data.pages.length === 0 && (
            <Text size="sm" c="dimmed" role="status">
              {editable && byLabels && !config.labelIds.length
                ? t("spaceHome.selectLabels")
                : t("spaceHome.emptyList")}
            </Text>
          )}
          {!!data?.pages.length && (
            <ul className={classes.results}>
              {data.pages.map((page) => (
                <li key={page.id}>
                  <Anchor
                    component={Link}
                    size="sm"
                    to={buildPageUrl(
                      data.spaceSlug,
                      page.slugId,
                      page.title ?? undefined,
                    )}
                    draggable={false}
                  >
                    {page.title || t("Untitled")}
                  </Anchor>
                </li>
              ))}
            </ul>
          )}
        </Stack>
      </Paper>
      {settingsOpen && editable && data && (
        <PageListSettings
          config={config}
          initialLabels={data.selectedLabels ?? []}
          spaceId={data.spaceId}
          onClose={() => setSettingsOpen(false)}
          onSave={(value) => {
            updateAttributes(value);
            setSettingsOpen(false);
          }}
        />
      )}
    </NodeViewWrapper>
  );
}
