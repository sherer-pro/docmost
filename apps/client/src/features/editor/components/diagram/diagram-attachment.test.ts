import { beforeEach, describe, expect, it, vi } from "vitest";
import api from "@/lib/api-client";
import {
  getDiagramSaveErrorMessage,
  saveDiagramVersion,
} from "./diagram-attachment";

vi.mock("@/lib/api-client", () => ({ default: { post: vi.fn() } }));

describe("diagram attachment helpers", () => {
  beforeEach(() => vi.clearAllMocks());

  it("saves a new file against the version opened by the editor", async () => {
    const file = new File(["<svg/>"], "diagram.drawio.svg");
    await saveDiagramVersion(file, "page-1", "node-2", "drawio", "old-file");
    const [url, form, options] = vi.mocked(api.post).mock.calls[0];
    expect(url).toBe("/pages/page-1/diagrams/node-2/versions/save");
    expect((form as FormData).get("file")).toEqual(file);
    expect(options.params).toEqual({
      type: "drawio",
      baseAttachmentId: "old-file",
    });
  });

  it("reports a conflict without uploading a second file", async () => {
    const conflict = {
      response: { data: { code: "diagram_version_conflict" } },
    };
    vi.mocked(api.post).mockRejectedValueOnce(conflict);
    const file = new File(["<svg/>"], "diagram.excalidraw.svg");
    await expect(
      saveDiagramVersion(file, "page-1", "node-2", "excalidraw", "old-file"),
    ).rejects.toBe(conflict);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(getDiagramSaveErrorMessage(conflict, (key) => key)).toBe(
      "The diagram changed. Reopen it and try again.",
    );
  });

  it("uses the current upload error or a localized fallback", () => {
    expect(
      getDiagramSaveErrorMessage(
        { response: { data: { message: "Invalid diagram file" } } },
        (key) => key,
      ),
    ).toBe("Invalid diagram file");
    expect(getDiagramSaveErrorMessage(new Error("network"), (key) => key)).toBe(
      "Failed to update data",
    );
  });
});
