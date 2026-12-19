import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  copyPageMarkdownWithComments,
  duplicatePage,
  getAllSidebarPages,
  getSidebarPages,
  uploadFile,
} from "./page-service";

const { getMock, postMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    default: {
      get: getMock,
      post: postMock,
    },
    unwrapApiResponse: (value: unknown) => {
      if (
        typeof value === "object" &&
        value !== null &&
        "data" in value &&
        "success" in value &&
        "status" in value
      ) {
        return (value as { data: unknown }).data;
      }

      return value;
    },
  };
});

describe("page-service sidebar reads", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("uses the canonical GET sidebar route", async () => {
    const params = {
      spaceId: "space-id",
      includeNodeTypes: ["page" as const, "database" as const],
    };
    getMock.mockResolvedValue({
      data: {
        items: [],
        meta: {},
      },
    });

    await expect(getSidebarPages(params)).resolves.toEqual({
      items: [],
      meta: {},
    });

    expect(getMock).toHaveBeenCalledWith(
      "/pages/sidebar-pages",
      expect.objectContaining({ params }),
    );

    const requestConfig = getMock.mock.calls[0][1];
    expect(requestConfig.paramsSerializer.serialize(params)).toBe(
      "spaceId=space-id&includeNodeTypes=page&includeNodeTypes=database",
    );
    expect(postMock).not.toHaveBeenCalledWith(
      "/pages/sidebar-pages",
      expect.anything(),
    );
  });

  it('sends the saved subpage sort instead of silently using manual order', async () => {
    const params = {pageId: 'parent', sort: 'updated' as const};
    getMock.mockResolvedValue({data: {items: [], meta: {}}});
    await getSidebarPages(params);
    expect(getMock.mock.calls[0][1].paramsSerializer.serialize(params)).toBe('pageId=parent&sort=updated');
  });

  it("resumes a failed branch without reloading successful pages", async () => {
    const progress = { pages: [], pageParams: [] };
    const params = { pageId: "parent", spaceId: "space" };
    getMock
      .mockResolvedValueOnce({
        data: { items: [{ id: "a" }], meta: { nextCursor: "two" } },
      })
      .mockRejectedValueOnce(new Error("Service unavailable"))
      .mockResolvedValueOnce({ data: { items: [{ id: "b" }], meta: {} } });
    await expect(getAllSidebarPages(params, progress)).rejects.toThrow(
      "Service unavailable",
    );
    expect(progress.pages).toHaveLength(1);
    const result = await getAllSidebarPages(params, progress);
    expect(
      result.pages.flatMap((page) => page.items.map((item) => item.id)),
    ).toEqual(["a", "b"]);
    expect(
      getMock.mock.calls.map(([, config]) => config.params.cursor),
    ).toEqual([undefined, "two", "two"]);
  });

  it("stops a cyclic child cursor without requesting the same page again", async () => {
    getMock.mockResolvedValue({
      data: { items: [], meta: { nextCursor: "loop" } },
    });
    await expect(getAllSidebarPages({ spaceId: "space-id" })).rejects.toThrow(
      "Repeated sidebar cursor",
    );
    expect(getMock).toHaveBeenCalledTimes(2);
  });

  it("paginates all sidebar pages through the canonical GET route", async () => {
    getMock
      .mockResolvedValueOnce({
        data: {
          items: [{ id: "page-1" }],
          meta: { nextCursor: "cursor-2" },
        },
      })
      .mockResolvedValueOnce({
        data: {
          items: [{ id: "page-2" }],
          meta: { nextCursor: null },
        },
      });

    await expect(getAllSidebarPages({ spaceId: "space-id" })).resolves.toEqual({
      pageParams: [undefined, "cursor-2"],
      pages: [
        { items: [{ id: "page-1" }], meta: { nextCursor: "cursor-2" } },
        { items: [{ id: "page-2" }], meta: { nextCursor: null } },
      ],
    });

    expect(getMock).toHaveBeenNthCalledWith(
      1,
      "/pages/sidebar-pages",
      expect.objectContaining({
        params: { spaceId: "space-id", cursor: undefined },
      }),
    );
    expect(getMock).toHaveBeenNthCalledWith(
      2,
      "/pages/sidebar-pages",
      expect.objectContaining({
        params: { spaceId: "space-id", cursor: "cursor-2" },
      }),
    );

    expect(
      getMock.mock.calls[0][1].paramsSerializer.serialize({
        spaceId: "space-id",
      }),
    ).toBe("spaceId=space-id");
    expect(
      getMock.mock.calls[1][1].paramsSerializer.serialize({
        spaceId: "space-id",
        cursor: "cursor-2",
      }),
    ).toBe("spaceId=space-id&cursor=cursor-2");
  });
});

