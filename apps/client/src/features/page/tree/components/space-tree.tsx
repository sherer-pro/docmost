import {
  NodeApi,
  NodeRendererProps,
  RowRendererProps,
  Tree,
  TreeApi,
  SimpleTree,
} from "react-arborist";
import { useDragDropManager } from "react-dnd";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { treeApiAtom } from "@/features/page/tree/atoms/tree-api-atom.ts";
import {
  fetchAllAncestorChildren,
  useGetRootSidebarPagesQuery,
  usePageQuery,
  useUpdatePageMutation,
} from "@/features/page/queries/page-query.ts";
import {
  forwardRef,
  type ForwardedRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import classes from "@/features/page/tree/styles/tree.module.css";
import {
  Badge,
  Box,
  Button,
  Loader,
  Menu,
  rem,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconChevronDown,
  IconChevronRight,
  IconPointFilled,
  IconFileDatabase,
  IconDotsVertical,
  IconFileDescription,
  IconFileExport,
  IconLink,
  IconPlus,
  IconTrash,
  IconUsersGroup,
} from "@tabler/icons-react";
import { treeDataAtom } from "@/features/page/tree/atoms/tree-data-atom.ts";
import clsx from "clsx";
import EmojiPicker from "@/components/ui/emoji-picker.tsx";
import { useTreeMutation } from "@/features/page/tree/hooks/use-tree-mutation.ts";
import {
  handleCreatePageKeyDown,
  useCreatePageAction,
} from "@/features/page/tree/hooks/use-create-page-action";
import {
  appendNodeChildren,
  buildTree,
  buildTreeWithChildren,
  insertDatabaseRowNode,
  mergeTreeNodeMetadata,
  mergeRootTrees,
  resolveActiveTreeSlug,
  setTreeNodeHasChildren,
  updateTreeNodeIcon,
} from "@/features/page/tree/utils/utils.ts";
import {
  areAllTreeNodesExpanded,
  getExpandableTreeNodeIds,
  loadTreeRecursively,
  updateTreeNodesOpenState,
} from "@/features/page/tree/utils/bulk-tree.ts";
import { shouldPublishTreeApi } from "@/features/page/tree/utils/tree-api-ref.ts";
import { SpaceTreeNode } from "@/features/page/tree/types.ts";
import {
  getPageBreadcrumbs,
  getPageById,
  getSidebarPages,
  type SidebarProgress,
} from "@/features/page/services/page-service.ts";
import { IPage } from "@/features/page/types/page.types.ts";
import { queryClient } from "@/lib/query-client.ts";
import {
  useDisclosure,
  useElementSize,
  useMediaQuery,
  useMergedRef,
} from "@mantine/hooks";
import { useClipboard } from "@/hooks/use-clipboard";
import { dfs } from "react-arborist/dist/module/utils";
import { useQueryEmit } from "@/features/websocket/use-query-emit.ts";
import {
  buildDatabaseNodeUrl,
  buildPageUrl,
} from "@/features/page/page.utils.ts";
import { resolvePageDatabaseIds } from "@/features/page/page-id-adapter.ts";
import { notifications } from "@mantine/notifications";
import { getAppUrl } from "@/lib/config.ts";
import { extractPageSlugId } from "@/lib";
import { useDeletePageModal } from "@/features/page/hooks/use-delete-page-modal.tsx";
import { useTranslation } from "react-i18next";
import ExportModal from "@/components/common/export-modal";
import MovePageModal from "../../components/move-page-modal.tsx";
import { mobileSidebarAtom } from "@/components/layouts/global/hooks/atoms/sidebar-atom.ts";
import { useToggleSidebar } from "@/components/layouts/global/hooks/hooks/use-toggle-sidebar.ts";
import { useSpaceQuery } from "@/features/space/queries/space-query.ts";
import CopyPageModal from "../../components/copy-page-modal.tsx";
import { duplicatePage } from "../../services/page-service.ts";
import { StatusIndicator } from "@/components/ui/status-indicator.tsx";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon.tsx";
import { useCreateDatabaseRowMutation } from "@/features/database/queries/database-table-query.ts";
import { useUpdateDatabaseMutation } from "@/features/database/queries/database-query.ts";
import { PAGE_QUERY_KEYS } from "@/features/page/queries/query-keys.ts";
import { invalidateSidebarTree } from "@/features/page/queries/cache-invalidation.ts";
import PageAccessModal from "../../components/page-access-modal.tsx";
import { supportsPageAccessEntity } from "@/features/page/utils/page-access-ui.ts";
import { userAtom } from "@/features/user/atoms/current-user-atom.ts";
import { PageEditMode } from "@/features/user/types/user.types.ts";
import { buildPageEditModeByPageId } from "@/features/user/utils/page-edit-mode.ts";
import { PageOperationMenuItems } from "../../components/page-operation-menu-items.tsx";
import {
  getOpenTreeNodesForSpace,
  isOpenStateEqual,
  openTreeNodesBySpaceAtom,
  updateOpenTreeNodesForSpace,
} from "@/features/page/tree/atoms/open-tree-nodes-atom.ts";
import {
  canExportDocument,
  hasFullSpaceAccess,
} from "@/features/space/permissions/export-access.ts";
import {
  aiActivityAtom,
  aiUnreadRunsAtom,
} from "@/features/ai/atoms/ai-atoms.ts";
import { isAiActivityActive } from "@/features/ai/utils/ai-activity.ts";

interface SpaceTreeProps {
  spaceId: string;
  readOnly: boolean;
  onBulkStateChange?: (state: SpaceTreeBulkState) => void;
}

export interface SpaceTreeHandle {
  toggleAll: () => void;
}

export interface SpaceTreeBulkState {
  ready: boolean;
  busy: boolean;
  canToggle: boolean;
  allExpanded: boolean;
}

interface PendingBulkOpen {
  operationId: number;
  nodeIds: string[];
  hasFailures: boolean;
}

const TREE_ACTION_SIZE = 32;
const TREE_ACTION_ICON_SIZE = 16;

function SpaceTreeComponent(
  { spaceId, readOnly, onBulkStateChange }: SpaceTreeProps,
  ref: ForwardedRef<SpaceTreeHandle>,
) {
  const { t } = useTranslation();
  const dndManager = useDragDropManager();
  const { pageSlug, databaseSlug } = useParams();
  const activeTreeSlug = resolveActiveTreeSlug({ pageSlug, databaseSlug });
  const { data, setData, controllers } =
    useTreeMutation<SpaceTreeNode>(spaceId);
  const {
    data: pagesData,
    hasNextPage,
    fetchNextPage,
    isFetching,
    isError,
    isFetchNextPageError,
    refetch,
  } = useGetRootSidebarPagesQuery({
    spaceId,
  });
  const setTreeApi = useSetAtom(treeApiAtom);
  const treeApiRef = useRef<TreeApi<SpaceTreeNode> | null>(null);
  const revealedActiveNodeRef = useRef<{
    nodeId: string;
    treeApi: TreeApi<SpaceTreeNode>;
  } | null>(null);
  const bulkOperationIdRef = useRef(0);
  const isBulkToggleRef = useRef(false);
  const [isTreeReady, setIsTreeReady] = useState(false);
  const [isBulkBusy, setIsBulkBusy] = useState(false);
  const [pendingBulkOpen, setPendingBulkOpen] =
    useState<PendingBulkOpen | null>(null);
  const [openTreeNodesBySpace, setOpenTreeNodesBySpace] = useAtom(
    openTreeNodesBySpaceAtom,
  );
  const openTreeNodes = useMemo(
    () => getOpenTreeNodesForSpace(openTreeNodesBySpace, spaceId),
    [openTreeNodesBySpace, spaceId],
  );
  const rootElement = useRef<HTMLDivElement>();
  const [isRootReady, setIsRootReady] = useState(false);
  const { ref: sizeRef, width, height } = useElementSize();
  const rowHeight = useMediaQuery("(max-width: 48em), (pointer: coarse)")
    ? 46
    : 34;
  const mergedRef = useMergedRef((element) => {
    rootElement.current = element;
    if (element && !isRootReady) {
      setIsRootReady(true);
    }
  }, sizeRef);
  const [isDataLoaded, setIsDataLoaded] = useState(false);
  const loadingBranches = useRef(new Map<string, SidebarProgress>());
  const interrupted = useRef(new Map<string, SidebarProgress>());
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);
  const spaceIdRef = useRef(spaceId);
  spaceIdRef.current = spaceId;
  const { data: currentPage } = usePageQuery({
    pageId: extractPageSlugId(activeTreeSlug),
  });
  const activeTreeNodeId = activeTreeSlug ? currentPage?.id : undefined;
  const { data: space } = useSpaceQuery(spaceId);
  const [user] = useAtom(userAtom);
  const fullSpaceAccess = hasFullSpaceAccess({
    workspaceRole: user?.role,
    spaceRole: space?.membership?.role,
  });
  const isStatusFieldEnabled = !!space?.settings?.documentFields?.status;

  useEffect(() => {
    setIsDataLoaded(false);
    interrupted.current.clear();
    loadingBranches.current.clear();
    setFailedIds([]);
    bulkOperationIdRef.current += 1;
    isBulkToggleRef.current = false;
    setIsBulkBusy(false);
    setPendingBulkOpen(null);
  }, [spaceId]);

  const loadBranch = useCallback(
    async (pageId: string, retry = false) => {
      const previous = interrupted.current.get(pageId);
      // Manual expansion and active-page recovery may share a fetchQuery.
      // Keep one progress object so both see the same last successful cursor.
      const progress = previous ??
        loadingBranches.current.get(pageId) ?? { pages: [], pageParams: [] };
      if (!previous || retry) {
        loadingBranches.current.set(pageId, progress);
        try {
          const children = await fetchAllAncestorChildren(
            {
              pageId,
              spaceId,
              includeNodeTypes: ["page", "database", "databaseRow"],
            },
            progress,
          );
          if (
            spaceIdRef.current === spaceId &&
            interrupted.current.delete(pageId)
          ) {
            setFailedIds([...interrupted.current.keys()]);
          }
          return children;
        } catch {
          if (spaceIdRef.current !== spaceId) return [];
          interrupted.current.set(pageId, progress);
          setFailedIds([...interrupted.current.keys()]);
        } finally {
          if (loadingBranches.current.get(pageId) === progress)
            loadingBranches.current.delete(pageId);
        }
      }
      return buildTree(progress.pages.flatMap((page) => page.items));
    },
    [spaceId],
  );

  const loadChildren = useCallback(
    async (pageId: string, retry = false) => {
      if (!retry && interrupted.current.has(pageId)) return;
      const children = await loadBranch(pageId, retry);
      if (spaceIdRef.current !== spaceId) return;
      setData((current) => appendNodeChildren(current, pageId, children));
    },
    [loadBranch, setData, spaceId],
  );

  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetching && !isError && !isBulkBusy) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [hasNextPage, isFetching, isError, isBulkBusy, fetchNextPage]);

  useEffect(() => {
    if (!pagesData?.pages) return;
    const treeData = buildTree(pagesData.pages.flatMap((page) => page.items));
    setData((prev) =>
      prev[0]?.spaceId === spaceId ? mergeRootTrees(prev, treeData) : treeData,
    );
    setIsDataLoaded(true);
    // A server page can be empty after access filtering.
    if (treeData.length === 0) loadMore();
  }, [pagesData, spaceId, setData]);

  useEffect(() => {
    if (!isDataLoaded || !isTreeReady || !activeTreeNodeId) {
      return;
    }

    let isCancelled = false;

    const restoreActiveNode = async () => {
      const existingNode = dfs(treeApiRef.current?.root, activeTreeNodeId);
      if (existingNode) {
        return;
      }

      const ancestors = await queryClient.fetchQuery({
        queryKey: PAGE_QUERY_KEYS.breadcrumbs(activeTreeNodeId),
        queryFn: () => getPageBreadcrumbs(activeTreeNodeId),
        staleTime: 30_000,
      });
      if (
        isCancelled ||
        spaceIdRef.current !== spaceId ||
        !ancestors?.length ||
        ancestors[0].spaceId !== spaceId
      ) {
        return;
      }

      // Stop paging as soon as the active branch is available.
      if (
        !pagesData?.pages.some((page) =>
          page.items.some((item) => item.id === ancestors[0].id),
        )
      ) {
        loadMore();
        return;
      }
      if (ancestors.length === 1) return;

      let flatTreeItems = buildTree(ancestors);
      const ancestorChildren = await Promise.all(
        ancestors
          .filter((ancestor: IPage) => ancestor.id !== activeTreeNodeId)
          .map((ancestor: IPage) => loadBranch(ancestor.id)),
      );

      if (isCancelled || spaceIdRef.current !== spaceId) {
        return;
      }

      ancestorChildren.forEach((children) => {
        flatTreeItems = mergeTreeNodeMetadata(flatTreeItems, children);
      });

      const ancestorsTree = buildTreeWithChildren(flatTreeItems);
      const rootChild = ancestorsTree[0];
      if (!rootChild) {
        return;
      }

      setData((currentData) =>
        appendNodeChildren(currentData, rootChild.id, rootChild.children),
      );
    };

    restoreActiveNode().catch((error) => {
      if (!isCancelled) {
        console.error("Failed to restore the active sidebar tree node:", error);
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [
    activeTreeNodeId,
    isDataLoaded,
    isTreeReady,
    setData,
    spaceId,
    pagesData,
    isError,
    loadBranch,
  ]);

  useEffect(() => {
    if (!isDataLoaded || !isTreeReady || !activeTreeNodeId) {
      revealedActiveNodeRef.current = null;
      return;
    }

    const treeApi = treeApiRef.current;
    if (!treeApi || !dfs(treeApi.root, activeTreeNodeId)) {
      revealedActiveNodeRef.current = null;
      return;
    }

    if (
      revealedActiveNodeRef.current?.nodeId === activeTreeNodeId &&
      revealedActiveNodeRef.current.treeApi === treeApi
    ) {
      return;
    }

    revealedActiveNodeRef.current = { nodeId: activeTreeNodeId, treeApi };
    void treeApi.scrollTo(activeTreeNodeId, "auto");
  }, [activeTreeNodeId, data, isDataLoaded, isTreeReady]);

  // Clean up tree API on unmount
  useEffect(() => {
    return () => {
      bulkOperationIdRef.current += 1;
      setTreeApi(null);
    };
  }, [setTreeApi]);

  const filteredData = useMemo(
    () => data.filter((node) => node?.spaceId === spaceId),
    [data, spaceId],
  );

  const expandableNodeIds = useMemo(
    () => getExpandableTreeNodeIds(filteredData),
    [filteredData],
  );
  const allExpanded = useMemo(
    () =>
      !hasNextPage && areAllTreeNodesExpanded(expandableNodeIds, openTreeNodes),
    [expandableNodeIds, openTreeNodes, hasNextPage],
  );
  const canToggle =
    isDataLoaded &&
    isTreeReady &&
    !isError &&
    (hasNextPage || expandableNodeIds.length > 0);

  const handleTreeRef = useCallback(
    (treeApi: TreeApi<SpaceTreeNode> | null) => {
      if (!shouldPublishTreeApi(treeApiRef.current, treeApi)) {
        return;
      }

      treeApiRef.current = treeApi;
      setIsTreeReady(true);
      setTreeApi(treeApi);
    },
    [setTreeApi],
  );

  const applyBulkOpenState = useCallback(
    (nodeIds: string[], isOpen: boolean) => {
      const treeApi = treeApiRef.current;
      if (!treeApi) {
        return;
      }

      const availableNodeIds = nodeIds.filter((nodeId) =>
        dfs(treeApi.root, nodeId),
      );
      isBulkToggleRef.current = true;

      try {
        for (const nodeId of availableNodeIds) {
          if (isOpen) {
            treeApi.open(nodeId);
          } else {
            treeApi.close(nodeId);
          }
        }

        setOpenTreeNodesBySpace((previousValue) => {
          const previousOpenState = getOpenTreeNodesForSpace(
            previousValue,
            spaceId,
          );
          const nextOpenState = updateTreeNodesOpenState(
            previousOpenState,
            availableNodeIds,
            isOpen,
          );

          if (isOpenStateEqual(previousOpenState, nextOpenState)) {
            return previousValue;
          }

          return updateOpenTreeNodesForSpace(
            previousValue,
            spaceId,
            nextOpenState,
          );
        });
      } finally {
        isBulkToggleRef.current = false;
      }
    },
    [setOpenTreeNodesBySpace, spaceId],
  );

  const collapseAll = useCallback(() => {
    bulkOperationIdRef.current += 1;
    setPendingBulkOpen(null);
    setIsBulkBusy(false);
    applyBulkOpenState(expandableNodeIds, false);
  }, [applyBulkOpenState, expandableNodeIds]);

  const expandAll = useCallback(async () => {
    if (!canToggle || isBulkBusy) {
      return;
    }

    const operationId = bulkOperationIdRef.current + 1;
    bulkOperationIdRef.current = operationId;
    setIsBulkBusy(true);

    const isCancelled = () =>
      bulkOperationIdRef.current !== operationId ||
      spaceIdRef.current !== spaceId;

    let roots = filteredData;
    if (hasNextPage) {
      // Only an explicit Expand all needs every root before walking the tree.
      let next = await fetchNextPage({ cancelRefetch: false });
      while (!isCancelled() && !next.isError && next.hasNextPage) {
        next = await fetchNextPage({ cancelRefetch: false });
      }
      if (isCancelled()) return;
      if (next.isError || !next.data) {
        setIsBulkBusy(false);
        return;
      }
      roots = mergeRootTrees(
        filteredData,
        buildTree(next.data.pages.flatMap((page) => page.items)),
      );
    }

    const result = await loadTreeRecursively(
      roots,
      (node) => loadBranch(node.id),
      {
        isCancelled,
        onChildrenLoaded: (parentId, children) => {
          if (isCancelled()) {
            return;
          }

          setData((currentTree) => {
            const treeWithChildren = appendNodeChildren(
              currentTree,
              parentId,
              children,
            );

            return children.length === 0 && !interrupted.current.has(parentId)
              ? setTreeNodeHasChildren(treeWithChildren, parentId, false)
              : treeWithChildren;
          });
        },
      },
    );

    if (result.cancelled || isCancelled()) {
      return;
    }

    if (result.expandableNodeIds.length === 0) {
      if (result.failedNodeIds.length > 0) {
        notifications.show({
          message: t("Failed to load subpages"),
          color: "red",
        });
      }

      setIsBulkBusy(false);
      return;
    }

    setPendingBulkOpen({
      operationId,
      nodeIds: result.expandableNodeIds,
      hasFailures: result.failedNodeIds.length > 0,
    });
  }, [
    canToggle,
    filteredData,
    isBulkBusy,
    loadBranch,
    setData,
    spaceId,
    t,
    hasNextPage,
    fetchNextPage,
  ]);

  useEffect(() => {
    if (!pendingBulkOpen) {
      return;
    }

    const animationFrame = window.requestAnimationFrame(() => {
      if (
        bulkOperationIdRef.current !== pendingBulkOpen.operationId ||
        spaceIdRef.current !== spaceId
      ) {
        return;
      }

      applyBulkOpenState(pendingBulkOpen.nodeIds, true);

      if (pendingBulkOpen.hasFailures) {
        notifications.show({
          message: t("Failed to load subpages"),
          color: "red",
        });
      }

      setPendingBulkOpen(null);
      setIsBulkBusy(false);
    });

    return () => window.cancelAnimationFrame(animationFrame);
  }, [applyBulkOpenState, data, pendingBulkOpen, spaceId, t]);

  useImperativeHandle(
    ref,
    () => ({
      toggleAll: () => {
        if (!canToggle || isBulkBusy) {
          return;
        }

        if (allExpanded) {
          collapseAll();
        } else {
          void expandAll();
        }
      },
    }),
    [allExpanded, canToggle, collapseAll, expandAll, isBulkBusy],
  );

  useEffect(() => {
    onBulkStateChange?.({
      ready: isDataLoaded && isTreeReady,
      busy: isBulkBusy,
      canToggle,
      allExpanded,
    });
  }, [
    allExpanded,
    canToggle,
    isBulkBusy,
    isDataLoaded,
    isTreeReady,
    onBulkStateChange,
  ]);

  return (
    <div ref={mergedRef} className={classes.treeContainer}>
      {isDataLoaded &&
        !isError &&
        !hasNextPage &&
        filteredData.length === 0 && (
          <Text size="xs" c="dimmed" py="xs" px="sm">
            {t("No pages yet")}
          </Text>
        )}
      {isRootReady && rootElement.current && (
        <Tree
          key={spaceId}
          data={filteredData}
          disableDrag={readOnly}
          disableDrop={readOnly}
          disableEdit={readOnly}
          {...controllers}
          width={width}
          height={Math.max(
            0,
            height -
              (isError || hasNextPage ? rowHeight : 0) -
              (failedIds.length ? 32 : 0),
          )}
          onScroll={({ scrollOffset, scrollDirection }) => {
            const count = treeApiRef.current?.visibleNodes.length ?? 0;
            if (
              scrollDirection === "forward" &&
              scrollOffset > 0 &&
              scrollOffset + height >= (count - 5) * rowHeight
            )
              loadMore();
          }}
          ref={handleTreeRef}
          openByDefault={false}
          disableMultiSelection={true}
          selection={activeTreeNodeId}
          className={classes.tree}
          rowClassName={classes.row}
          renderRow={AccessibleTreeRow}
          rowHeight={rowHeight}
          overscanCount={10}
          dndRootElement={rootElement.current}
          dndManager={dndManager}
          onToggle={() => {
            if (isBulkToggleRef.current) {
              return;
            }

            const nextOpenState = treeApiRef.current?.openState ?? {};

            setOpenTreeNodesBySpace((previousValue) => {
              const previousOpenState = getOpenTreeNodesForSpace(
                previousValue,
                spaceId,
              );
              // We update atom only if the state has actually changed,
              // otherwise we get “self-sustaining” updates for large branches.
              if (isOpenStateEqual(previousOpenState, nextOpenState)) {
                return previousValue;
              }

              return updateOpenTreeNodesForSpace(
                previousValue,
                spaceId,
                nextOpenState,
              );
            });
          }}
          initialOpenState={openTreeNodes}
        >
          {(props) => (
            <Node
              {...props}
              loadChildren={loadChildren}
              isStatusFieldEnabled={isStatusFieldEnabled}
              fullSpaceAccess={fullSpaceAccess}
            />
          )}
        </Tree>
      )}
      {failedIds.length > 0 && (
        <Button
          fullWidth
          h={32}
          size="compact-xs"
          variant="light"
          loading={retrying}
          disabled={isBulkBusy}
          onClick={async () => {
            setRetrying(true);
            try {
              await Promise.all(failedIds.map((id) => loadChildren(id, true)));
            } finally {
              setRetrying(false);
            }
          }}
        >
          {t("Failed to load subpages")}. {t("Retry")}
        </Button>
      )}
      {(isError || hasNextPage) && (
        <Button
          fullWidth
          size="compact-xs"
          h={rowHeight}
          variant="subtle"
          loading={isFetching}
          disabled={isBulkBusy}
          onClick={() => {
            if (!isError) loadMore();
            else if (isFetchNextPageError)
              void fetchNextPage({ cancelRefetch: false });
            else void refetch();
          }}
        >
          {isError
            ? `${t("Failed to load subpages")}. ${t("Retry")}`
            : t("Load more")}
        </Button>
      )}
    </div>
  );
}

const SpaceTree = forwardRef(SpaceTreeComponent);

SpaceTree.displayName = "SpaceTree";

export default SpaceTree;

interface NodeProps extends NodeRendererProps<SpaceTreeNode> {
  loadChildren: (pageId: string) => Promise<void>;
  isStatusFieldEnabled: boolean;
  fullSpaceAccess: boolean;
}

function AccessibleTreeRow({
  node,
  attrs,
  innerRef,
  children,
}: RowRendererProps<SpaceTreeNode>) {
  const { t } = useTranslation();
  const hasExpandableChildren =
    (node.children?.length ?? 0) > 0 || Boolean(node.data.hasChildren);

  return (
    <div
      {...attrs}
      ref={innerRef}
      aria-label={node.data.name?.trim() || t("Untitled")}
      aria-expanded={hasExpandableChildren ? node.isOpen : undefined}
      onFocus={(event) => event.stopPropagation()}
      onClick={node.handleClick}
    >
      {children}
    </div>
  );
}

function Node({
  loadChildren,
  node,
  style,
  dragHandle,
  tree,
  isStatusFieldEnabled,
  fullSpaceAccess,
}: NodeProps) {
  const { t } = useTranslation();
  const updatePageMutation = useUpdatePageMutation();
  const updateDatabaseMutation = useUpdateDatabaseMutation(
    node.data.spaceId,
    node.data.databaseId ?? node.id,
  );
  const [, setTreeData] = useAtom(treeDataAtom);
  const emit = useQueryEmit();
  const { spaceSlug } = useParams();
  const navigate = useNavigate();
  const timerRef = useRef(null);
  const [mobileSidebarOpened] = useAtom(mobileSidebarAtom);
  const aiActivities = useAtomValue(aiActivityAtom);
  const aiUnreadRuns = useAtomValue(aiUnreadRunsAtom);
  const toggleMobileSidebar = useToggleSidebar(mobileSidebarAtom);
  const nodeCapabilities = node.data.access?.capabilities;
  const canWriteNode =
    nodeCapabilities?.canWrite ?? !(tree.props.disableEdit as boolean);
  const canCreateChildNode =
    nodeCapabilities?.canCreateChild ?? !(tree.props.disableEdit as boolean);
  const canMoveDeleteShareNode =
    nodeCapabilities?.canMoveDeleteShare ??
    !(tree.props.disableEdit as boolean);
  const canManageAccessNode = nodeCapabilities?.canManageAccess ?? false;
  const hasActiveAiRun = Object.values(aiActivities).some(
    (item) => item.pageId === node.data.id && isAiActivityActive(item),
  );
  const aiUnreadCount = aiUnreadRuns[node.data.id] ?? 0;

  const prefetchPage = () => {
    timerRef.current = setTimeout(async () => {
      const page = await queryClient.fetchQuery({
        queryKey: PAGE_QUERY_KEYS.page(node.data.id),
        queryFn: () => getPageById({ pageId: node.data.id }),
        staleTime: 5 * 60 * 1000,
      });
      if (page?.slugId) {
        queryClient.setQueryData(PAGE_QUERY_KEYS.page(page.slugId), page);
      }
    }, 150);
  };

  const cancelPagePrefetch = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  async function handleLoadChildren(node: NodeApi<SpaceTreeNode>) {
    if (!node.data.hasChildren) return;

    // If children have already been loaded locally, a repeated request is not needed.
    // This is especially important for long lists: extra appendChildren
    // leads to constant tree updates and UI degradation.
    if (node.children && node.children.length > 0) {
      return;
    }

    await loadChildren(node.data.id);
  }

  const handleUpdateNodeIcon = (nodeId: string, newIcon: string | null) => {
    setTreeData((currentTree) =>
      updateTreeNodeIcon(currentTree, nodeId, newIcon),
    );
  };

  const handleEmojiIconClick = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const emitIconUpdate = (
    icon: string | null,
    parentPageId?: string | null,
  ) => {
    setTimeout(() => {
      emit({
        operation: "updateOne",
        spaceId: node.data.spaceId,
        entity: ["pages"],
        id: node.id,
        payload: {
          icon,
          parentPageId: parentPageId ?? node.data.parentPageId ?? null,
        },
      });
    }, 50);
  };

  const persistNodeIcon = async (icon: string | null) => {
    if (node.data.nodeType === "database") {
      await updateDatabaseMutation.mutateAsync({ icon });
      emitIconUpdate(icon, node.data.parentPageId);
      return;
    }

    if (node.data.nodeType !== "page" && node.data.nodeType !== "databaseRow") {
      return;
    }

    const updatedPage = await updatePageMutation.mutateAsync({
      pageId: node.id,
      icon,
    });
    emitIconUpdate(icon, updatedPage.parentPageId);
  };

  const handleEmojiSelect = (emoji: { native: string }) => {
    const previousIcon = node.data.icon ?? null;
    const nextIcon = emoji.native;

    handleUpdateNodeIcon(node.id, nextIcon);

    persistNodeIcon(nextIcon).catch(() => {
      handleUpdateNodeIcon(node.id, previousIcon);
      notifications.show({
        message: "An error occurred",
        color: "red",
      });
    });
  };

  const handleRemoveEmoji = () => {
    const previousIcon = node.data.icon ?? null;

    handleUpdateNodeIcon(node.id, null);

    persistNodeIcon(null).catch(() => {
      handleUpdateNodeIcon(node.id, previousIcon);
      notifications.show({
        message: "An error occurred",
        color: "red",
      });
    });
  };

  if (
    node.willReceiveDrop &&
    node.isClosed &&
    (node.children.length > 0 || node.data.hasChildren)
  ) {
    handleLoadChildren(node);
    setTimeout(() => {
      if (node.state.willReceiveDrop) {
        node.open();
      }
    }, 650);
  }

  /**
   * Unified routing by node discriminator:
   * - page -> /p/:slug
   * - database -> /db/:slug
   */
  const pageUrl =
    node.data.nodeType === "database"
      ? (() => {
          const resolvedIds = resolvePageDatabaseIds({
            pageId: node.data.id,
            slugId: node.data.slugId,
            databaseId: node.data.databaseId,
          });

          return buildDatabaseNodeUrl({
            spaceSlug,
            pageSlugId: resolvedIds.slugId,
            pageTitle: node.data.name,
          });
        })()
      : buildPageUrl(spaceSlug, node.data.slugId ?? "", node.data.name);

  const canOpenNode =
    node.data.nodeType === "page" ||
    node.data.nodeType === "database" ||
    node.data.nodeType === "databaseRow";

  return (
    <>
      <Box
        style={style}
        className={clsx(classes.node, node.state)}
        component={Link}
        to={pageUrl}
        // @ts-ignore
        ref={dragHandle}
        onClick={(event) => {
          if (!canOpenNode) {
            event.preventDefault();
            return;
          }

          if (node.data.nodeType === "database") {
            event.preventDefault();
            navigate(pageUrl);
          }

          if (mobileSidebarOpened) {
            toggleMobileSidebar();
          }
        }}
        onMouseEnter={
          node.data.nodeType !== "database" ? prefetchPage : undefined
        }
        onMouseLeave={
          node.data.nodeType !== "database" ? cancelPagePrefetch : undefined
        }
      >
        <PageArrow node={node} onExpandTree={() => handleLoadChildren(node)} />

        <div onClick={handleEmojiIconClick} style={{ marginRight: "4px" }}>
          <EmojiPicker
            onEmojiSelect={handleEmojiSelect}
            icon={
              node.data.icon ? (
                node.data.icon
              ) : node.data.nodeType === "database" ? (
                <IconFileDatabase size="18" />
              ) : (
                <IconFileDescription size="18" />
              )
            }
            readOnly={!canWriteNode}
            removeEmojiAction={handleRemoveEmoji}
          />
        </div>

        <span className={classes.text}>
          {node.data.name?.trim() || t("Untitled")}
        </span>

        {hasActiveAiRun && (
          <Tooltip label={t("ai.ux.activityRunning")}>
            <Loader
              size={12}
              className={classes.aiActivityIndicator}
              aria-label={t("ai.ux.activityRunning")}
            />
          </Tooltip>
        )}
        {aiUnreadCount > 0 && (
          <Tooltip label={t("ai.ux.activityCompleted")}>
            <Badge
              circle
              size="xs"
              className={classes.aiUnreadIndicator}
              aria-label={t("ai.ux.activityCompleted")}
            >
              {Math.min(aiUnreadCount, 9)}
            </Badge>
          </Tooltip>
        )}

        {isStatusFieldEnabled && node.data.status && (
          <StatusIndicator
            status={node.data.status}
            className={classes.statusIndicator}
          />
        )}

        <div className={classes.actions}>
          <NodeMenu
            node={node}
            treeApi={tree}
            spaceId={node.data.spaceId}
            canMoveDeleteShare={canMoveDeleteShareNode}
            canManageAccess={canManageAccessNode}
            fullSpaceAccess={fullSpaceAccess}
          />

          {canCreateChildNode &&
            (node.data.nodeType === "page" ||
              node.data.nodeType === "database") && (
              <CreateNode
                node={node}
                treeApi={tree}
                onExpandTree={() => handleLoadChildren(node)}
              />
            )}
        </div>
      </Box>
    </>
  );
}

interface CreateNodeProps {
  node: NodeApi<SpaceTreeNode>;
  treeApi: TreeApi<SpaceTreeNode>;
  onExpandTree: () => Promise<void>;
}

function CreateNode({ node, treeApi, onExpandTree }: CreateNodeProps) {
  const { t } = useTranslation();
  const { spaceSlug } = useParams();
  const navigate = useNavigate();
  const [treeData, setTreeData] = useAtom(treeDataAtom);
  const [user, setUser] = useAtom(userAtom);
  const emit = useQueryEmit();
  const createDatabaseRowMutation = useCreateDatabaseRowMutation(
    node.data.databaseId ?? node.data.id,
  );
  const { loading, createPage } = useCreatePageAction(treeApi, node.id);

  async function handleCreateDatabaseRow() {
    if (createDatabaseRowMutation.isPending) {
      return;
    }

    const createdRow = await createDatabaseRowMutation.mutateAsync({
      parentPageId: node.id,
    });
    if (user) {
      setUser({
        ...user,
        settings: {
          ...user.settings,
          preferences: {
            ...user.settings?.preferences,
            pageEditModeByPageId: buildPageEditModeByPageId(
              user.settings?.preferences?.pageEditModeByPageId,
              createdRow.pageId,
              PageEditMode.Edit,
            ),
          },
        },
      });
    }

    const createdRowPage = await getPageById({ pageId: createdRow.pageId });
    queryClient.setQueryData(
      PAGE_QUERY_KEYS.page(createdRow.pageId),
      createdRowPage,
    );
    if (createdRowPage.slugId) {
      queryClient.setQueryData(
        PAGE_QUERY_KEYS.page(createdRowPage.slugId),
        createdRowPage,
      );
    }

    const treeNodeData: SpaceTreeNode = {
      id: createdRow.pageId,
      nodeType: "databaseRow",
      slugId: createdRow.slugId ?? createdRowPage.slugId,
      databaseId: createdRow.databaseId,
      name: "",
      position: "",
      spaceId: node.data.spaceId,
      parentPageId: node.id,
      icon: null,
      status: null,
      hasChildren: false,
      children: [],
    };

    const { tree: nextTreeData, index: insertionIndex } = insertDatabaseRowNode(
      treeData,
      node.id,
      treeNodeData,
    );
    setTreeData(nextTreeData);

    setTimeout(() => {
      emit({
        operation: "addTreeNode",
        spaceId: node.data.spaceId,
        payload: {
          parentId: node.id,
          index: insertionIndex,
          node: treeNodeData,
        },
      });
    }, 50);

    invalidateSidebarTree({}, { client: queryClient });

    if (node.isClosed) {
      node.open();
    }

    onExpandTree?.();

    const createdRowSlugId = createdRow.slugId ?? createdRowPage.slugId;
    if (spaceSlug && createdRowSlugId) {
      navigate(buildPageUrl(spaceSlug, createdRowSlugId, createdRowPage.title));
    }
  }

  async function handleCreate(clickCount: number) {
    if (node.data.nodeType === "database") {
      await handleCreateDatabaseRow();
      return;
    }

    await createPage(clickCount, async () => {
      if (!node.data.hasChildren || node.children.length) return;
      node.open();
      await onExpandTree();
    });
  }

  return (
    <AccessibleActionIcon
      aria-label={
        node.data.nodeType === "database" ? t("Create row") : t("Create page")
      }
      label={
        node.data.nodeType === "database" ? t("Create row") : t("Create page")
      }
      minTargetSize={TREE_ACTION_SIZE}
      size={TREE_ACTION_SIZE}
      variant="transparent"
      c="gray"
      data-create-page
      aria-busy={loading}
      loading={loading}
      disabled={loading}
      onKeyDown={handleCreatePageKeyDown}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void handleCreate(e.detail);
      }}
    >
      <IconPlus
        style={{
          width: rem(TREE_ACTION_ICON_SIZE),
          height: rem(TREE_ACTION_ICON_SIZE),
        }}
        stroke={2}
      />
    </AccessibleActionIcon>
  );
}

interface NodeMenuProps {
  node: NodeApi<SpaceTreeNode>;
  treeApi: TreeApi<SpaceTreeNode>;
  spaceId: string;
  canMoveDeleteShare: boolean;
  canManageAccess: boolean;
  fullSpaceAccess: boolean;
}

function NodeMenu({
  node,
  treeApi,
  spaceId,
  canMoveDeleteShare,
  canManageAccess,
  fullSpaceAccess,
}: NodeMenuProps) {
  const { t } = useTranslation();
  const clipboard = useClipboard({ timeout: 500 });
  const { spaceSlug } = useParams();
  const navigate = useNavigate();
  const { openDeleteModal } = useDeletePageModal();
  // Avoid mounting four closed dialogs per visible row. After first use,
  // keep them mounted for exit transitions and focus restoration.
  const [menuUsed, setMenuUsed] = useState(false);
  const [data, setData] = useAtom(treeDataAtom);
  const emit = useQueryEmit();
  const [exportOpened, { open: openExportModal, close: closeExportModal }] =
    useDisclosure(false);
  const [
    movePageModalOpened,
    { open: openMovePageModal, close: closeMoveSpaceModal },
  ] = useDisclosure(false);
  const [
    copyPageModalOpened,
    { open: openCopyPageModal, close: closeCopySpaceModal },
  ] = useDisclosure(false);
  const [
    accessModalOpened,
    { open: openAccessModal, close: closeAccessModal },
  ] = useDisclosure(false);
  const supportsAccessControl = supportsPageAccessEntity(node.data.nodeType);
  const isDatabaseNode = node.data.nodeType === "database";
  const isPageNode = node.data.nodeType === "page";
  const isDatabaseRowNode = node.data.nodeType === "databaseRow";
  const isExportableNode = isPageNode || isDatabaseNode || isDatabaseRowNode;
  const exportType = isDatabaseNode ? "database" : "page";
  const exportId = isDatabaseNode ? node.data.databaseId : node.id;
  const canExportNode =
    isExportableNode &&
    Boolean(exportId) &&
    canExportDocument({
      parentPageId: node.data.parentPageId,
      fullSpaceAccess,
    });
  const canDuplicateMoveCopyNode =
    isExportableNode &&
    canMoveDeleteShare &&
    node.data.isLinkedTemplateInstance !== true;
  const canMoveNodeToTrash = isExportableNode && canMoveDeleteShare;

  const handleCopyLink = () => {
    const resolvedDatabaseIds = resolvePageDatabaseIds({
      pageId: node.data.id,
      slugId: node.data.slugId,
      databaseId: node.data.databaseId,
    });

    const nodeUrl =
      node.data.nodeType === "database"
        ? `${getAppUrl()}${buildDatabaseNodeUrl({
            spaceSlug,
            pageSlugId: resolvedDatabaseIds.slugId,
            pageTitle: node.data.name,
          })}`
        : getAppUrl() +
          buildPageUrl(spaceSlug, node.data.slugId ?? "", node.data.name);

    clipboard.copy(nodeUrl);
    notifications.show({ message: t("Link copied") });
  };

  const handleDuplicatePage = async () => {
    try {
      const duplicatedPage = await duplicatePage({
        pageId: node.id,
      });

      // Find the index of the current node
      const parentId =
        node.parent?.id === "__REACT_ARBORIST_INTERNAL_ROOT__"
          ? null
          : node.parent?.id;
      const siblings = parentId ? node.parent.children : treeApi?.props.data;
      const currentIndex =
        siblings?.findIndex((sibling) => sibling.id === node.id) || 0;
      const newIndex = currentIndex + 1;
      const duplicatedNodeType =
        isDatabaseNode && duplicatedPage.databaseId
          ? "database"
          : isDatabaseRowNode && duplicatedPage.databaseId
            ? "databaseRow"
            : "page";

      // Add the duplicated page to the tree
      const treeNodeData: SpaceTreeNode = {
        id: duplicatedPage.id,
        nodeType: duplicatedNodeType,
        slugId: duplicatedPage.slugId,
        databaseId: duplicatedPage.databaseId ?? null,
        name: duplicatedPage.title,
        position: duplicatedPage.position,
        spaceId: duplicatedPage.spaceId,
        parentPageId: duplicatedPage.parentPageId,
        icon: duplicatedPage.icon,
        status: duplicatedPage.customFields?.status,
        hasChildren: duplicatedPage.hasChildren,
        children: [],
      };

      // Update local tree
      const simpleTree = new SimpleTree(data);
      simpleTree.create({
        parentId,
        index: newIndex,
        data: treeNodeData,
      });
      setData(simpleTree.data);

      // Emit socket event
      setTimeout(() => {
        emit({
          operation: "addTreeNode",
          spaceId: spaceId,
          payload: {
            parentId,
            index: newIndex,
            node: treeNodeData,
          },
        });
      }, 50);

      notifications.show({
        message: t("Page duplicated successfully"),
      });
    } catch (err) {
      notifications.show({
        message: err.response?.data.message || "An error occurred",
        color: "red",
      });
    }
  };

  return (
    <>
      <Menu shadow="md" width={200} onOpen={() => setMenuUsed(true)}>
        <Menu.Target>
          <AccessibleActionIcon
            aria-label={t("Page actions")}
            label={t("Page actions")}
            minTargetSize={TREE_ACTION_SIZE}
            size={TREE_ACTION_SIZE}
            variant="transparent"
            c="gray"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <IconDotsVertical
              style={{
                width: rem(TREE_ACTION_ICON_SIZE),
                height: rem(TREE_ACTION_ICON_SIZE),
              }}
              stroke={2}
            />
          </AccessibleActionIcon>
        </Menu.Target>

        <Menu.Dropdown>
          <Menu.Item
            leftSection={<IconLink size={16} />}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleCopyLink();
            }}
          >
            {t("Copy link")}
          </Menu.Item>

          <Menu.Item
            leftSection={<IconFileExport size={16} />}
            disabled={!canExportNode}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openExportModal();
            }}
          >
            {t("Export page")}
          </Menu.Item>

          {canDuplicateMoveCopyNode && (
            <>
              <PageOperationMenuItems
                onDuplicate={() => void handleDuplicatePage()}
                onMove={openMovePageModal}
                onCopyToSpace={openCopyPageModal}
              />
            </>
          )}

          {supportsAccessControl && canManageAccess && (
            <Menu.Item
              leftSection={<IconUsersGroup size={16} />}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openAccessModal();
              }}
            >
              {t("page.access.menu", { keySeparator: false })}
            </Menu.Item>
          )}

          {canMoveNodeToTrash && (
            <>
              <Menu.Divider />
              <Menu.Item
                c="red"
                leftSection={<IconTrash size={16} />}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openDeleteModal({ onConfirm: () => treeApi?.delete(node) });
                }}
              >
                {t("Move to trash")}
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>

      {menuUsed && isExportableNode && (
        <>
          <MovePageModal
            pageId={node.id}
            slugId={node.data.slugId ?? ""}
            currentSpaceSlug={spaceSlug}
            nodeType={node.data.nodeType}
            title={node.data.name}
            onClose={closeMoveSpaceModal}
            open={movePageModalOpened}
          />

          <CopyPageModal
            pageId={node.id}
            currentSpaceSlug={spaceSlug}
            nodeType={node.data.nodeType}
            onClose={closeCopySpaceModal}
            open={copyPageModalOpened}
          />
        </>
      )}

      {menuUsed && canExportNode && (
        <>
          <ExportModal
            type={exportType}
            id={exportId as string}
            open={exportOpened}
            onClose={closeExportModal}
          />
        </>
      )}

      {menuUsed && supportsAccessControl && (
        <PageAccessModal
          pageId={node.id}
          open={accessModalOpened}
          onClose={closeAccessModal}
        />
      )}
    </>
  );
}

