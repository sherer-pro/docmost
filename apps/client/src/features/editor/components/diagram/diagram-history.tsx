import {
  ActionIcon,
  Alert,
  Anchor,
  Box,
  Button,
  Group,
  Image,
  Loader,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Text,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { IconHistory } from "@tabler/icons-react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import api from "@/lib/api-client";
import { getFileUrl } from "@/lib/config";
import {
  DocumentReadOnlyContext,
  PublicDocumentContext,
} from "../database-embed/database-embed-context";
import {
  diagramVersionsPath,
  getDiagramSaveErrorMessage,
  type DiagramType,
} from "./diagram-attachment";

type Version = {
  id: string;
  author: string | null;
  createdAt: string;
  fileName: string;
  src: string;
};
type VersionPage = {
  versions: Version[];
  currentId: string | null;
  canWrite: boolean;
  nextCursor: string | null;
};

interface Props {
  pageId?: string;
  nodeId?: string;
  attachmentId?: string;
  type: DiagramType;
  editable: boolean;
}

export function DiagramHistory({
  pageId,
  nodeId,
  attachmentId,
  type,
  editable,
}: Props) {
  const isPublic = useContext(PublicDocumentContext);
  const isReadOnlyDocument = useContext(DocumentReadOnlyContext);
  const { t, i18n } = useTranslation();
  const [opened, { open, close }] = useDisclosure(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const path = pageId && nodeId ? diagramVersionsPath(pageId, nodeId) : null;
  const query = useInfiniteQuery({
    queryKey: ["diagram-versions", path, attachmentId],
    initialPageParam: null as string | null,
    enabled: !!path && opened,
    queryFn: async ({ pageParam, signal }) =>
      (
        await api.get<VersionPage>(path!, {
          params: { cursor: pageParam },
          signal,
        })
      ).data,
    getNextPageParam: (last) => last.nextCursor,
  });
  const currentId = query.data?.pages[0]?.currentId;
  const canWrite = editable && query.data?.pages[0]?.canWrite;
  const versions = [
    ...new Map(
      query.data?.pages.flatMap(({ versions }) =>
        versions.map((version) => [version.id, version] as const),
      ),
    ).values(),
  ];
  const current = versions.find(({ id }) => id === currentId);
  const selected =
    versions.find(({ id }) => id === selectedId) ??
    versions.find(({ id }) => id !== currentId) ??
    current;

  const restore = useMutation({
    mutationFn: (version: Version) =>
      api.post(`${path}/restore`, {
        type,
        versionId: version.id,
        baseAttachmentId: currentId,
      }),
    onSuccess: () => {
      close();
      notifications.show({
        color: "green",
        message: t("Diagram version restored"),
      });
    },
    onError: (error) =>
      notifications.show({
        color: "red",
        message: getDiagramSaveErrorMessage(error, t),
      }),
  });

  if (!path || !attachmentId || isPublic || isReadOnlyDocument) return null;

  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: "medium",
    timeStyle: "medium",
  });
  const describe = (version: Version) =>
    `${date.format(new Date(version.createdAt))} · ${version.author || t("Unknown author")}`;

  return (
    <>
      <ActionIcon
        aria-label={t("Diagram version history")}
        title={t("Diagram version history")}
        variant="default"
        onClick={(event) => {
          event.stopPropagation();
          setSelectedId(null);
          setConfirming(false);
          open();
        }}
      >
        <IconHistory size={18} />
      </ActionIcon>
      <Modal
        opened={opened}
        onClose={restore.isPending ? () => undefined : close}
        title={t("Diagram version history")}
        size="xl"
        centered
      >
        {query.isPending && <Loader size="sm" />}
        {query.isError && (
          <Group>
            <Text size="sm" c="dimmed">
              {t("Could not load diagram versions")}
            </Text>
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => query.refetch()}
            >
              {t("Retry")}
            </Button>
          </Group>
        )}
        {query.isSuccess &&
          (!selected ? (
            <Text size="sm" c="dimmed">
              {t("No diagram versions available")}
            </Text>
          ) : (
            <Stack>
              <Group align="end">
                <Select
                  label={t("Diagram version")}
                  value={selected.id}
                  allowDeselect={false}
                  data={versions.map((version) => ({
                    value: version.id,
                    label:
                      version.id === currentId
                        ? `${t("Current version")} · ${describe(version)}`
                        : describe(version),
                  }))}
                  onChange={(value) => {
                    setSelectedId(value);
                    setConfirming(false);
                  }}
                  disabled={restore.isPending}
                  flex={1}
                  comboboxProps={{ withinPortal: false }}
                />
                {query.hasNextPage && (
                  <Button
                    variant="default"
                    loading={query.isFetchingNextPage}
                    onClick={() => query.fetchNextPage()}
                  >
                    {t("Load more")}
                  </Button>
                )}
              </Group>
              <SimpleGrid
                cols={{
                  base: 1,
                  sm: current && current.id !== selected.id ? 2 : 1,
                }}
              >
                {current && current.id !== selected.id && (
                  <VersionPreview
                    version={current}
                    label={t("Current version")}
                    metadata={describe(current)}
                  />
                )}
                <VersionPreview
                  version={selected}
                  label={
                    selected.id === currentId
                      ? t("Current version")
                      : t("Selected version")
                  }
                  metadata={describe(selected)}
                />
              </SimpleGrid>
              <Group justify="space-between">
                <Anchor
                  size="sm"
                  href={getFileUrl(selected.src)}
                  download={selected.fileName}
                >
                  {t("attachmentGallery.download")}
                </Anchor>
                {canWrite && selected.id !== currentId && !confirming && (
                  <Button variant="default" onClick={() => setConfirming(true)}>
                    {t("Restore version")}
                  </Button>
                )}
              </Group>
              {canWrite && confirming && selected.id !== currentId && (
                <Alert>
                  <Stack gap="sm">
                    <Text size="sm">
                      {t("Restore this diagram as a new version?")}
                    </Text>
                    <Group justify="flex-end">
                      <Button
                        size="compact-sm"
                        variant="default"
                        disabled={restore.isPending}
                        onClick={() => setConfirming(false)}
                      >
                        {t("Cancel")}
                      </Button>
                      <Button
                        size="compact-sm"
                        loading={restore.isPending}
                        onClick={() => restore.mutate(selected)}
                      >
                        {t("Restore version")}
                      </Button>
                    </Group>
                  </Stack>
                </Alert>
              )}
            </Stack>
          ))}
      </Modal>
    </>
  );
}

function VersionPreview({
  version,
  label,
  metadata,
}: {
  version: Version;
  label: string;
  metadata: string;
}) {
  const { t } = useTranslation();
  const canPreview = /\.(?:png|svg)$/i.test(version.fileName);
  return (
    <Stack gap={4}>
      <Text fw={600} size="sm">
        {label}
      </Text>
      <Text c="dimmed" size="xs">
        {metadata}
      </Text>
      <Box
        bd="1px solid var(--mantine-color-default-border)"
        bdrs="sm"
        bg="white"
        p="sm"
      >
        {canPreview ? (
          <Image
            src={getFileUrl(version.src)}
            alt={label}
            fit="contain"
            h={200}
          />
        ) : (
          <Text c="dark.5" size="sm" ta="center" py="xl">
            {t("attachmentGallery.noPreview")}
          </Text>
        )}
      </Box>
    </Stack>
  );
}