describe("page-service copyPageMarkdownWithComments", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("requests markdown with comments for a page", async () => {
    postMock.mockResolvedValue({
      data: {
        markdown: "# Page\n\nBody\n\n---\n\n## Comments",
      },
    });

    await expect(copyPageMarkdownWithComments("page-1")).resolves.toBe(
      "# Page\n\nBody\n\n---\n\n## Comments",
    );
    expect(postMock).toHaveBeenCalledWith(
      "/pages/actions/copy-markdown-with-comments",
      { pageId: "page-1" },
    );
  });
});

describe("page-service duplicatePage", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("reuses a hashed idempotency lease after an ambiguous failure", async () => {
    postMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ data: { id: "copy-1" } });
    const request = { pageId: "page-1", spaceId: "space-1" };

    await expect(duplicatePage(request)).rejects.toThrow("network");
    await expect(duplicatePage(request)).resolves.toEqual({ id: "copy-1" });

    expect(postMock).toHaveBeenNthCalledWith(1, "/pages/duplicate", request, {
      headers: { "Idempotency-Key": expect.any(String) },
    });
    expect(postMock.mock.calls[1][2].headers["Idempotency-Key"]).toBe(
      postMock.mock.calls[0][2].headers["Idempotency-Key"],
    );
  });
});

describe("page-service uploadFile", () => {
  const attachment = {
    id: "attachment-id",
    fileName: "diagram.drawio.svg",
    filePath: "workspace-id/files/attachment-id/diagram.drawio.svg",
    fileSize: 1135,
    fileExt: ".svg",
    mimeType: "image/svg+xml",
    type: "file",
    creatorId: "user-id",
    pageId: "page-id",
    spaceId: "space-id",
    workspaceId: "workspace-id",
    createdAt: "2026-06-18T12:53:32.992Z",
    updatedAt: "2026-06-18T12:53:32.992Z",
    deletedAt: null,
  };

  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("returns raw attachment responses from multipart upload endpoints", async () => {
    postMock.mockResolvedValue(attachment);

    const file = new File(["<svg></svg>"], "diagram.drawio.svg", {
      type: "image/svg+xml",
    });

    await expect(uploadFile(file, "page-id")).resolves.toBe(attachment);

    expect(postMock).toHaveBeenCalledWith(
      "/attachments/actions/upload-file",
      expect.any(FormData),
      {
        params: { pageId: "page-id" },
        headers: {
          "Content-Type": "multipart/form-data",
        },
      },
    );
    const formData = postMock.mock.calls[0][1] as FormData;
    expect(formData.get("pageId")).toBe("page-id");
    expect(formData.get("file")).toBe(file);
  });

  it("still supports wrapped attachment responses", async () => {
    postMock.mockResolvedValue({
      data: attachment,
      success: true,
      status: 200,
    });

    const file = new File(["<svg></svg>"], "diagram.drawio.svg", {
      type: "image/svg+xml",
    });

    await expect(uploadFile(file, "page-id", "attachment-id")).resolves.toBe(
      attachment,
    );

    const formData = postMock.mock.calls[0][1] as FormData;
    expect(formData.get("attachmentId")).toBe("attachment-id");
  });
});
