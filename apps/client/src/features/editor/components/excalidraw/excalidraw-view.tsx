import { NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import {
  ActionIcon,
  Button,
  Card,
  Group,
  Image,
  Modal,
  Text,
  useComputedColorScheme,
} from "@mantine/core";
import { lazy, Suspense, useCallback, useRef, useState } from "react";
import { svgStringToFile } from "@/lib";
import { useDisclosure } from "@mantine/hooks";
import { getFileUrl } from "@/lib/config.ts";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import clsx from "clsx";
import { IconEdit } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { notifications } from "@mantine/notifications";
import {
  getDiagramSaveErrorMessage,
  saveDiagramVersion,
} from "@/features/editor/components/diagram/diagram-attachment";
import { DiagramHistory } from "../diagram/diagram-history";
import { useEditorPageId } from "../../hooks/use-editor-page-id";
import { ImagePreviewModal } from "@/features/editor/components/common/image-preview-modal";
import { normalizeBlockWidthMode } from "@docmost/editor-ext";

const ExcalidrawEditor = lazy(
  () => import("@/features/editor/components/excalidraw/excalidraw-editor.tsx"),
);

export default function ExcalidrawView(props: NodeViewProps) {
  const { t } = useTranslation();
  const { node, editor, selected } = props;
  const { src, title, width, attachmentId, id: nodeId } = node.attrs;
  const pageId = useEditorPageId(editor);
  const sourceAttachment = useRef<string | null>(null);
  const opening = useRef(false);
  const widthMode = normalizeBlockWidthMode(node.attrs.widthMode);

  const [excalidrawAPI, setExcalidrawAPI] =
    useState<ExcalidrawImperativeAPI>(null);
  const [excalidrawData, setExcalidrawData] = useState<any>(null);
  const [opened, { open, close }] = useDisclosure(false);
  const [isPreviewOpened, setIsPreviewOpened] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const computedColorScheme = useComputedColorScheme();
  const imageUrl = src ? getFileUrl(src) : null;
  const handleExcalidrawApiChange = useCallback(
    (api: ExcalidrawImperativeAPI) => setExcalidrawAPI(api),
    [],
  );

  const handleOpen = async () => {
    if (!editor.isEditable || opening.current) {
      return;
    }

    opening.current = true;
    try {
      let data = null;
      if (src) {
        const url = getFileUrl(src);
        const request = await fetch(url, {
          credentials: "include",
          cache: "no-store",
        });

        if (!request.ok)
          throw new Error("Excalidraw attachment could not be loaded");
        const { loadFromBlob } = await import("@excalidraw/excalidraw");
        const file = await request.blob();
        // Pasted legacy SVGs may have a preview without an embedded scene.
        data = await loadFromBlob(file, null, null).catch(() => null);
      }
      setExcalidrawData(data);
      sourceAttachment.current = attachmentId ?? null;
      open();
    } catch (err) {
      console.error(err);
      notifications.show({ color: "red", message: t("Failed to update data") });
    } finally {
      opening.current = false;
    }
  };

  const handleSave = async () => {
    if (!excalidrawAPI || isSaving) {
      return;
    }

    setIsSaving(true);
    try {
      const { exportToSvg } = await import("@excalidraw/excalidraw");

      const svg = await exportToSvg({
        elements: excalidrawAPI?.getSceneElements(),
        appState: {
          exportEmbedScene: true,
          exportWithDarkMode: false,
        },
        files: excalidrawAPI?.getFiles(),
      });

      const serializer = new XMLSerializer();
      let svgString = serializer.serializeToString(svg);

      svgString = svgString.replace(
        /https:\/\/unpkg\.com\/@excalidraw\/excalidraw@undefined/g,
        "https://unpkg.com/@excalidraw/excalidraw@latest",
      );

      const fileName = "diagram.excalidraw.svg";
      const excalidrawSvgFile = await svgStringToFile(svgString, fileName);

      await saveDiagramVersion(
        excalidrawSvgFile,
        pageId,
        nodeId,
        "excalidraw",
        sourceAttachment.current,
      );

      close();
    } catch (err) {
      console.error(err);
      notifications.show({
        color: "red",
        message: getDiagramSaveErrorMessage(err, t),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <NodeViewWrapper
      data-drag-handle
      className="blockWidthWrapper"
      data-block-width-mode={widthMode}
    >
      <Modal
        opened={opened}
        onClose={isSaving ? () => null : close}
        centered
        size="90vw"
        padding={0}
        withCloseButton={false}
        closeOnClickOutside={false}
        closeOnEscape={!isSaving}
        title={t("Draw and sketch excalidraw diagrams")}
        styles={{ content: { overflow: "hidden" }, body: { padding: 0 } }}
      >
        <Group
          justify="flex-end"
          wrap="nowrap"
          bg="var(--mantine-color-body)"
          p="xs"
        >
          <Button onClick={handleSave} loading={isSaving} size={"compact-sm"}>
            {t("Save & Exit")}
          </Button>
          <Button
            onClick={close}
            color="red"
            disabled={isSaving}
            size={"compact-sm"}
          >
            {t("Exit")}
          </Button>
        </Group>
        <div style={{ height: "90vh" }}>
          <Suspense fallback={null}>
            <ExcalidrawEditor
              initialData={excalidrawData}
              onApiChange={handleExcalidrawApiChange}
              theme={computedColorScheme}
            />
          </Suspense>
        </div>
      </Modal>

      {src ? (
        <div style={{ position: "relative" }}>
          <Image
            onClick={(e) => {
              if (!editor.isEditable) {
                setIsPreviewOpened(true);
                return;
              }

              if (e.detail === 2) {
                handleOpen();
              }
            }}
            radius="md"
            fit="contain"
            w={width}
            src={imageUrl ?? undefined}
            alt={title}
            className={clsx(
              selected ? "ProseMirror-selectednode" : "",
              "alignCenter",
            )}
            style={{ cursor: !editor.isEditable ? "zoom-in" : undefined }}
          />

          <ImagePreviewModal
            opened={isPreviewOpened}
            onClose={() => setIsPreviewOpened(false)}
            title={title || t("Image preview")}
          >
            <Image
              radius="md"
              fit="contain"
              src={imageUrl ?? undefined}
              alt={title}
            />
          </ImagePreviewModal>

          <Group
            gap={4}
            className="print-hide"
            pos="absolute"
            top={8}
            right={8}
          >
            <DiagramHistory
              pageId={pageId}
              nodeId={nodeId}
              attachmentId={attachmentId}
              type="excalidraw"
              editable={editor.isEditable}
            />
            {selected && editor.isEditable && (
              <ActionIcon
                onClick={handleOpen}
                variant="default"
                color="gray"
                aria-label={t("Double-click to edit Excalidraw diagram")}
              >
                <IconEdit size={18} />
              </ActionIcon>
            )}
          </Group>
        </div>
      ) : (
        <Card
          radius="md"
          onClick={(e) => e.detail === 2 && handleOpen()}
          p="xs"
          style={{
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
          }}
          withBorder
          className={clsx(selected ? "ProseMirror-selectednode" : "")}
        >
          <div style={{ display: "flex", alignItems: "center" }}>
            <ActionIcon
              component="span"
              variant="transparent"
              color="gray"
              aria-hidden="true"
            >
              <IconEdit size={18} />
            </ActionIcon>

            <Text component="span" size="lg" c="dimmed">
              {t("Double-click to edit Excalidraw diagram")}
            </Text>
          </div>
        </Card>
      )}
    </NodeViewWrapper>
  );
}