interface PageArrowProps {
  node: NodeApi<SpaceTreeNode>;
  onExpandTree?: () => void;
}

function PageArrow({ node, onExpandTree }: PageArrowProps) {
  const { t } = useTranslation();
  const hasExpandableChildren =
    (node.children?.length ?? 0) > 0 || !!node.data.hasChildren;

  useEffect(() => {
    /**
     * Whenever a node is expanded (by clicking on the chevron, hotkeys,
     * DnD hover-open or openState recovery) initiate
     * lazy additional loading of children through a single handler.
     */
    if (node.isOpen) {
      onExpandTree?.();
    }
  }, [node.isOpen, onExpandTree]);

  return (
    <AccessibleActionIcon
      aria-label={
        hasExpandableChildren
          ? node.isOpen
            ? t("Collapse")
            : t("Expand")
          : t("Page")
      }
      label={
        hasExpandableChildren
          ? node.isOpen
            ? t("Collapse")
            : t("Expand")
          : t("Page")
      }
      size={TREE_ACTION_SIZE}
      minTargetSize={TREE_ACTION_SIZE}
      variant="subtle"
      c="gray"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        node.toggle();
        onExpandTree();
      }}
    >
      {node.isInternal ? (
        node.children && (node.children.length > 0 || node.data.hasChildren) ? (
          node.isOpen ? (
            <IconChevronDown stroke={2} size={16} />
          ) : (
            <IconChevronRight stroke={2} size={16} />
          )
        ) : (
          <IconPointFilled size={8} />
        )
      ) : null}
    </AccessibleActionIcon>
  );
}
