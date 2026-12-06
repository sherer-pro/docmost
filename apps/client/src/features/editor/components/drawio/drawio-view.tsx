import { NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import {
  ActionIcon,
  Card,
  Group,
  Image,
  LoadingOverlay,
  Modal,
  Text,
  useComputedColorScheme,
} from "@mantine/core";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDisclosure } from "@mantine/hooks";
import { getFileUrl } from "@/lib/config.ts";
import { svgStringToFile } from "@/lib/utils";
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
import { isDrawioRasterPreview } from "./drawio-raster-preview";
import { DrawioEditor } from "./drawio-editor";
import {
  newDrawioSource,
  prepareDrawioSvg,
  readDrawioSource,
} from "./drawio-file";
import classes from "./drawio-view.module.css";

export default function DrawioView(props: NodeViewProps) {
  const { t } = useTranslation();
  const { node, editor, selected } = props;
  const { src, title, width, attachmentId, id: nodeId } = node.attrs;
  const pageId = useEditorPageId(editor);
  const sourceAttachment = useRef<string | null>(null);
  const widthMode = normalizeBlockWidthMode(node.attrs.widthMode);
  const opening = useRef(false);
  const [source, setSource] = useState(newDrawioSource);
  const [opened, { open, close }] = useDisclosure(false);
  const [isPreviewOpened, setIsPreviewOpened] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const computedColorScheme = useComputedColorScheme();
  const imageUrl = src ? getFileUrl(src) : null;
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const rasterPreview = useQuery({
    queryKey: ["drawio-raster-preview", imageUrl],
    queryFn: ({ signal }) => isDrawioRasterPreview(imageUrl!, signal),
    enabled:
      !!imageUrl && loadedUrl === imageUrl && computedColorScheme === "dark",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const previewClass = rasterPreview.data ? classes.rasterPreview : undefined;

  const handleOpen = async () => {
    if (!editor.isEditable || opening.current) {
      return;
    }

    opening.current = true;
    try {
      let diagram = newDrawioSource;
      if (src) {
        const request = await fetch(getFileUrl(src), {
          credentials: "include",
          cache: "no-store",
        });
        if (!request.ok)
          throw new Error("Draw.io attachment could not be loaded");
        diagram = await readDrawioSource(await request.blob());
      }
      setSource(diagram);
      sourceAttachment.current = attachmentId ?? null;
      open();
    } catch (err) {
      console.error(err);
      notifications.show({ color: "red", message: t("Failed to update data") });
    } finally {
      opening.current = false;
    }
  };

  const handleSave = async (data: string, border: number) => {
    if (isSaving) {
      return;
    }

    setIsSaving(true);
    try {
      const svgString = prepareDrawioSvg(data, border);

      const fileName = "diagram.drawio.svg";
      const drawioSVGFile = await svgStringToFile(svgString, fileName);

      await saveDiagramVersion(
        drawioSVGFile,
        pageId,
        nodeId,
        "drawio",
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
      <Modal.Root
        opened={opened}
        onClose={isSaving ? () => null : close}
        fullScreen
      >
        <Modal.Overlay />
        <Modal.Content style={{ overflow: "hidden" }}>
          <LoadingOverlay visible={isSaving} zIndex={1000} />
          <Modal.Body>
            <div style={{ height: "100vh" }}>
              {opened && (
                <DrawioEditor
                  source={source}
                  dark={computedColorScheme === "dark"}
                  onSave={handleSave}
                  onClose={close}
                />
              )}
            </div>
          </Modal.Body>
        </Modal.Content>
      </Modal.Root>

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
            onLoad={() => setLoadedUrl(imageUrl)}
            alt={title}
            className={clsx(
              previewClass,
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
              className={previewClass}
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
              type="drawio"
              editable={editor.isEditable}
            />
            {selected && editor.isEditable && (
              <ActionIcon
                onClick={handleOpen}
                variant="default"
                color="gray"
                aria-label={t("Double-click to edit Draw.io diagram")}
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
              {t("Double-click to edit Draw.io diagram")}
            </Text>
          </div>
        </Card>
      )}
    </NodeViewWrapper>
  );
}
