// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  inferDrawioBorder,
  newDrawioSource,
  prepareDrawioSvg,
  readDrawioSource,
} from "./drawio-file";

const model =
  '<mxfile><diagram id="one" name="Пять маршрутов заказа"/><diagram id="two" name="Второй лист"/></mxfile>';

function svg(width: number, height: number, embedded = model) {
  const content = embedded
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" content="${content}"><g/></svg>`;
}

describe("Draw.io attachments", () => {
  it.each([model, encodeURIComponent(model)])(
    "passes editable SVG as Unicode XML with its complete embedded model",
    async (embedded) => {
      const xml = svg(160, 110, embedded);
      expect(await readDrawioSource(new Blob([xml]))).toEqual({
        xml,
        previewSize: [160, 110],
      });
    },
  );

  it("uses the SVG dimensions only to recover an existing uniform border", () => {
    const cropped = svg(100, 50);
    expect(inferDrawioBorder([100, 50], cropped)).toBe(0);
    expect(inferDrawioBorder([160, 110], cropped)).toBe(30);
    expect(inferDrawioBorder([161, 110], cropped)).toBe(30);
    expect(inferDrawioBorder([200, 150], svg(200, 150))).toBe(0);
    expect(inferDrawioBorder([200, 70], cropped)).toBe(0);
  });

  it("retains the chosen border and both sheet names in its saved attachment", async () => {
    const bytes = new TextEncoder().encode(svg(148, 98));
    const base64 = btoa(
      Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
    );
    const saved = prepareDrawioSvg(
      `data:image/svg+xml;base64,${base64}`,
      newDrawioSource.border!,
    );
    const root = new DOMParser().parseFromString(
      saved,
      "image/svg+xml",
    ).documentElement;
    expect(root.getAttribute("content")).toBe(model);
    expect(await readDrawioSource(new Blob([saved]))).toEqual({
      xml: saved,
      border: 24,
    });
    const unpadded = prepareDrawioSvg(svg(100, 50), 0);
    expect(await readDrawioSource(new Blob([unpadded]))).toEqual({
      xml: unpadded,
      border: 0,
    });
  });

  it("supports raw diagram XML and retains PNG data URI imports", async () => {
    expect(await readDrawioSource(new Blob(["\uFEFF\n", model]))).toEqual({
      xml: model,
      border: 0,
    });
    const png = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], {
      type: "image/png",
    });
    expect(await readDrawioSource(png)).toEqual({
      xml: "data:image/png;base64,iVBORw0KGgo=",
      border: 0,
    });
  });

  it("rejects exports without editable diagram data", () => {
    expect(() =>
      prepareDrawioSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>',
        24,
      ),
    ).toThrow("missing its editable model");
  });
});
