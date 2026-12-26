import { useContext, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import {
  Button,
  Menu,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useTranslation } from "react-i18next";
import { IconDots, IconCheck } from "@tabler/icons-react";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon";
import { Link } from "react-router-dom";
import { useGetDatabaseQuery } from "@/features/database/queries/database-query";
import { useDatabaseViewsQuery } from "@/features/database/queries/database-table-query";
import { usePageQuery } from "@/features/page/queries/page-query";
import { DatabaseTableView } from "@/features/database/components/database-table-view";
import { getPageById } from "@/features/page/services/page-service";
import { extractPageSlugId } from "@/lib";
import { parseDatabaseEmbedUrl } from "./database-embed-url";
import {
  PublicDocumentContext,
  DocumentReadOnlyContext,
} from "./database-embed-context";
import { useEditorEditable } from "../transclusion/use-editor-editable";

export default function DatabaseEmbedView(props: NodeViewProps) {
  const { t } = useTranslation();
  const isPublic = useContext(PublicDocumentContext);
  return (
    <NodeViewWrapper
      contentEditable={false}
      data-type="databaseEmbed"
      onMouseDownCapture={(event: React.MouseEvent) => {
        // Native mouse focus can scroll the outer editor to its last caret
        // before Firefox delivers mouseup to the link or cell.
        const target = event.target as Element;
        if (
          event.button === 0 &&
          target.closest("a, [data-database-cell-key]") &&
          !target.closest("input, textarea, button, [role=combobox]")
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPaste={(event: React.ClipboardEvent) => {
        if (event.defaultPrevented) event.stopPropagation();
      }}
    >
      <Paper
        withBorder={!props.node.attrs.databaseId}
        p={props.node.attrs.databaseId ? 0 : "sm"}
        radius="md"
      >
        {isPublic ? (
          <Text c="dimmed">{t("dbBoard.sourceUnavailable")}</Text>
        ) : (
          <Source {...props} />
        )}
      </Paper>
    </NodeViewWrapper>
  );
}

function Source({ node, editor, updateAttributes }: NodeViewProps) {
  const forceReadOnly = useContext(DocumentReadOnlyContext);
  const { t } = useTranslation();
  const editable = useEditorEditable(editor);
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const databaseId =
    typeof node.attrs.databaseId === "string" &&
    /^[a-f0-9-]{36}$/i.test(node.attrs.databaseId)
      ? node.attrs.databaseId
      : undefined;
  const source = useGetDatabaseQuery(databaseId);
  const page = usePageQuery({ pageId: source.data?.pageId ?? undefined });
  const views = useDatabaseViewsQuery(databaseId);
  const connect = async () => {
    setPending(true);
    setError(false);
    try {
      const parsed = parseDatabaseEmbedUrl(url);
      if (!parsed) throw new Error("Invalid internal database URL");
      const sourcePage = await getPageById({
        pageId: extractPageSlugId(parsed.pageSlug),
      });
      if (!sourcePage.databaseId) throw new Error("Not a database");
      updateAttributes({
        databaseId: sourcePage.databaseId,
        viewId: parsed.viewId ?? null,
      });
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };
  if (!databaseId)
    return (
      <Stack gap="xs">
        <Text fw={600}>{t("dbBoard.embed")}</Text>
        {editable && !forceReadOnly && (
          <Group>
            <TextInput
              aria-label={t("Link")}
              placeholder={t("dbBoard.sourceLink")}
              value={url}
              onChange={(e) => setUrl(e.currentTarget.value)}
            />
            <Button loading={pending} onClick={() => void connect()}>
              {t("Insert")}
            </Button>
          </Group>
        )}
        {error && (
          <Text c="red" role="alert">
            {t("dbBoard.sourceUnavailable")}
          </Text>
        )}
      </Stack>
    );
  if (
    source.isError ||
    page.isError ||
    (source.isSuccess && !source.data?.pageId)
  )
    return <Text c="dimmed">{t("dbBoard.sourceUnavailable")}</Text>;
  if (source.isPending || page.isPending)
    return <Loader aria-label={t("Loading...")} />;
  if (
    !source.data ||
    !page.data ||
    source.isError ||
    page.isError ||
    (node.attrs.viewId &&
      views.isSuccess &&
      !views.data.some((v) => v.id === node.attrs.viewId))
  )
    return <Text c="dimmed">{t("dbBoard.sourceUnavailable")}</Text>;
  const spaceSlug = page.data.space?.slug ?? "";
  return (
    <Stack gap={0} miw={0}>
      <Group gap="xs" wrap="nowrap">
        <Text
          fw={600}
          truncate
          style={{ flex: 1 }}
          component={Link}
          to={`/s/${spaceSlug}/db/${page.data.slugId}`}
          title={t("dbBoard.openSource")}
        >
          {source.data.name}
        </Text>
        {editable && !forceReadOnly && (
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <AccessibleActionIcon
                variant="subtle"
                color="gray"
                label={t("dbTable.embedSettings")}
              >
                <IconDots size={18} />
              </AccessibleActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>{t("dbTable.embedRows")}</Menu.Label>
              {[5, 10, 25, 50, "all"].map((limit) => (
                <Menu.Item
                  key={limit}
                  onClick={() => updateAttributes({ rowLimit: limit })}
                  rightSection={
                    (node.attrs.rowLimit ?? 10) === limit && (
                      <IconCheck size={16} />
                    )
                  }
                >
                  {limit === "all" ? t("All") : limit}
                </Menu.Item>
              ))}
              <Menu.Divider />
              <Menu.Label>{t("View")}</Menu.Label>
              <Menu.Item
                onClick={() => updateAttributes({ viewId: null })}
                rightSection={!node.attrs.viewId && <IconCheck size={16} />}
              >
                {t("Default")}
              </Menu.Item>
              {(views.data ?? []).map((v) => (
                <Menu.Item
                  key={v.id}
                  rightSection={
                    node.attrs.viewId === v.id && <IconCheck size={16} />
                  }
                  onClick={() => updateAttributes({ viewId: v.id })}
                >
                  {v.name}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>
      <DatabaseTableView
        key={`${databaseId}:${node.attrs.viewId ?? ""}`}
        databaseId={databaseId}
        spaceId={source.data.spaceId}
        spaceSlug={spaceSlug}
        isEditable={
          !forceReadOnly && page.data.access?.capabilities?.canWrite === true
        }
        initialViewId={node.attrs.viewId ?? undefined}
        rowLimit={node.attrs.rowLimit}
        embedded
      />
    </Stack>
  );
}
