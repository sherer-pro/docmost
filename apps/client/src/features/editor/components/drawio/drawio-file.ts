import { decodeBase64ToSvgString } from "@/lib/utils";

type PreviewSize = [width: number, height: number];

export type DrawioSource = {
  xml: string;
  border?: number;
  previewSize?: PreviewSize;
};

export const newDrawioSource: DrawioSource = { xml: "", border: 24 };

const borderAttribute = "data-docmost-drawio-border";

function parseSvg(xml: string): Element | undefined {
  const root = new DOMParser().parseFromString(
    xml,
    "image/svg+xml",
  ).documentElement;
  if (
    root.localName === "svg" &&
    root.namespaceURI === "http://www.w3.org/2000/svg"
  ) {
    return root;
  }
}

function getPreviewSize(svg: Element): PreviewSize | undefined {
  const viewBox = svg
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (viewBox?.length === 4 && viewBox.every(Number.isFinite)) {
    const [, , width, height] = viewBox;
    if (width > 0 && height > 0) return [width, height];
  }
}

export async function readDrawioSource(blob: Blob): Promise<DrawioSource> {
  const prefix = (await blob.slice(0, 512).text()).trimStart();
  if (["<", "{", "["].includes(prefix[0]) || blob.type === "image/svg+xml") {
    const xml = (await blob.text()).trimStart();
    const svg = xml.startsWith("<") ? parseSvg(xml) : undefined;
    const metadata = svg?.getAttribute(borderAttribute);
    if (
      metadata &&
      /^\d+$/.test(metadata) &&
      Number.isSafeInteger(Number(metadata))
    ) {
      return { xml, border: Number(metadata) };
    }

    // Draw.io can extract the complete model, including shared images and all
    // sheets, from raw SVG. Its base64 SVG import path decodes text as Latin-1.
    const previewSize = svg && getPreviewSize(svg);
    return previewSize ? { xml, previewSize } : { xml, border: 0 };
  }

  // Keep the native data URI import path for binary formats such as PNG.
  const xml = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return { xml, border: 0 };
}

function decodeSvg(data: string): string {
  return data.startsWith("<") ? data : decodeBase64ToSvgString(data);
}

export function inferDrawioBorder(preview: PreviewSize, data: string): number {
  const svg = parseSvg(decodeSvg(data));
  const cropped = svg && getPreviewSize(svg);
  if (!cropped) return 0;

  // Compare the stored image with the same model rendered without a border.
  // Shapes used as a backdrop are already included in the cropped dimensions.
  const horizontal = preview[0] - cropped[0];
  const vertical = preview[1] - cropped[1];
  if (Math.abs(horizontal - vertical) > 2) return 0;
  return Math.max(0, Math.round(Math.min(horizontal, vertical) / 2));
}

export function prepareDrawioSvg(data: string, border: number): string {
  const svg = parseSvg(decodeSvg(data));
  if (!svg?.getAttribute("content")) {
    throw new Error("Draw.io export is missing its editable model");
  }
  svg.setAttribute(borderAttribute, String(border));
  return new XMLSerializer().serializeToString(svg);
}
