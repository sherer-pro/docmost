import { NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import {
  ActionIcon,
  Card,
  Image,
  LoadingOverlay,
  Modal,
  Text,
  useComputedColorScheme,
} from "@mantine/core";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { uploadFile } from "@/features/page/services/page-service.ts";
import { useDisclosure } from "@mantine/hooks";
import { getFileUrl } from "@/lib/config.ts";
import { IAttachment } from "@/features/attachments/types/attachment.types";
import { svgStringToFile } from "@/lib/utils";
import clsx from "clsx";
import { IconEdit } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { notifications } from "@mantine/notifications";
import {
  getDiagramAttachmentIdForSave,
  getDiagramAttachmentSrc,
  getDiagramSaveErrorMessage,
  shouldCreateNewDiagramAttachment,
} from "@/features/editor/components/diagram/diagram-attachment";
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
  const { node, updateAttributes, editor, selected } = props;
  const { src, title, width, attachmentId } = node.attrs;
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

      //@ts-ignore
      const pageId = editor.storage?.pageId;

      const attachmentIdForSave = getDiagramAttachmentIdForSave(
        editor.state.doc,
        attachmentId,
      );
      let attachment: IAttachment;
      try {
        attachment = await uploadFile(
          drawioSVGFile,
          pageId,
          attachmentIdForSave,
        );
      } catch (err) {
        if (!attachmentIdForSave || !shouldCreateNewDiagramAttachment(err)) {
          throw err;
        }
        attachment = await uploadFile(drawioSVGFile, pageId);
      }

      updateAttributes({
        src: getDiagramAttachmentSrc(attachment),
        title: attachment.fileName,
        size: attachment.fileSize,
        attachmentId: attachment.id,
      });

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

          {selected && editor.isEditable && (
            <ActionIcon
              onClick={handleOpen}
              variant="default"
              color="gray"
              aria-label={t("Double-click to edit Draw.io diagram")}
              mx="xs"
              className="print-hide"
              style={{
                position: "absolute",
                top: 8,
                right: 8,
              }}
            >
              <IconEdit size={18} />
            </ActionIcon>
          )}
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
