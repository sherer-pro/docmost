import { type KeyboardEvent, useState } from "react";
import type { TreeApi } from "react-arborist";
import type { SpaceTreeNode } from "@/features/page/tree/types";

export function handleCreatePageKeyDown(event: KeyboardEvent) {
  if (event.key !== "Enter" && event.key !== " ") return;
  // Keep Arborist from activating the parent while its plus button has focus.
  event.stopPropagation();
  if (event.repeat) event.preventDefault();
}

export function useCreatePageAction(
  tree: TreeApi<SpaceTreeNode> | null,
  parentId: string | null = null,
) {
  const [loading, setLoading] = useState(false);

  async function createPage(clickCount: number, expand?: () => Promise<void>) {
    // A fast response can finish before the second click of a double click.
    if (!tree || loading || clickCount > 1) return;
    setLoading(true);
    try {
      if (expand) await expand();
      await tree.create({ type: "internal", parentId, index: 0 });
    } finally {
      setLoading(false);
    }
  }

  return { loading, createPage };
}
