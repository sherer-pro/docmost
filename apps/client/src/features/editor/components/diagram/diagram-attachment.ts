import api from "@/lib/api-client";

export type DiagramType = "drawio" | "excalidraw";

export function diagramVersionsPath(pageId: string, nodeId: string) {
  return `/pages/${encodeURIComponent(pageId)}/diagrams/${encodeURIComponent(nodeId)}/versions`;
}

export async function saveDiagramVersion(
  file: File,
  pageId: string | undefined,
  nodeId: string | undefined,
  type: DiagramType,
  baseAttachmentId: string | null,
) {
  if (!pageId || !nodeId) throw new Error("Missing diagram location");
  const form = new FormData();
  form.append("file", file);
  await api.post(`${diagramVersionsPath(pageId, nodeId)}/save`, form, {
    params: { type, baseAttachmentId },
    headers: { "Content-Type": "multipart/form-data" },
  });
}

export function getDiagramSaveErrorMessage(
  error: unknown,
  t: (key: string) => string,
): string {
  const response = (
    error as { response?: { data?: { code?: string; message?: string } } }
  )?.response?.data;
  if (response?.code === "diagram_version_conflict") {
    return t("The diagram changed. Reopen it and try again.");
  }
  return response?.message || t("Failed to update data");
}
