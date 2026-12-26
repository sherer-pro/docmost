import { useDatabaseRecord } from "./use-database-record";
import { DatabaseKeyProperties } from "./database-key-properties";
import { useDatabaseGrid } from "./use-database-grid";
import { NumberPropertySettingsModal } from "./number-property-settings-modal";
import { FormulaPropertySettingsModal } from "./formula-property-settings-modal";
import {
  isDatabaseComputedProperty,
  type DatabaseFormulaSettings,
} from "@docmost/api-contract";
import { databaseAiContextAtom } from "../atoms/database-ai-context-atom";
import { EmptyState } from "@/components/ui/empty-state";
import {
  normalizeDatabaseViewState,
  normalizeDatabaseValue,
  type DatabaseViewState,
} from "@docmost/api-contract";
import { DatabaseViewControls } from "./database-view-controls";
import {
  DatabaseKanbanSettings,
  DatabaseKanbanView,
} from "./database-kanban-view";
import { DatabaseCellConflictDialog } from "./database-cell-conflict-dialog";
import { DatabasePropertyMenu } from "./database-property-menu";
import { formatDatabaseAggregate } from "../utils/database-aggregate-value";
import {
  isDatabaseCellConflict,
  type DatabaseCellConflict,
  type DatabaseCellReview,
} from "../utils/database-cell-conflict";
import { useDatabaseViewAutosave } from "../hooks/use-database-view-autosave";
import { useDatabaseBatchOperations } from "../hooks/use-database-batch-operations";
import {
  DatabaseCellSaveCoordinator,
  parseDatabaseTsv,
} from "../utils/database-editing";
import { getDatabaseSummary } from "../services/database-service";
import {
  Alert,
  Loader,
  Checkbox,
  Button,
  Drawer,
  Group,
  Menu,
  Paper,
  Popover,
  Select,
  SelectProps,
  Stack,
  Table,
  Text,
  TextInput,
  NumberInput,
} from "@mantine/core";
import { useLocalStorage, useMediaQuery } from "@mantine/hooks";
import {
  IconDotsVertical,
  IconEye,
  IconEyeOff,
  IconMessageCircle,
  IconPlus,
  IconSquareCheck,
  IconSettings,
  IconSwitchHorizontal,
  IconTrash,
  IconUser,
  IconAlignJustified,
  IconArrowsHorizontal,
  IconCheckbox,
  IconArrowLeft,
  IconArrowRight,
  IconCode,
  IconList,
  IconPencil,
  type TablerIcon,
  IconFileDescription,
  IconGripVertical,
  IconPin,
  IconPinnedOff,
  IconLayoutKanban,
  IconTable,
} from "@tabler/icons-react";
import {
  type CSSProperties,
  Fragment,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  DATABASE_PROPERTY_TYPES,
  DatabasePropertyType,
} from "@docmost/api-contract";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useSetAtom } from "jotai";
import { useAtomValue } from "jotai/react";
import { currentUserAtom } from "@/features/user/atoms/current-user-atom";
import { useQuery } from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import { modals } from "@mantine/modals";
import {
  useBatchUpdateDatabaseRowsMutation,
  useBatchUpdateDatabaseCellsMutation,
  useCreateDatabasePropertyMutation,
  useCreateDatabaseRowMutation,
  useDeleteDatabasePropertyMutation,
  useDeleteDatabaseViewMutation,
  useDatabasePropertiesQuery,
  useDatabaseViewsQuery,
  useCreateDatabaseViewMutation,
  useUpdateDatabaseRowMutation,
  useUpdateDatabasePropertyMutation,
  useUpdateDatabaseViewMutation,
  useDatabaseRowsQuery,
} from "@/features/database/queries/database-table-query";
import {
  IDatabaseFilterCondition,
  IDatabaseRowsQueryParams,
  IDatabaseRowsSortDirection,
  IDatabaseRowWithCells,
  IDatabaseSortState,
} from "@/features/database/types/database-table.types";
import {
  IDatabaseProperty,
  IDatabaseSelectPropertySettings,
  IDatabaseViewConfig,
} from "@/features/database/types/database.types";
import { SelectPropertySettingsModal } from "@/features/database/components/select-property-settings-modal";
import {
  defaultDatabaseTableExportState,
  databaseTableExportStateAtom,
} from "@/features/database/atoms/database-table-export-atom";
import { getRowTitle } from "@/features/database/utils/database-markdown";
import { DATABASE_PROPERTY_TYPE_LABEL_KEYS } from "@/features/database/utils/database-property-type-labels";
import { DatabaseCellRenderer } from "@/features/database/components/database-cell-renderer.tsx";
import { useDictionaryTermsQuery } from "@/features/dictionary/queries/dictionary-query";
import { DictionaryHighlightLayer } from "@/features/dictionary/components/dictionary-highlight-layer";
import { createDictionaryMatcherIndex } from "@/features/dictionary/utils/dictionary-matcher";
import { treeDataAtom } from "@/features/page/tree/atoms/tree-data-atom.ts";
import { SpaceTreeNode } from "@/features/page/tree/types.ts";
import { treeApiAtom } from "@/features/page/tree/atoms/tree-api-atom.ts";
import { useQueryEmit } from "@/features/websocket/use-query-emit.ts";
import {
  appendNodeChildren,
  dropTreeNode,
  insertDatabaseRowNode,
  setTreeNodeHasChildren,
} from "@/features/page/tree/utils/utils.ts";
import { SimpleTree } from "react-arborist";
import { queryClient } from "@/lib/query-client.ts";
import {
  duplicatePage,
  getAllSidebarPages,
  getPageById,
} from "@/features/page/services/page-service.ts";
import {
  DATABASE_QUERY_KEYS,
  PAGE_QUERY_KEYS,
} from "@/features/page/queries/query-keys.ts";
import { ISidebarNode } from "@/features/page/types/page.types.ts";
import { buildPageUrl } from "@/features/page/page.utils.ts";
import { fetchAllAncestorChildren } from "@/features/page/queries/page-query.ts";
import {
  buildDatabaseCellPayloadValue,
  extractCurrentDatabaseCellValue,
  getDatabaseSelectSettings,
} from "@/features/database/utils/database-cell-value.ts";
import {
  DATABASE_PROPERTY_DRAG_MIME,
  getSelectedPreparedRowIds,
  isDatabaseFilterControlsVisible,
  getCheckboxFilterOptions,
  isSameCellPayloadValue,
  mergePinnedDatabaseRow,
  normalizeDatabaseViewConfig,
  reorderDatabaseProperties,
  resolveDraggedDatabasePropertyId,
  resolveDatabasePropertyRename,
  shouldHandleDatabaseMatrixPaste,
  shouldShowDatabaseFilterRemove,
  shouldDeleteCellPayload,
} from "@/features/database/components/database-table-view.helpers.ts";
import { userAtom } from "@/features/user/atoms/current-user-atom.ts";
import { PageEditMode } from "@/features/user/types/user.types.ts";
import { buildPageEditModeByPageId } from "@/features/user/utils/page-edit-mode.ts";
import classes from "./database-table-view.module.css";
import MovePageModal from "@/features/page/components/move-page-modal.tsx";
import CopyPageModal from "@/features/page/components/copy-page-modal.tsx";
import { PageOperationMenuItems } from "@/features/page/components/page-operation-menu-items.tsx";
import {
  invalidateDatabaseRowContext,
  invalidateSidebarTree,
} from "@/features/page/queries/cache-invalidation.ts";
import { DatabaseFilterEditor } from "./database-filter-editor";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon";
import { DatabaseRecordContext } from "./database-record-context";

interface DatabaseTableViewProps {
  canEditRecords?: boolean;
  databaseId: string;
  spaceId: string;
  spaceSlug: string;
  isEditable?: boolean;
  dictionaryEnabled?: boolean;
  canManageDictionary?: boolean;
  initialViewId?: string;
  embedded?: boolean;
  rowLimit?: number | "all";
}

interface SelectPropertyCreationDraft {
  type: "select" | "multi_select";
  name: string;
  initialSettings: IDatabaseSelectPropertySettings;
}

interface IPersistedDatabaseTableState {
  filters: IDatabaseFilterCondition[];
  sortState: IDatabaseSortState | null;
  selectedViewId?: string | null;
  viewState?: DatabaseViewState;
}

const DEFAULT_FILTER: IDatabaseFilterCondition =
  defaultDatabaseTableExportState.filters[0];
const ROWS_PAGE_SIZE = 100;
const MAX_FILTERS = 10;
const DELETE_GRACE_PERIOD_MS = 6000;
const DATABASE_TABLE_STATE_STORAGE_PREFIX = "docmost:database-table-state";

const DATABASE_PROPERTY_TYPE_ICONS: Record<DatabasePropertyType, TablerIcon> = {
  checkbox: IconSquareCheck,
  user: IconUser,
  multiline_text: IconAlignJustified,
  code: IconCode,
  select: IconList,
  page_reference: IconFileDescription,
  number: IconAlignJustified,
  date: IconFileDescription,
  multi_select: IconList,
  url: IconFileDescription,
  email: IconFileDescription,
  phone: IconFileDescription,
  created_at: IconFileDescription,
  updated_at: IconFileDescription,
  updated_by: IconUser,
  file: IconFileDescription,
  formula: IconCode,
};

const getPropertyTypeIcon = (
  propertyType: DatabasePropertyType,
): TablerIcon => {
  return DATABASE_PROPERTY_TYPE_ICONS[propertyType] ?? IconAlignJustified;
};

const renderPropertyTypeIcon = (
  propertyType: DatabasePropertyType,
  size: number,
) => {
  const Icon = getPropertyTypeIcon(propertyType);
  return <Icon size={size} />;
};

const renderPropertyTypeOption: SelectProps["renderOption"] = ({ option }) => (
  <Group gap="xs" wrap="nowrap">
    {renderPropertyTypeIcon(option.value as DatabasePropertyType, 16)}
    <span>{option.label}</span>
  </Group>
);

/**
 * Database table view.
 *
 * The component provides MVP functionality:
 * - sticky header and horizontal scrolling;
 * - dynamic columns from properties;
 * - inline editing with batch endpoint persistence;
 * - add property / add row;
 * - visibility menu;
 * - filtering and single-field sorting.
 */
export function DatabaseTableView({
  databaseId,
  spaceId,
  spaceSlug,
  isEditable = true,
  canEditRecords = isEditable,
  dictionaryEnabled = false,
  canManageDictionary = false,
  initialViewId,
  embedded = false,
  rowLimit = 10,
}: DatabaseTableViewProps) {
  const { t, i18n } = useTranslation();
  const DatabaseRecordDrawer = useContext(DatabaseRecordContext);
  const toolbarUser = useAtomValue(currentUserAtom);
  const [toolbarPinned, setToolbarPinned] = useLocalStorage({
    key: `database-toolbar:${toolbarUser?.user?.id ?? "anonymous"}:${databaseId}`,
    defaultValue: true,
  });
  const [propertyCreatorOpened, setPropertyCreatorOpened] = useState(false);
  const {
    data: properties = [],
    isSuccess: arePropertiesLoaded,
    isError: propertiesError,
    refetch: refetchProperties,
  } = useDatabasePropertiesQuery(databaseId);
  const { data: databaseViews = [], isSuccess: areDatabaseViewsLoaded } =
    useDatabaseViewsQuery(databaseId);
  const { data: dictionaryTerms = [] } = useDictionaryTermsQuery(
    spaceId,
    dictionaryEnabled,
  );
  const activeDictionaryTerms = useMemo(
    () => (dictionaryEnabled ? dictionaryTerms : []),
    [dictionaryEnabled, dictionaryTerms],
  );
  const dictionaryMatcherIndex = useMemo(
    () => createDictionaryMatcherIndex(activeDictionaryTerms),
    [activeDictionaryTerms],
  );
  const createPropertyMutation = useCreateDatabasePropertyMutation(databaseId);
  const createRowMutation = useCreateDatabaseRowMutation(databaseId);
  const updateCellsMutation = useBatchUpdateDatabaseCellsMutation(databaseId);
  const batchUpdateRowsMutation =
    useBatchUpdateDatabaseRowsMutation(databaseId);
  const deletePropertyMutation = useDeleteDatabasePropertyMutation(databaseId);
  const updatePropertyMutation = useUpdateDatabasePropertyMutation(databaseId);
  const updateRowMutation = useUpdateDatabaseRowMutation(databaseId);
  const createViewMutation = useCreateDatabaseViewMutation(databaseId);
  const updateViewMutation = useUpdateDatabaseViewMutation(databaseId);
  const deleteViewMutation = useDeleteDatabaseViewMutation(databaseId);
  const batchUpdateRowsMutationRef = useRef(batchUpdateRowsMutation);
  const deletePropertyMutationRef = useRef(deletePropertyMutation);

  const [newPropertyName, setNewPropertyName] = useState("");
  const [formulaSettingsProperty, setFormulaSettingsProperty] =
    useState<IDatabaseProperty | null>(null);
  const [formulaDraftName, setFormulaDraftName] = useState<string | null>(null);
  const [newPropertyType, setNewPropertyType] =
    useState<DatabasePropertyType>("multiline_text");
  const [editingCellKey, setEditingCellKeyState] = useState<string | null>(
    null,
  );
  const editingCellKeyRef = useRef<string | null>(null);
  const setEditingCellKey = useCallback((key: string | null) => {
    editingCellKeyRef.current = key;
    setEditingCellKeyState(key);
  }, []);
  const [editingValue, setEditingValue] = useState<unknown>("");
  const [optimisticallyDeletedRowPageIds, setOptimisticallyDeletedRowPageIds] =
    useState<Record<string, boolean>>({});
  const [
    optimisticallyDeletedPropertyIds,
    setOptimisticallyDeletedPropertyIds,
  ] = useState<Record<string, boolean>>({});
  const [viewControlsOpened, setViewControlsOpened] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>(
    {},
  );
  const [filters, setFilters] = useState<IDatabaseFilterCondition[]>([
    DEFAULT_FILTER,
  ]);
  const [sortState, setSortState] = useState<IDatabaseSortState | null>(null);
  const [selectedViewId, setSelectedViewId] = useState<string | null>(
    initialViewId ?? null,
  );
  const [boardGroup, setBoardGroup] = useState<string>();
  const [viewNameDraft, setViewNameDraft] = useState("");
  const [viewStateDraft, setViewStateDraft] = useState<DatabaseViewState>(() =>
    normalizeDatabaseViewState(null),
  );
  const [activeGroupKey, setActiveGroupKey] = useState<string | undefined>();
  const cellSaveCoordinator = useRef(new DatabaseCellSaveCoordinator());
  const editingSession = useRef(0);
  const editingFocusOrigin = useRef<Element | null>(null);
  const cellRevisions = useRef(new Map<string, number>());
  const [cellSaveState, setCellSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [cellConflicts, setCellConflicts] = useState<
    Record<string, DatabaseCellConflict>
  >({});
  const [reviewedCellKey, setReviewedCellKey] = useState<string | null>(null);
  const batchOperations = useDatabaseBatchOperations(databaseId);
  const viewState = useMemo(
    () => ({ ...viewStateDraft, visibleColumns }),
    [viewStateDraft, visibleColumns],
  );
  const queryViewState = useMemo(() => {
    const clean = (group: any): any => ({
      ...group,
      conditions: group.conditions
        .map((rule: any) =>
          "conjunction" in rule
            ? clean(rule)
            : (() => {
                const property = properties.find(
                  (property) => property.id === rule.propertyId,
                );
                if (property?.type !== "number") return rule;
                try {
                  return {
                    ...rule,
                    value: Array.isArray(rule.value)
                      ? rule.value.map((value) =>
                          normalizeDatabaseValue("number", value),
                        )
                      : normalizeDatabaseValue("number", rule.value),
                  };
                } catch {
                  return { ...rule, value: undefined };
                }
              })(),
        )
        .filter((rule: any) =>
          "conjunction" in rule
            ? rule.conditions.length > 0
            : ["is_empty", "is_not_empty"].includes(rule.operator) ||
              (Array.isArray(rule.value)
                ? rule.value.length > 0 &&
                  rule.value.every(
                    (v: unknown) => v !== "" && v !== null && v !== undefined,
                  )
                : rule.value !== "" &&
                  rule.value !== null &&
                  rule.value !== undefined),
        ),
    });
    return {
      ...viewState,
      filter: viewState.filter ? clean(viewState.filter) : undefined,
    };
  }, [viewState, properties]);
  const serializedViewState = useMemo(
    () => JSON.stringify(queryViewState),
    [queryViewState],
  );
  const summaryQuery = useQuery({
    queryKey: DATABASE_QUERY_KEYS.summary(databaseId, serializedViewState),
    queryFn: () => getDatabaseSummary(databaseId, serializedViewState),
    enabled: arePropertiesLoaded,
  });
  const activeServerFilters = useMemo(
    () =>
      filters.filter((condition) => condition.propertyId && condition.value),
    [filters],
  );
  const serializedServerFilters = useMemo(
    () =>
      activeServerFilters.length > 0
        ? JSON.stringify(activeServerFilters)
        : undefined,
    [activeServerFilters],
  );
  const rowsExportQueryParams = useMemo<IDatabaseRowsQueryParams>(
    () => ({ viewState: serializedViewState }),
    [serializedViewState],
  );
  const rowsQueryParams = useMemo<IDatabaseRowsQueryParams>(
    () => ({
      ...rowsExportQueryParams,
      viewId: selectedViewId ?? undefined,
      groupKey: viewState.kanban ? boardGroup : activeGroupKey,
      limit: viewState.kanban ? 30 : ROWS_PAGE_SIZE,
    }),
    [
      rowsExportQueryParams,
      activeGroupKey,
      selectedViewId,
      boardGroup,
      viewState.kanban,
    ],
  );
  const rowsServerStateSignature = `${serializedViewState}|${activeGroupKey ?? ""}`;
  const {
    data: rowsPage,
    isFetching: isRowsFetching,
    isPending: isRowsPending,
    isError: rowsError,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    updateRowCells,
    refetch: refetchRows,
  } = useDatabaseRowsQuery(
    viewState.kanban && !boardGroup ? undefined : databaseId,
    rowsQueryParams,
  );
  const rows = useMemo(() => rowsPage?.items ?? [], [rowsPage]);
  const [numberSettingsProperty, setNumberSettingsProperty] =
    useState<IDatabaseProperty | null>(null);
  const [settingsProperty, setSettingsProperty] =
    useState<IDatabaseProperty | null>(null);
  const [renamingRowPageId, setRenamingRowPageId] = useState<string | null>(
    null,
  );
  const [renamingRowInitialTitle, setRenamingRowInitialTitle] = useState("");
  const [renamingRowTitleDraft, setRenamingRowTitleDraft] = useState("");
  const [pinnedCreatedRow, setPinnedCreatedRow] =
    useState<IDatabaseRowWithCells | null>(null);
  const [draggedPropertyId, setDraggedPropertyId] = useState<string | null>(
    null,
  );
  const [dragOverPropertyId, setDragOverPropertyId] = useState<string | null>(
    null,
  );
  const draggedPropertyIdRef = useRef<string | null>(null);
  const [movingRow, setMovingRow] = useState<IDatabaseRowWithCells | null>(
    null,
  );
  const [copyingRow, setCopyingRow] = useState<IDatabaseRowWithCells | null>(
    null,
  );
  const [selectedRowPageIds, setSelectedRowPageIds] = useState<
    Record<string, boolean>
  >({});
  const [bulkPropertyId, setBulkPropertyId] = useState<string | null>(null);
  const [bulkValue, setBulkValue] = useState<unknown>("");
  const [bulkCheckboxValue, setBulkCheckboxValue] = useState<"true" | "false">(
    "true",
  );
  const [selectPropertyDraft, setSelectPropertyDraft] =
    useState<SelectPropertyCreationDraft | null>(null);
  const hasRestoredTableStateRef = useRef(false);
  const tableViewportRef = useRef<HTMLDivElement | null>(null);

  const pendingRowDeletionsRef = useRef<
    Map<string, { timeoutId: ReturnType<typeof setTimeout>; rowIds: string[] }>
  >(new Map());
  const pendingPropertyDeletionsRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const isMobileViewport = useMediaQuery("(max-width: 767px)");
  useEffect(() => setPropertyCreatorOpened(false), [isMobileViewport]);
  const setTableExportState = useSetAtom(databaseTableExportStateAtom);
  const setAiDatabaseContext = useSetAtom(databaseAiContextAtom);
  useEffect(() => {
    if (embedded) return;
    const context = {
      databaseId,
      viewId: selectedViewId ?? undefined,
      groupKey: viewState.kanban ? undefined : activeGroupKey,
      viewState: queryViewState,
      selectedPageIds: Object.keys(selectedRowPageIds).filter(
        (id) => selectedRowPageIds[id],
      ),
    };
    setAiDatabaseContext((current) => ({ ...current, [databaseId]: context }));
    return () =>
      setAiDatabaseContext((current) => {
        if (current[databaseId] !== context) return current;
        const next = { ...current };
        delete next[databaseId];
        return next;
      });
  }, [
    databaseId,
    embedded,
    selectedViewId,
    queryViewState,
    viewState.kanban,
    activeGroupKey,
    selectedRowPageIds,
    setAiDatabaseContext,
  ]);
  const treeData = useAtomValue(treeDataAtom);
  const setTreeData = useSetAtom(treeDataAtom);
  const treeApi = useAtomValue(treeApiAtom);
  const user = useAtomValue(userAtom);
  const setUser = useSetAtom(userAtom);
  const emit = useQueryEmit();
  const navigate = useNavigate();
  const tableStateStorageKey = useMemo(
    () =>
      `${DATABASE_TABLE_STATE_STORAGE_PREFIX}:${user?.id ?? "anonymous"}:${databaseId}`,
    [databaseId, user?.id],
  );

  /**
   * Locates a database node in the local sidebar tree.
   *
   * Table view operates with databaseId, not with tree page id,
   * so we match by nodeType=database and databaseId.
   */
  const findDatabaseNodeInTree = (
    nodes: SpaceTreeNode[],
  ): SpaceTreeNode | null => {
    for (const treeNode of nodes) {
      if (
        treeNode.nodeType === "database" &&
        treeNode.databaseId === databaseId
      ) {
        return treeNode;
      }

      const nestedNode = findDatabaseNodeInTree(treeNode.children);
      if (nestedNode) {
        return nestedNode;
      }
    }

    return null;
  };

  const emitDatabaseInvalidation = ({
    invalidateProperties = false,
    invalidateRows = true,
    invalidateRowContext = true,
  }: {
    invalidateProperties?: boolean;
    invalidateRows?: boolean;
    invalidateRowContext?: boolean;
  } = {}) => {
    if (invalidateProperties) {
      emit({
        operation: "invalidate",
        spaceId,
        entity: ["database", databaseId, "properties"],
      });
    }

    if (invalidateRows) {
      emit({
        operation: "invalidate",
        spaceId,
        entity: [...DATABASE_QUERY_KEYS.rowsBase(databaseId)],
      });
      emit({
        operation: "invalidate",
        spaceId,
        entity: [...DATABASE_QUERY_KEYS.summaryBase(databaseId)],
      });
    }

    if (invalidateRowContext) {
      emit({
        operation: "invalidate",
        spaceId,
        entity: ["database", "row-context"],
      });
    }
  };

  const cloneDefaultFilter = (): IDatabaseFilterCondition => ({
    ...DEFAULT_FILTER,
  });

  const resetRowsPagination = useCallback(() => {
    queryClient.invalidateQueries({
      queryKey: DATABASE_QUERY_KEYS.rowsBase(databaseId),
    });
  }, [databaseId]);

  useEffect(() => {
    batchUpdateRowsMutationRef.current = batchUpdateRowsMutation;
  }, [batchUpdateRowsMutation]);

  useEffect(() => {
    deletePropertyMutationRef.current = deletePropertyMutation;
  }, [deletePropertyMutation]);

  useEffect(() => {
    setOptimisticallyDeletedRowPageIds({});
    setOptimisticallyDeletedPropertyIds({});
    setSelectedRowPageIds({});
    setPinnedCreatedRow(null);
    setRenamingRowPageId(null);
    setRenamingRowInitialTitle("");
    setRenamingRowTitleDraft("");
    setCellConflicts({});
    setReviewedCellKey(null);
    draggedPropertyIdRef.current = null;
    setDraggedPropertyId(null);
    setDragOverPropertyId(null);
  }, [databaseId]);

  useEffect(() => {
    hasRestoredTableStateRef.current = false;
    if (embedded) {
      setSelectedViewId(initialViewId ?? null);
      hasRestoredTableStateRef.current = true;
      return;
    }
    const fallbackFilters: IDatabaseFilterCondition[] = [{ ...DEFAULT_FILTER }];

    if (typeof window === "undefined") {
      setFilters(fallbackFilters);
      setSortState(null);
      setSelectedViewId(null);
      hasRestoredTableStateRef.current = true;
      return;
    }

    const rawState = window.localStorage.getItem(tableStateStorageKey);
    if (!rawState) {
      setFilters(fallbackFilters);
      setSortState(null);
      setSelectedViewId(null);
      hasRestoredTableStateRef.current = true;
      return;
    }

    try {
      const parsedState = JSON.parse(
        rawState,
      ) as Partial<IPersistedDatabaseTableState>;
      const normalizedFilters = Array.isArray(parsedState.filters)
        ? parsedState.filters
            .filter((item): item is IDatabaseFilterCondition => Boolean(item))
            .map((item) => ({
              propertyId:
                typeof item.propertyId === "string" ? item.propertyId : "",
              operator:
                item.operator === "equals" ||
                item.operator === "not_equals" ||
                item.operator === "contains"
                  ? item.operator
                  : "contains",
              value: typeof item.value === "string" ? item.value : "",
            }))
            .slice(0, MAX_FILTERS)
        : [];
      const normalizedSortState =
        parsedState.sortState &&
        typeof parsedState.sortState === "object" &&
        typeof parsedState.sortState.propertyId === "string" &&
        (parsedState.sortState.direction === "asc" ||
          parsedState.sortState.direction === "desc")
          ? {
              propertyId: parsedState.sortState.propertyId,
              direction: parsedState.sortState.direction,
            }
          : null;

      {
        const state = normalizeDatabaseViewState(
          parsedState.viewState ?? {
            filters: normalizedFilters.filter((filter) => filter.propertyId),
            sortState: normalizedSortState,
          },
        );
        setViewStateDraft(state);
        setVisibleColumns(state.visibleColumns);
      }
      setFilters(
        normalizedFilters.length > 0 ? normalizedFilters : fallbackFilters,
      );
      setSortState(normalizedSortState);
      setSelectedViewId(
        typeof parsedState.selectedViewId === "string"
          ? parsedState.selectedViewId
          : null,
      );
    } catch {
      window.localStorage.removeItem(tableStateStorageKey);
      setFilters(fallbackFilters);
      setSortState(null);
      setSelectedViewId(null);
    }

    hasRestoredTableStateRef.current = true;
  }, [tableStateStorageKey]);

  useEffect(() => {
    if (
      embedded ||
      !hasRestoredTableStateRef.current ||
      typeof window === "undefined"
    ) {
      return;
    }

    const stateToPersist: IPersistedDatabaseTableState = {
      filters,
      sortState,
      selectedViewId,
      viewState,
    };

    window.localStorage.setItem(
      tableStateStorageKey,
      JSON.stringify(stateToPersist),
    );
  }, [
    embedded,
    filters,
    selectedViewId,
    sortState,
    tableStateStorageKey,
    viewState,
  ]);

  useEffect(() => {
    if (!hasRestoredTableStateRef.current) {
      return;
    }

    setSelectedRowPageIds({});
    resetRowsPagination();
  }, [resetRowsPagination, rowsServerStateSignature]);

  // Pending deletes retain their original database closures and six-second undo window after unmount.

  const handleCreateRow = async () => {
    if (createRowMutation.isPending || pinnedCreatedRow) {
      return;
    }

    const createdRow = await createRowMutation.mutateAsync({});
    emitDatabaseInvalidation();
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

    const createdRowPage = await queryClient.fetchQuery({
      queryKey: PAGE_QUERY_KEYS.page(createdRow.pageId),
      queryFn: () => getPageById({ pageId: createdRow.pageId }),
    });

    if (createdRowPage?.slugId) {
      queryClient.setQueryData(
        PAGE_QUERY_KEYS.page(createdRowPage.slugId),
        createdRowPage,
      );
    }

    const createdRowTitle = createdRowPage?.title ?? "";
    const optimisticRow: IDatabaseRowWithCells = {
      id: createdRow.id,
      pageId: createdRow.pageId,
      pageTitle: createdRowTitle,
      page: {
        id: createdRowPage.id,
        slugId: createdRow.slugId ?? createdRowPage.slugId,
        title: createdRowTitle,
        icon: createdRowPage.icon,
        parentPageId: createdRowPage.parentPageId,
        position: createdRowPage.position,
        customFields: createdRowPage.customFields,
      },
      cells: [],
    };

    setPinnedCreatedRow(optimisticRow);
    setRenamingRowPageId(createdRow.pageId);
    setRenamingRowInitialTitle(createdRowTitle);
    setRenamingRowTitleDraft(createdRowTitle);

    if (queryViewState.filter?.conditions.length || activeGroupKey) {
      notifications.show({ message: t("dbTable.createdFiltered") });
    }
    requestAnimationFrame(() =>
      tableViewportRef.current
        ?.querySelector<HTMLInputElement>(
          'tr[data-row-id="' +
            createdRow.pageId +
            '"] td input:not([type=checkbox])',
        )
        ?.scrollIntoView({ block: "center" }),
    );
    const databaseNode = findDatabaseNodeInTree(treeData);

    if (!databaseNode) {
      resetRowsPagination();
      return;
    }

    const treeNodeData: SpaceTreeNode = {
      id: createdRow.pageId,
      nodeType: "databaseRow",
      slugId: createdRow.slugId ?? createdRowPage.slugId,
      databaseId: createdRow.databaseId,
      name: createdRowTitle,
      position: "",
      spaceId,
      parentPageId: databaseNode.id,
      icon: null,
      status: null,
      hasChildren: false,
      children: [],
    };

    const wasFirstRow = (databaseNode.children?.length ?? 0) === 0;
    const { tree: nextTreeData, index: insertionIndex } = insertDatabaseRowNode(
      treeData,
      databaseNode.id,
      treeNodeData,
    );
    setTreeData(nextTreeData);

    emit({
      operation: "addTreeNode",
      spaceId,
      payload: {
        parentId: databaseNode.id,
        index: insertionIndex,
        node: treeNodeData,
      },
    });

    /**
     * UX: when the first row is created, open the database node immediately
     * so the user can see the newly inserted child without manual interaction.
     */
    if (wasFirstRow) {
      treeApi?.open(databaseNode.id);
    }

    /**
     * Optimistic insert keeps UX responsive, but final consistency must always
     * come from the canonical sidebar children payload.
     */
    try {
      const actualChildren = await fetchAllAncestorChildren({
        pageId: databaseNode.id,
        spaceId,
        includeNodeTypes: ["page", "database", "databaseRow"],
      });

      setTreeData((currentTreeData) => {
        const treeWithSyncedChildren = appendNodeChildren(
          currentTreeData,
          databaseNode.id,
          actualChildren,
        );

        return setTreeNodeHasChildren(
          treeWithSyncedChildren,
          databaseNode.id,
          actualChildren.length > 0,
        );
      });
    } catch (error) {
      console.error(
        "Failed to synchronize database children after row creation",
        error,
      );
    }

    resetRowsPagination();
  };

  /**
   * Localized property type labels for all table selectors.
   * Raw contract values (`multiline_text`, `page_reference`, etc.)
   * are kept internal and never shown directly in the UI.
   */
  const propertyTypeLabels = useMemo<Record<DatabasePropertyType, string>>(
    () =>
      Object.fromEntries(
        Object.entries(DATABASE_PROPERTY_TYPE_LABEL_KEYS).map(
          ([propertyType, i18nKey]) => [propertyType, t(i18nKey)],
        ),
      ) as Record<DatabasePropertyType, string>,
    [t],
  );

  /**
   * Keeps current table state synchronized with the global store,
   * so header actions (export/markdown copy) use the same filters,
   * sorting and column visibility as the current screen.
   */
  useEffect(() => {
    if (embedded) return;
    setTableExportState((prev) => ({
      ...prev,
      [databaseId]: {
        visibleColumns,
        filters,
        sortState,
        rowsQueryParams: {
          ...rowsExportQueryParams,
          viewId: selectedViewId ?? undefined,
          groupKey: viewState.kanban ? undefined : activeGroupKey,
        },
      },
    }));
  }, [
    databaseId,
    filters,
    rowsExportQueryParams,
    embedded,
    activeGroupKey,
    viewState.kanban,
    setTableExportState,
    sortState,
    visibleColumns,
    selectedViewId,
  ]);

  useEffect(() => {
    if (!renamingRowPageId) {
      return;
    }

    const hasRow =
      pinnedCreatedRow?.pageId === renamingRowPageId ||
      rows.some(
        (row) =>
          row.pageId === renamingRowPageId &&
          !optimisticallyDeletedRowPageIds[row.pageId],
      );
    if (!hasRow) {
      setRenamingRowPageId(null);
      setRenamingRowInitialTitle("");
      setRenamingRowTitleDraft("");
    }
  }, [
    optimisticallyDeletedRowPageIds,
    pinnedCreatedRow?.pageId,
    renamingRowPageId,
    rows,
  ]);

  const checkboxFilterOptions = useMemo(() => getCheckboxFilterOptions(t), [t]);

  const getRawCellValue = (
    row: IDatabaseRowWithCells,
    propertyId: string,
  ): unknown => {
    return row.cells?.find((cell) => cell.propertyId === propertyId)?.value;
  };

  const hasEffectiveCellValueChange = (
    row: IDatabaseRowWithCells,
    property: IDatabaseProperty,
    sourceValue: unknown,
  ): { shouldDelete: boolean; normalizedValue: unknown } | null => {
    const normalizedValue = buildDatabaseCellPayloadValue(
      property,
      sourceValue,
    );
    const shouldDelete = shouldDeleteCellPayload(
      property.type,
      normalizedValue,
    );
    let currentNormalizedValue: unknown;
    try {
      currentNormalizedValue = buildDatabaseCellPayloadValue(
        property,
        getRawCellValue(row, property.id),
      );
    } catch {
      currentNormalizedValue = extractCurrentDatabaseCellValue(
        getRawCellValue(row, property.id),
      );
    }
    const currentShouldDelete = shouldDeleteCellPayload(
      property.type,
      currentNormalizedValue,
    );
    const nextPersistedValue = shouldDelete ? null : normalizedValue;
    const currentPersistedValue = currentShouldDelete
      ? null
      : currentNormalizedValue;

    if (
      shouldDelete === currentShouldDelete &&
      isSameCellPayloadValue(nextPersistedValue, currentPersistedValue)
    ) {
      return null;
    }

    return { shouldDelete, normalizedValue };
  };

  const getPersistedRowTitle = (row: IDatabaseRowWithCells): string => {
    return row.page?.title ?? row.pageTitle ?? "";
  };

  const activeProperties = useMemo(
    () =>
      properties.filter(
        (property) => !optimisticallyDeletedPropertyIds[property.id],
      ),
    [optimisticallyDeletedPropertyIds, properties],
  );

  const applySelectedView = (view: (typeof databaseViews)[number]) => {
    const state = normalizeDatabaseViewState(
      view.type === "kanban"
        ? {
            ...(view.config ?? {}),
            version: 3,
            kanban: view.config?.kanban ?? {
              columnOrder: [],
              hiddenColumns: [],
              cardProperties: [],
            },
          }
        : view.config,
    );
    const valid = new Set(activeProperties.map((property) => property.id));
    const prune = (group: any): any => ({
      ...group,
      conditions: group.conditions
        .map((rule: any) => ("conjunction" in rule ? prune(rule) : rule))
        .filter((rule: any) =>
          "conjunction" in rule
            ? rule.conditions.length > 0
            : rule.propertyId === "title" || valid.has(rule.propertyId),
        ),
    });
    const normalized = {
      ...state,
      filter: state.filter ? prune(state.filter) : undefined,
      sorts: state.sorts.filter(
        (sort) => sort.propertyId === "title" || valid.has(sort.propertyId),
      ),
      groupBy: state.groupBy && valid.has(state.groupBy) ? state.groupBy : null,
      visibleColumns: Object.fromEntries(
        Object.entries(state.visibleColumns).filter(([id]) => valid.has(id)),
      ),
      calculations: Object.fromEntries(
        Object.entries(state.calculations).filter(([id]) => valid.has(id)),
      ),
      columnOrder: state.columnOrder?.filter((id) => valid.has(id)),
      columnWidths: state.columnWidths
        ? Object.fromEntries(
            Object.entries(state.columnWidths).filter(([id]) => valid.has(id)),
          )
        : undefined,
      kanban: state.kanban
        ? {
            ...state.kanban,
            cardProperties: state.kanban.cardProperties.filter((id) =>
              valid.has(id),
            ),
          }
        : undefined,
    };
    setViewNameDraft(view.name);
    setViewStateDraft(normalized);
    setVisibleColumns(normalized.visibleColumns);
    setFilters([{ ...DEFAULT_FILTER }]);
    setSortState(null);
    setActiveGroupKey(undefined);
    return { name: view.name, config: normalized };
  };
  const viewAutosave = useDatabaseViewAutosave({
    view:
      arePropertiesLoaded && areDatabaseViewsLoaded
        ? databaseViews.find((view) => view.id === selectedViewId)
        : undefined,
    draft: { name: viewNameDraft, config: viewState },
    enabled: isEditable,
    manual: true,
    storageKey: `${tableStateStorageKey}:draft`,
    save: ({ viewId, payload }) =>
      updateViewMutation.mutateAsync({
        viewId,
        payload: {
          ...payload,
          type: (payload.config as DatabaseViewState).kanban
            ? "kanban"
            : "table",
        },
      }),
    apply: applySelectedView,
  });

  useEffect(() => {
    if (!arePropertiesLoaded) return;
    const ids = new Set(properties.map((property) => property.id));
    const prune = (group: any): any => ({
      ...group,
      conditions: group.conditions
        .map((rule: any) => ("conjunction" in rule ? prune(rule) : rule))
        .filter((rule: any) =>
          "conjunction" in rule
            ? rule.conditions.length
            : rule.propertyId === "title" || ids.has(rule.propertyId),
        ),
    });
    setViewStateDraft((previous) => {
      const next = {
        ...previous,
        filter: previous.filter ? prune(previous.filter) : undefined,
        sorts: previous.sorts.filter(
          (sort) => sort.propertyId === "title" || ids.has(sort.propertyId),
        ),
        groupBy:
          previous.groupBy && ids.has(previous.groupBy)
            ? previous.groupBy
            : null,
        calculations: Object.fromEntries(
          Object.entries(previous.calculations).filter(([id]) => ids.has(id)),
        ),
        columnOrder: previous.columnOrder?.filter((id) => ids.has(id)),
        columnWidths: previous.columnWidths
          ? Object.fromEntries(
              Object.entries(previous.columnWidths).filter(([id]) =>
                ids.has(id),
              ),
            )
          : undefined,
        kanban: previous.kanban
          ? {
              ...previous.kanban,
              cardProperties: previous.kanban.cardProperties.filter((id) =>
                ids.has(id),
              ),
            }
          : undefined,
      };
      return JSON.stringify(previous) === JSON.stringify(next)
        ? previous
        : next;
    });
    setVisibleColumns((previous) => {
      const next = Object.fromEntries(
        Object.entries(previous).filter(([id]) => ids.has(id)),
      );
      return Object.keys(previous).length === Object.keys(next).length
        ? previous
        : next;
    });
  }, [properties, arePropertiesLoaded]);

  const saveCurrentView = async () => {
    const name = viewNameDraft.trim();
    if (!name) {
      return;
    }

    const config = viewState;

    try {
      if (selectedViewId) {
        viewAutosave.save();
        return;
      }

      const createdView = await createViewMutation.mutateAsync({
        name,
        type: viewState.kanban ? "kanban" : "table",
        config,
      });
      setSelectedViewId(createdView.id);
    } catch {
      // The shared API error handler reports the failure. Keep the current draft.
    }
  };

  const deleteCurrentView = async () => {
    if (!selectedViewId) {
      return;
    }

    try {
      await deleteViewMutation.mutateAsync(selectedViewId);
      setSelectedViewId(null);
      setViewNameDraft("");
    } catch {
      // The shared API error handler reports the failure. Keep the selected view.
    }
  };

  const visibleRows = useMemo(
    () =>
      mergePinnedDatabaseRow(
        rows.filter((row) => !optimisticallyDeletedRowPageIds[row.pageId]),
        pinnedCreatedRow,
      ),
    [optimisticallyDeletedRowPageIds, pinnedCreatedRow, rows],
  );

  useEffect(() => {
    const activePropertyIds = new Set(
      activeProperties.map((property) => property.id),
    );

    setFilters((previousFilters) => {
      const nextFilters = previousFilters.filter(
        (condition) =>
          !condition.propertyId || activePropertyIds.has(condition.propertyId),
      );

      if (nextFilters.length === 0) {
        return [cloneDefaultFilter()];
      }

      return nextFilters.length === previousFilters.length
        ? previousFilters
        : nextFilters;
    });

    setSortState((previousSortState) => {
      if (!previousSortState) {
        return previousSortState;
      }

      return activePropertyIds.has(previousSortState.propertyId)
        ? previousSortState
        : null;
    });

    setBulkPropertyId((previousPropertyId) => {
      if (!previousPropertyId) {
        return previousPropertyId;
      }

      return activePropertyIds.has(previousPropertyId)
        ? previousPropertyId
        : null;
    });
  }, [activeProperties]);

  const displayedProperties = useMemo(
    () =>
      activeProperties
        .filter((property) => {
          const explicitValue = visibleColumns[property.id];
          return typeof explicitValue === "boolean" ? explicitValue : true;
        })
        .sort(
          (a, b) =>
            (viewState.columnOrder?.includes(a.id)
              ? viewState.columnOrder.indexOf(a.id)
              : Number.MAX_SAFE_INTEGER) -
            (viewState.columnOrder?.includes(b.id)
              ? viewState.columnOrder.indexOf(b.id)
              : Number.MAX_SAFE_INTEGER),
        ),
    [activeProperties, visibleColumns, viewState.columnOrder],
  );
  const sparseTable = displayedProperties.length === 0;

  const moveProperty = async (
    movedPropertyId: string,
    targetPropertyId: string,
  ) => {
    if (!isEditable || updatePropertyMutation.isPending) {
      return;
    }

    const order = displayedProperties.map((p) => p.id);
    const from = order.indexOf(movedPropertyId),
      to = order.indexOf(targetPropertyId);
    if (from < 0 || to < 0 || from === to) return;
    order.splice(from, 1);
    order.splice(to, 0, movedPropertyId);
    setViewStateDraft((current) => ({
      ...current,
      version: 3,
      columnOrder: [
        ...order,
        ...activeProperties
          .map((p) => p.id)
          .filter((id) => !order.includes(id)),
      ],
    }));
  };

  const clearPropertyDragState = () => {
    draggedPropertyIdRef.current = null;
    setDraggedPropertyId(null);
    setDragOverPropertyId(null);
  };

  const getPropertyIdAtPoint = (clientX: number, clientY: number) =>
    document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-database-property-id]")?.dataset
      .databasePropertyId ?? null;

  const movePropertyByVisibleOffset = (propertyId: string, offset: -1 | 1) => {
    const currentIndex = displayedProperties.findIndex(
      (property) => property.id === propertyId,
    );
    const targetProperty = displayedProperties[currentIndex + offset];
    if (!targetProperty) {
      return;
    }

    void moveProperty(propertyId, targetProperty.id);
  };

  const hasPageReferenceColumn = useMemo(
    () =>
      displayedProperties.some(
        (property) => property.type === "page_reference",
      ),
    [displayedProperties],
  );
  const allPagesQuery = useQuery({
    queryKey: [
      ...PAGE_QUERY_KEYS.rootSidebar(spaceId, ["page", "database"]),
      "all-pages",
    ],
    queryFn: () =>
      getAllSidebarPages({
        spaceId,
        includeNodeTypes: ["page", "database"],
      }),
    enabled: Boolean(spaceId && hasPageReferenceColumn),
  });
  const allPageNodes = useMemo<ISidebarNode[]>(
    () =>
      allPagesQuery.data?.pages.flatMap((queryPage) => queryPage.items) ?? [],
    [allPagesQuery.data?.pages],
  );
  const pageReferenceOptions = useMemo(
    () =>
      allPageNodes.map((node) => ({
        value: node.id,
        label: node.title || t("untitled"),
      })),
    [allPageNodes, t],
  );
  const pageReferenceUrlById = useMemo(
    () =>
      new Map(
        allPageNodes.map((node) => [
          node.id,
          node.slugId
            ? buildPageUrl(spaceSlug, node.slugId, node.title || t("untitled"))
            : null,
        ]),
      ),
    [allPageNodes, spaceSlug, t],
  );

  const pageSize =
    embedded && !viewState.kanban && rowLimit !== "all"
      ? [5, 10, 25, 50].includes(rowLimit)
        ? rowLimit
        : 10
      : 0;
  const [expanded, setExpanded] = useState(0);
  useEffect(() => {
    setExpanded(0);
    setSelectedRowPageIds({});
  }, [databaseId, pageSize, rowsServerStateSignature, selectedViewId]);
  const count = pageSize ? pageSize + expanded : visibleRows.length;
  const preparedRows = useMemo(
    () => visibleRows.slice(0, count),
    [visibleRows, count],
  );
  const grid = useDatabaseGrid(
    preparedRows,
    renamingRowPageId ?? editingCellKey?.split(":")[0],
    pageSize ? Math.min(count, rows.length) : rows.length,
  );
  const attachGrid = useCallback(
    (element: HTMLDivElement | null) => {
      tableViewportRef.current = element;
      grid.setGrid(element);
    },
    [grid.setGrid],
  );
  const moreRows = visibleRows.length > count || hasNextPage;
  const total = activeGroupKey
    ? summaryQuery.data?.groups.find((g) => g.key === activeGroupKey)?.count
    : summaryQuery.data?.count;
  const remaining = Math.max(
    0,
    (total ?? visibleRows.length) - preparedRows.length,
  );
  const loadMarker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      !hasNextPage ||
      isRowsFetching ||
      isFetchNextPageError ||
      viewState.kanban
    )
      return;
    if (count > visibleRows.length) {
      void fetchNextPage({ cancelRefetch: false });
      return;
    }
    if (
      !embedded ||
      rowLimit !== "all" ||
      !loadMarker.current ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting)
          void fetchNextPage({ cancelRefetch: false });
      },
      { rootMargin: "300px" },
    );
    observer.observe(loadMarker.current);
    return () => observer.disconnect();
  }, [
    hasNextPage,
    isRowsFetching,
    isFetchNextPageError,
    viewState.kanban,
    count,
    visibleRows.length,
    fetchNextPage,
    embedded,
    rowLimit,
  ]);

  const record = useDatabaseRecord({
    embedded,
    rows: visibleRows,
    pageSize,
    count,
    board: !!viewState.kanban,
    groupKey: viewState.kanban ? boardGroup : activeGroupKey,
    reveal: grid.reveal,
    expand: setExpanded,
    hasNext: !!hasNextPage && !isFetchNextPageError,
    fetching: isRowsFetching,
    fetch: useCallback(() => {
      void fetchNextPage({ cancelRefetch: false });
    }, [fetchNextPage]),
  });
  const openRecord = record.open;
  const activeFilterCount = activeServerFilters.length;

  const selectedRowIds = useMemo(
    () =>
      viewState.kanban
        ? Object.keys(selectedRowPageIds).filter((id) => selectedRowPageIds[id])
        : getSelectedPreparedRowIds(
            selectedRowPageIds,
            preparedRows.filter((row) => row.canWrite !== false),
          ),
    [preparedRows, selectedRowPageIds, viewState.kanban],
  );
  const selectionMode = !isMobileViewport || selectedRowIds.length > 0;
  const showSelection = isEditable && selectionMode;
  const enterSelection = (pageId: string) =>
    setSelectedRowPageIds({ [pageId]: true });
  const columnWidth = (id: string) =>
    viewState.columnWidths?.[id] ?? (isMobileViewport ? 162 : 220);

  useEffect(() => {
    if (isEditable) {
      return;
    }

    setSelectedRowPageIds({});
  }, [isEditable]);

  useEffect(() => {
    if (!editingCellKey) {
      return;
    }

    const focusOrigin = editingFocusOrigin.current;
    const session = editingSession.current;
    const frameId = window.requestAnimationFrame(() => {
      if (
        editingCellKeyRef.current !== editingCellKey ||
        editingSession.current !== session
      ) {
        return;
      }
      const activeCell = Array.from(
        tableViewportRef.current?.querySelectorAll<HTMLElement>(
          "[data-database-cell-key]",
        ) ?? [],
      ).find((cell) => cell.dataset.databaseCellKey === editingCellKey);
      const editor = activeCell?.querySelector<HTMLElement>(
        'textarea, input, button, [role="combobox"], [tabindex]:not([tabindex="-1"])',
      );

      const focusedElement = document.activeElement;
      if (
        focusedElement !== document.body &&
        focusedElement !== focusOrigin &&
        !activeCell?.contains(focusedElement)
      ) {
        return;
      }
      (editor ?? activeCell)?.focus();
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [editingCellKey]);

  useEffect(() => {
    if (Object.keys(optimisticallyDeletedRowPageIds).length === 0) {
      return;
    }

    setSelectedRowPageIds((previousSelection) => {
      const nextSelection = { ...previousSelection };
      let hasChanges = false;

      for (const pageId of Object.keys(nextSelection)) {
        if (!optimisticallyDeletedRowPageIds[pageId]) {
          continue;
        }

        hasChanges = true;
        delete nextSelection[pageId];
      }

      return hasChanges ? nextSelection : previousSelection;
    });
  }, [optimisticallyDeletedRowPageIds]);

  const toggleSelectAllPreparedRows = (checked: boolean) => {
    if (!checked) {
      setSelectedRowPageIds({});
      return;
    }

    const nextSelection: Record<string, boolean> = {};
    for (const row of preparedRows.filter((row) => row.canWrite !== false)) {
      nextSelection[row.pageId] = true;
    }
    setSelectedRowPageIds(nextSelection);
  };

  const startEditing = (
    row: IDatabaseRowWithCells,
    property: IDatabaseProperty,
  ) => {
    if (
      !isEditable ||
      row.canWrite === false ||
      isDatabaseComputedProperty(property.type)
    ) {
      return;
    }

    const key = `${row.pageId}:${property.id}`;
    editingFocusOrigin.current = document.activeElement;
    editingSession.current += 1;
    setEditingCellKey(key);
    setEditingValue(
      cellConflicts[key]
        ? cellConflicts[key].draftValue
        : extractCurrentDatabaseCellValue(getRawCellValue(row, property.id)),
    );
  };

  const resolveCellConflict = (
    conflict: DatabaseCellConflict,
    current: DatabaseCellReview,
  ) => {
    cellRevisions.current.set(conflict.key, current.revision);
    updateRowCells(current.row.pageId, () => current.row.cells ?? []);
    setCellConflicts((previous) => {
      if (previous[conflict.key] !== conflict) return previous;
      const next = { ...previous };
      delete next[conflict.key];
      return next;
    });
    setReviewedCellKey((key) => (key === conflict.key ? null : key));
    if (
      editingSession.current === conflict.session &&
      editingCellKeyRef.current === conflict.key
    ) {
      setEditingCellKey(null);
      setEditingValue("");
    }
    void invalidateDatabaseRowContext({ databaseId }, { client: queryClient });
  };

  const saveEditing = async (
    row: IDatabaseRowWithCells,
    property: IDatabaseProperty,
    nextValue?: unknown,
    recovery?: { conflict: DatabaseCellConflict; current: DatabaseCellReview },
  ) => {
    const key = `${row.pageId}:${property.id}`;
    /**
     * For regular fields, we save only from the active edit-state.
     * For checkboxes, we allow direct saving from view mode via nextValue.
     */
    if (
      !isEditable ||
      row.canWrite === false ||
      isDatabaseComputedProperty(property.type) ||
      (typeof nextValue === "undefined" && editingCellKeyRef.current !== key)
    ) {
      return;
    }

    const sourceValue =
      typeof nextValue === "undefined" ? editingValue : nextValue;
    if (cellConflicts[key] && !recovery) {
      setCellConflicts((previous) =>
        previous[key]
          ? {
              ...previous,
              [key]: {
                ...previous[key],
                draftValue: structuredClone(sourceValue),
                session: editingSession.current,
              },
            }
          : previous,
      );
      setCellSaveState("error");
      return false;
    }
    if (recovery && cellConflicts[key] !== recovery.conflict) return false;
    let nextCellChange: ReturnType<typeof hasEffectiveCellValueChange>;
    try {
      nextCellChange = hasEffectiveCellValueChange(row, property, sourceValue);
    } catch {
      setCellSaveState("error");
      notifications.show({ color: "red", message: t("dbTable.invalidValue") });
      return false;
    }
    if (!nextCellChange) {
      if (recovery) resolveCellConflict(recovery.conflict, recovery.current);
      if (editingCellKeyRef.current === key) {
        setEditingCellKey(null);
        setEditingValue("");
      }
      return true;
    }

    const session = editingSession.current;
    setCellSaveState("saving");
    try {
      await cellSaveCoordinator.current.save(
        key,
        async () => {
          const result = await updateCellsMutation.mutateAsync({
            pageId: row.pageId,
            payload: {
              cells: [
                {
                  propertyId: property.id,
                  value: nextCellChange.shouldDelete
                    ? null
                    : nextCellChange.normalizedValue,
                  operation: nextCellChange.shouldDelete ? "delete" : "upsert",
                  expectedRevision:
                    recovery?.current.revision ??
                    cellRevisions.current.get(key) ??
                    row.cells?.find((cell) => cell.propertyId === property.id)
                      ?.revision ??
                    0,
                },
              ],
            },
          });
          const updatedCells = result.cells;
          for (const cell of updatedCells) {
            const cellKey = `${row.pageId}:${cell.propertyId}`;
            if (cell.deletedAt) cellRevisions.current.set(cellKey, 0);
            else if (cell.revision !== undefined)
              cellRevisions.current.set(cellKey, cell.revision);
          }
          updateRowCells(row.pageId, (cells) => [
            ...cells.filter((cell) => cell.propertyId !== property.id),
            ...updatedCells.filter((cell) => !cell.deletedAt),
          ]);
          return result;
        },
        JSON.stringify(nextCellChange),
      );
      emitDatabaseInvalidation({
        invalidateRows: true,
        invalidateRowContext: true,
      });
      if (
        session === editingSession.current &&
        editingCellKeyRef.current === key
      ) {
        setEditingCellKey(null);
        setEditingValue("");
      }
      setCellSaveState("saved");
      if (recovery) {
        setCellConflicts((previous) => {
          if (previous[key] !== recovery.conflict) return previous;
          const next = { ...previous };
          delete next[key];
          return next;
        });
        setReviewedCellKey((current) => (current === key ? null : current));
      }
      return true;
    } catch (error) {
      setCellSaveState("error");
      if (isDatabaseCellConflict(error)) {
        const conflict: DatabaseCellConflict = {
          key,
          row,
          property,
          session,
          originalValue: extractCurrentDatabaseCellValue(
            getRawCellValue(row, property.id),
          ),
          draftValue: structuredClone(sourceValue),
        };
        if (isMobileViewport && editingCellKeyRef.current === key)
          setReviewedCellKey(key);
        setCellConflicts((previous) =>
          previous[key]?.session > session
            ? previous
            : { ...previous, [key]: conflict },
        );
        notifications.show({
          id: `database-cell-conflict-${key}`,
          color: "orange",
          message: t("dbTable.cellConflictToast"),
        });
      } else {
        notifications.show({
          color: "red",
          message: t("Failed to update data"),
        });
      }
      return false;
    }
  };

  const navigateEditingCell = (
    rowIndex: number,
    propertyIndex: number,
    direction: "next" | "prev" | "down",
  ) => {
    const totalRows = preparedRows.length;
    const totalColumns = displayedProperties.length;
    if (totalRows === 0 || totalColumns === 0) {
      return null;
    }

    if (direction === "down") {
      const nextRowIndex = rowIndex + 1;
      if (nextRowIndex >= totalRows) {
        return null;
      }

      return {
        rowIndex: nextRowIndex,
        propertyIndex,
      };
    }

    if (direction === "next") {
      const nextPropertyIndex = propertyIndex + 1;
      if (nextPropertyIndex < totalColumns) {
        return {
          rowIndex,
          propertyIndex: nextPropertyIndex,
        };
      }

      const nextRowIndex = rowIndex + 1;
      if (nextRowIndex >= totalRows) {
        return null;
      }

      return {
        rowIndex: nextRowIndex,
        propertyIndex: 0,
      };
    }

    const previousPropertyIndex = propertyIndex - 1;
    if (previousPropertyIndex >= 0) {
      return {
        rowIndex,
        propertyIndex: previousPropertyIndex,
      };
    }

    const previousRowIndex = rowIndex - 1;
    if (previousRowIndex < 0) {
      return null;
    }

    return {
      rowIndex: previousRowIndex,
      propertyIndex: totalColumns - 1,
    };
  };

  const parseTsvMatrix = parseDatabaseTsv;

  const applyPastedMatrix = async (
    startRowIndex: number,
    startPropertyIndex: number,
    matrix: string[][],
  ) => {
    if (!isEditable || matrix.length === 0) {
      return;
    }

    if (
      startRowIndex + matrix.length > preparedRows.length ||
      matrix.some(
        (line) => startPropertyIndex + line.length > displayedProperties.length,
      )
    ) {
      notifications.show({
        color: "red",
        message: t(
          pageSize &&
            startRowIndex + matrix.length > preparedRows.length &&
            moreRows
            ? "dbTable.expandBeforePaste"
            : "dbTable.pasteBounds",
        ),
      });
      return;
    }
    const rowsPayloadByPageId = new Map<
      string,
      Array<{
        propertyId: string;
        value: unknown;
        operation: "upsert" | "delete";
        expectedRevision?: number;
      }>
    >();

    for (let rowOffset = 0; rowOffset < matrix.length; rowOffset += 1) {
      const targetRow = preparedRows[startRowIndex + rowOffset];
      if (!targetRow) {
        break;
      }

      const values = matrix[rowOffset] ?? [];
      for (
        let propertyOffset = 0;
        propertyOffset < values.length;
        propertyOffset += 1
      ) {
        const targetProperty =
          displayedProperties[startPropertyIndex + propertyOffset];
        if (!targetProperty) {
          break;
        }
        if (
          isDatabaseComputedProperty(targetProperty.type) ||
          targetProperty.type === "file"
        )
          continue;

        const rawValue = values[propertyOffset] ?? "";
        const sourceValue =
          targetProperty.type === "checkbox" ? rawValue.trim() : rawValue;
        const nextChange = hasEffectiveCellValueChange(
          targetRow,
          targetProperty,
          sourceValue,
        );
        if (!nextChange) {
          continue;
        }

        const existingPayload = rowsPayloadByPageId.get(targetRow.pageId) ?? [];
        existingPayload.push({
          propertyId: targetProperty.id,
          value: nextChange.shouldDelete ? null : nextChange.normalizedValue,
          operation: nextChange.shouldDelete ? "delete" : "upsert",
          expectedRevision:
            targetRow.cells?.find(
              (cell) => cell.propertyId === targetProperty.id,
            )?.revision ?? 0,
        });
        rowsPayloadByPageId.set(targetRow.pageId, existingPayload);
      }
    }

    if (rowsPayloadByPageId.size === 0) {
      notifications.show({
        message: t("No changes to apply"),
      });
      return;
    }

    const rowOperations = [...rowsPayloadByPageId.entries()].map(
      ([pageId, cells]) => ({
        pageId,
        operation: "upsert_cells" as const,
        cells,
      }),
    );

    const failed = await batchOperations.run(rowOperations);
    emitDatabaseInvalidation({
      invalidateRows: true,
      invalidateRowContext: true,
    });
    setSelectedRowPageIds(Object.fromEntries(failed.map((id) => [id, true])));
  };

  const savePropertyRename = async (
    property: IDatabaseProperty,
    draftName: string,
  ) => {
    const nextName = resolveDatabasePropertyRename(property.name, draftName);

    if (!nextName) {
      return;
    }

    await updatePropertyMutation.mutateAsync({
      propertyId: property.id,
      payload: {
        name: nextName,
      },
    });

    emitDatabaseInvalidation({
      invalidateProperties: true,
      invalidateRows: true,
      invalidateRowContext: true,
    });
  };

  const startRowRename = (row: IDatabaseRowWithCells) => {
    if (!isEditable) {
      return;
    }

    const currentRowTitle = getPersistedRowTitle(row);
    setRenamingRowPageId(row.pageId);
    setRenamingRowInitialTitle(currentRowTitle);
    setRenamingRowTitleDraft(currentRowTitle);
  };

  const cancelRowRename = ({
    refreshPinnedRow = true,
  }: {
    refreshPinnedRow?: boolean;
  } = {}) => {
    const shouldReleasePinnedRow =
      pinnedCreatedRow?.pageId === renamingRowPageId;

    setRenamingRowPageId(null);
    setRenamingRowInitialTitle("");
    setRenamingRowTitleDraft("");

    if (shouldReleasePinnedRow) {
      setPinnedCreatedRow(null);
      if (refreshPinnedRow) {
        resetRowsPagination();
      }
    }
  };

  const applyRowRenameToTree = (rowUpdate: {
    pageId: string;
    title: string;
    slugId: string;
  }) => {
    setTreeData((currentTreeData) => {
      const tree = new SimpleTree<SpaceTreeNode>(currentTreeData);

      if (!tree.find(rowUpdate.pageId)) {
        return currentTreeData;
      }

      tree.update({
        id: rowUpdate.pageId,
        changes: {
          name: rowUpdate.title,
          slugId: rowUpdate.slugId,
        },
      });

      return tree.data;
    });
  };

  const saveRowRename = async (row: IDatabaseRowWithCells) => {
    if (!renamingRowPageId || renamingRowPageId !== row.pageId) {
      return;
    }

    const nextTitle = renamingRowTitleDraft.trim();
    const previousTitle = renamingRowInitialTitle.trim();

    if (!nextTitle || nextTitle === previousTitle) {
      cancelRowRename();
      return;
    }

    try {
      const updatedRow = await updateRowMutation.mutateAsync({
        pageId: row.pageId,
        payload: { title: nextTitle },
      });

      applyRowRenameToTree(updatedRow);
      emit({
        operation: "updateOne",
        spaceId,
        entity: ["pages"],
        id: updatedRow.pageId,
        payload: {
          title: updatedRow.title,
          slugId: updatedRow.slugId,
        },
      });

      emitDatabaseInvalidation({
        invalidateRows: true,
        invalidateRowContext: true,
      });
      resetRowsPagination();

      cancelRowRename({ refreshPinnedRow: false });
    } catch {
      setRenamingRowTitleDraft(previousTitle);
    }
  };

  const openRowRenameFromMenu = (row: IDatabaseRowWithCells) => {
    setTimeout(() => {
      startRowRename(row);
    }, 0);
  };

  const handleDuplicateRow = async (row: IDatabaseRowWithCells) => {
    try {
      await duplicatePage({ pageId: row.pageId });
      invalidateSidebarTree({ spaceId }, { client: queryClient });
      emitDatabaseInvalidation({
        invalidateRows: true,
        invalidateRowContext: true,
      });
      resetRowsPagination();
      notifications.show({ message: t("Page duplicated successfully") });
    } catch (err) {
      notifications.show({
        message: err.response?.data.message || "An error occurred",
        color: "red",
      });
    }
  };

  const handleCreateProperty = () => {
    const trimmedName = newPropertyName.trim();

    if (!trimmedName) {
      return;
    }

    if (newPropertyType === "select" || newPropertyType === "multi_select") {
      setPropertyCreatorOpened(false);
      setSelectPropertyDraft({
        type: newPropertyType,
        name: trimmedName,
        initialSettings: {
          options: [{ label: "", value: "", color: "gray" }],
        },
      });
      return;
    }
    if (newPropertyType === "formula") {
      setPropertyCreatorOpened(false);
      setFormulaDraftName(trimmedName);
      return;
    }

    createPropertyMutation.mutate(
      {
        name: trimmedName,
        type: newPropertyType,
      },
      {
        onSuccess: () => {
          setPropertyCreatorOpened(false);
          emitDatabaseInvalidation({
            invalidateProperties: true,
            invalidateRows: true,
            invalidateRowContext: true,
          });
          resetRowsPagination();
        },
      },
    );
    setNewPropertyName("");
    setNewPropertyType("multiline_text");
  };

  const removeRowsFromTree = (pageIds: string[]) => {
    const databaseNode = findDatabaseNodeInTree(treeData);
    if (!databaseNode) {
      return;
    }

    const rowNodesById = new Map(
      (databaseNode.children ?? []).map((childNode) => [
        childNode.id,
        childNode,
      ]),
    );

    setTreeData((currentTreeData) => {
      let nextTree = currentTreeData;
      for (const pageId of pageIds) {
        nextTree = dropTreeNode(nextTree, pageId);
      }

      const updatedDatabaseNode = findDatabaseNodeInTree(nextTree);
      if (!updatedDatabaseNode) {
        return nextTree;
      }

      return setTreeNodeHasChildren(
        nextTree,
        updatedDatabaseNode.id,
        (updatedDatabaseNode.children?.length ?? 0) > 0,
      );
    });

    for (const pageId of pageIds) {
      const rowTreeNode = rowNodesById.get(pageId);
      if (!rowTreeNode) {
        continue;
      }

      emit({
        operation: "deleteTreeNode",
        spaceId,
        payload: {
          node: rowTreeNode,
        },
      });
    }
  };

  const hideRowsOptimistically = (rowPageIds: string[]) => {
    setOptimisticallyDeletedRowPageIds((previousIds) => {
      const nextIds = { ...previousIds };
      for (const rowPageId of rowPageIds) {
        nextIds[rowPageId] = true;
      }
      return nextIds;
    });
  };

  const restoreRowsAfterUndo = (rowPageIds: string[]) => {
    setOptimisticallyDeletedRowPageIds((previousIds) => {
      const nextIds = { ...previousIds };
      for (const rowPageId of rowPageIds) {
        delete nextIds[rowPageId];
      }
      return nextIds;
    });
  };

  const hidePropertyOptimistically = (propertyId: string) => {
    setOptimisticallyDeletedPropertyIds((previousIds) => ({
      ...previousIds,
      [propertyId]: true,
    }));
  };

  const restorePropertyAfterUndo = (propertyId: string) => {
    setOptimisticallyDeletedPropertyIds((previousIds) => {
      const nextIds = { ...previousIds };
      delete nextIds[propertyId];
      return nextIds;
    });
  };

  const executeDeleteRows = async (rowPageIds: string[]) => {
    const uniqueRowPageIds = [...new Set(rowPageIds)];
    if (uniqueRowPageIds.length === 0) {
      return;
    }

    const failed = await batchOperations.run(
      uniqueRowPageIds.map((pageId) => ({ pageId, operation: "delete_row" })),
    );
    emitDatabaseInvalidation({
      invalidateRows: true,
      invalidateRowContext: true,
    });
    removeRowsFromTree(uniqueRowPageIds.filter((id) => !failed.includes(id)));
    setSelectedRowPageIds(Object.fromEntries(failed.map((id) => [id, true])));
    restoreRowsAfterUndo(uniqueRowPageIds);
  };

  const scheduleDeleteRows = (rowPageIds: string[]) => {
    const pendingRowPageIds = new Set(
      [...pendingRowDeletionsRef.current.values()].flatMap(
        (pendingDeletion) => pendingDeletion.rowIds,
      ),
    );
    const uniqueRowPageIds = [...new Set(rowPageIds)].filter(
      (rowPageId) => !pendingRowPageIds.has(rowPageId),
    );
    if (uniqueRowPageIds.length === 0) {
      return;
    }

    const token = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    hideRowsOptimistically(uniqueRowPageIds);
    setSelectedRowPageIds((previousSelection) => {
      const nextSelection = { ...previousSelection };
      for (const rowPageId of uniqueRowPageIds) {
        delete nextSelection[rowPageId];
      }
      return nextSelection;
    });

    const timeoutId = setTimeout(() => {
      const pendingDeletion = pendingRowDeletionsRef.current.get(token);
      if (!pendingDeletion) {
        return;
      }

      pendingRowDeletionsRef.current.delete(token);
      notifications.hide(`database-row-delete-${token}`);

      void executeDeleteRows(pendingDeletion.rowIds).catch(() => {
        restoreRowsAfterUndo(pendingDeletion.rowIds);
        notifications.show({
          color: "red",
          message: t("Failed to delete page"),
        });
      });
    }, DELETE_GRACE_PERIOD_MS);

    pendingRowDeletionsRef.current.set(token, {
      timeoutId,
      rowIds: uniqueRowPageIds,
    });

    notifications.show({
      id: `database-row-delete-${token}`,
      autoClose: DELETE_GRACE_PERIOD_MS + 1000,
      message: (
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">
            {t("Delete row")} ({uniqueRowPageIds.length})
          </Text>
          <Button
            variant="subtle"
            size="compact-xs"
            onClick={() => {
              const pendingDeletion = pendingRowDeletionsRef.current.get(token);
              if (!pendingDeletion) {
                return;
              }

              clearTimeout(pendingDeletion.timeoutId);
              pendingRowDeletionsRef.current.delete(token);
              notifications.hide(`database-row-delete-${token}`);
              restoreRowsAfterUndo(pendingDeletion.rowIds);
            }}
          >
            {t("Undo")}
          </Button>
        </Group>
      ),
    });
  };

  const confirmDeleteRows = (rowPageIds: string[]) => {
    const pendingRowPageIds = new Set(
      [...pendingRowDeletionsRef.current.values()].flatMap(
        (pendingDeletion) => pendingDeletion.rowIds,
      ),
    );
    const uniqueRowPageIds = [...new Set(rowPageIds)].filter(
      (rowPageId) => !pendingRowPageIds.has(rowPageId),
    );
    if (uniqueRowPageIds.length === 0) {
      return;
    }

    const isMultipleRows = uniqueRowPageIds.length > 1;

    modals.openConfirmModal({
      title: t("Delete"),
      children: (
        <Text size="sm">
          {isMultipleRows
            ? t("Delete rows confirm with undo", {
                count: uniqueRowPageIds.length,
              })
            : t("Delete row confirm with undo")}
        </Text>
      ),
      labels: {
        confirm: t("Delete"),
        cancel: t("Cancel"),
      },
      confirmProps: { color: "red" },
      onConfirm: () => {
        scheduleDeleteRows(uniqueRowPageIds);
      },
    });
  };

  const scheduleDeleteProperty = (property: IDatabaseProperty) => {
    if (pendingPropertyDeletionsRef.current.has(property.id)) {
      return;
    }

    hidePropertyOptimistically(property.id);

    const timeoutId = setTimeout(() => {
      const scheduledTimeoutId = pendingPropertyDeletionsRef.current.get(
        property.id,
      );
      if (!scheduledTimeoutId) {
        return;
      }

      pendingPropertyDeletionsRef.current.delete(property.id);
      notifications.hide(`database-property-delete-${property.id}`);

      void deletePropertyMutation
        .mutateAsync(property.id)
        .then(() => {
          emitDatabaseInvalidation({
            invalidateProperties: true,
            invalidateRows: true,
            invalidateRowContext: true,
          });
          resetRowsPagination();
        })
        .catch(() => {
          restorePropertyAfterUndo(property.id);
          notifications.show({
            color: "red",
            message: t("Failed to update data"),
          });
        });
    }, DELETE_GRACE_PERIOD_MS);

    pendingPropertyDeletionsRef.current.set(property.id, timeoutId);

    notifications.show({
      id: `database-property-delete-${property.id}`,
      autoClose: DELETE_GRACE_PERIOD_MS + 1000,
      message: (
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">
            {t("Delete property with name", { name: property.name })}
          </Text>
          <Button
            variant="subtle"
            size="compact-xs"
            onClick={() => {
              const scheduledTimeoutId =
                pendingPropertyDeletionsRef.current.get(property.id);
              if (!scheduledTimeoutId) {
                return;
              }

              clearTimeout(scheduledTimeoutId);
              pendingPropertyDeletionsRef.current.delete(property.id);
              notifications.hide(`database-property-delete-${property.id}`);
              restorePropertyAfterUndo(property.id);
            }}
          >
            {t("Undo")}
          </Button>
        </Group>
      ),
    });
  };

  const confirmDeleteProperty = (property: IDatabaseProperty) => {
    modals.openConfirmModal({
      title: t("Delete"),
      children: (
        <Text size="sm">
          {t("Delete property confirm with undo and values", {
            name: property.name,
          })}
        </Text>
      ),
      labels: {
        confirm: t("Delete"),
        cancel: t("Cancel"),
      },
      confirmProps: { color: "red" },
      onConfirm: () => {
        scheduleDeleteProperty(property);
      },
    });
  };

  const clearFilters = () => {
    setFilters([cloneDefaultFilter()]);
  };

  const resetTableViewState = () => {
    setFilters([cloneDefaultFilter()]);
    setSortState(null);
  };

  const handleChangeSortProperty = (value: string | null) => {
    if (!value) {
      setSortState(null);
      return;
    }

    setSortState((previousSortState) => ({
      propertyId: value,
      direction: previousSortState?.direction ?? "asc",
    }));
  };

  const handleSortDirectionChange = (value: string | null) => {
    if (!value || !sortState) {
      return;
    }

    setSortState({
      propertyId: sortState.propertyId,
      direction: value as IDatabaseRowsSortDirection,
    });
  };

  const loadMoreRows = () => {
    if (hasNextPage && !isRowsFetching)
      void fetchNextPage({ cancelRefetch: false });
  };

  const applyBulkUpdate = async () => {
    if (!bulkPropertyId || selectedRowIds.length === 0) {
      return;
    }

    const targetProperty = activeProperties.find(
      (property) => property.id === bulkPropertyId,
    );
    if (!targetProperty) {
      return;
    }

    const sourceValue = bulkValue;
    const rowByPageId = new Map(rows.map((row) => [row.pageId, row]));
    const rowsToUpdate: Array<{
      pageId: string;
      shouldDelete: boolean;
      value: unknown;
    }> = [];

    for (const pageId of selectedRowIds) {
      const row = rowByPageId.get(pageId);
      if (!row) {
        continue;
      }

      const nextChange = hasEffectiveCellValueChange(
        row,
        targetProperty,
        sourceValue,
      );
      if (!nextChange) {
        continue;
      }

      rowsToUpdate.push({
        pageId,
        shouldDelete: nextChange.shouldDelete,
        value: nextChange.normalizedValue,
      });
    }

    if (rowsToUpdate.length === 0) {
      notifications.show({
        message: t("No changes to apply"),
      });
      return;
    }

    const failed = await batchOperations.run(
      rowsToUpdate.map((row) => ({
        pageId: row.pageId,
        operation: "upsert_cells",
        cells: [
          {
            propertyId: targetProperty.id,
            value: row.shouldDelete ? null : row.value,
            operation: row.shouldDelete ? "delete" : "upsert",
            expectedRevision:
              rowByPageId
                .get(row.pageId)
                ?.cells?.find((cell) => cell.propertyId === targetProperty.id)
                ?.revision ?? 0,
          },
        ],
      })),
    );
    emitDatabaseInvalidation({
      invalidateRows: true,
      invalidateRowContext: true,
    });
    setSelectedRowPageIds(Object.fromEntries(failed.map((id) => [id, true])));
  };

  const bulkDeleteSelectedRows = () => {
    if (selectedRowIds.length === 0) {
      return;
    }

    confirmDeleteRows(selectedRowIds);
  };

  const propertyCreator = (
    <Popover
      opened={propertyCreatorOpened}
      onChange={setPropertyCreatorOpened}
      position="bottom-start"
      width={300}
      withinPortal
    >
      <Popover.Target>
        <Button
          variant="default"
          leftSection={<IconPlus size={14} />}
          onClick={() => setPropertyCreatorOpened((opened) => !opened)}
          aria-expanded={propertyCreatorOpened}
        >
          {t("dbTable.addProperty")}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          <TextInput
            aria-label={t("New column name")}
            placeholder={t("New column")}
            value={newPropertyName}
            onChange={(event) => setNewPropertyName(event.currentTarget.value)}
          />
          <Select
            aria-label={t("Property type")}
            comboboxProps={{ withinPortal: false }}
            value={newPropertyType}
            data={DATABASE_PROPERTY_TYPES.map((propertyType) => ({
              value: propertyType,
              label: propertyTypeLabels[propertyType],
            }))}
            onChange={(value) => {
              if (!value) {
                return;
              }

              setNewPropertyType(value as DatabasePropertyType);
            }}
            allowDeselect={false}
            renderOption={renderPropertyTypeOption}
            leftSection={renderPropertyTypeIcon(newPropertyType, 16)}
          />
          <Button
            leftSection={<IconPlus size={14} />}
            onClick={handleCreateProperty}
            loading={createPropertyMutation.isPending}
            disabled={!newPropertyName.trim()}
          >
            {t("Property")}
          </Button>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
  const chooseLayout = (type: string | null) => {
    setBoardGroup(undefined);
    setActiveGroupKey(undefined);
    if (type === "kanban")
      setViewStateDraft((current) => ({
        ...current,
        version: 3,
        groupBy: activeProperties.find((p) => p.type === "select")?.id ?? null,
        kanban: {
          columnOrder: [],
          hiddenColumns: [],
          cardProperties: [],
        },
      }));
    else
      setViewStateDraft(({ kanban, ...current }) => ({
        ...current,
        version: 3,
      }));
  };
  const secondaryViewControls = (
    <>
      <Select
        aria-label={t("dbBoard.layout")}
        disabled={!arePropertiesLoaded}
        w={125}
        value={viewState.kanban ? "kanban" : "table"}
        allowDeselect={false}
        data={[
          { value: "table", label: t("Table") },
          { value: "kanban", label: t("dbBoard.board") },
        ]}
        onChange={chooseLayout}
      />
      {selectedViewId && isEditable && (
        <Button
          variant="default"
          onClick={() => viewAutosave.save()}
          disabled={!viewAutosave.nameValid || viewAutosave.status !== "dirty"}
          loading={viewAutosave.status === "saving"}
        >
          {t("dbBoard.saveShared")}
        </Button>
      )}
      {!embedded && (
        <AccessibleActionIcon
          label={t(
            toolbarPinned ? "dbTable.unpinToolbar" : "dbTable.pinToolbar",
          )}
          aria-pressed={toolbarPinned}
          onClick={() => setToolbarPinned((pinned) => !pinned)}
        >
          {toolbarPinned ? <IconPinnedOff size={18} /> : <IconPin size={18} />}
        </AccessibleActionIcon>
      )}
    </>
  );

  return (
    <Paper
      data-database-root=""
      ref={record.root}
      className={classes.root}
      radius={0}
      p={0}
    >
      {record.pageId && DatabaseRecordDrawer && (
        <Suspense fallback={<Loader aria-label={t("Loading...")} />}>
          <DatabaseRecordDrawer
            pageId={record.pageId}
            scope={{
              databaseId,
              viewId: selectedViewId ?? undefined,
              groupKey: record.groupKey,
              viewState: queryViewState,
              adjacent: record.adjacent,
            }}
            spaceSlug={spaceSlug}
            isEditable={canEditRecords}
            embedded={!!embedded}
            onNavigate={record.go}
            onClose={record.close}
          />
        </Suspense>
      )}
      <Group
        className={classes.viewToolbar}
        data-pinned={!embedded && toolbarPinned}
        role="toolbar"
        aria-label={t("dbTable.viewSettings")}
        justify="space-between"
        mb={isMobileViewport ? 0 : "xs"}
        align="center"
        wrap="wrap"
      >
        {selectedRowIds.length > 0 ? (
          <>
            {viewState.kanban && selectedRowIds.length > 0 && (
              <Group>
                <Text size="sm">
                  {t("dbTable.selected", { count: selectedRowIds.length })}
                </Text>
                <Button
                  variant="subtle"
                  onClick={() => setSelectedRowPageIds({})}
                >
                  {t("Cancel")}
                </Button>
              </Group>
            )}
            {isEditable && !viewState.kanban && selectedRowIds.length > 0 && (
              <div className={classes.selection}>
                <Group wrap="wrap">
                  <Text size="sm">
                    {t("dbTable.selected", { count: selectedRowIds.length })}
                  </Text>
                  <Select
                    aria-label={t("Bulk update property")}
                    w={220}
                    placeholder={t("Property")}
                    data={displayedProperties
                      .filter(
                        (property) =>
                          !isDatabaseComputedProperty(property.type) &&
                          property.type !== "file",
                      )
                      .map((property) => ({
                        value: property.id,
                        label: property.name,
                      }))}
                    value={bulkPropertyId}
                    onChange={(value) => setBulkPropertyId(value)}
                  />
                  {activeProperties.find(
                    (property) => property.id === bulkPropertyId,
                  ) && (
                    <DatabaseCellRenderer
                      property={
                        activeProperties.find(
                          (property) => property.id === bulkPropertyId,
                        )!
                      }
                      value={bulkValue}
                      isEditable
                      isEditing
                      editingValue={bulkValue}
                      spaceId={spaceId}
                      pageOptions={pageReferenceOptions}
                      pageReferenceUrlById={pageReferenceUrlById}
                      onStartEdit={() => undefined}
                      onChange={setBulkValue}
                      onSave={() => undefined}
                    />
                  )}
                  <Button
                    loading={batchOperations.pending}
                    onClick={() =>
                      void applyBulkUpdate().catch(() =>
                        notifications.show({
                          color: "red",
                          message: t("dbTable.invalidValue"),
                        }),
                      )
                    }
                  >
                    {t("Update")}
                  </Button>
                  <Button
                    color="red"
                    variant="light"
                    onClick={bulkDeleteSelectedRows}
                  >
                    {t("Delete")}
                  </Button>
                  <Button
                    variant="subtle"
                    onClick={() => setSelectedRowPageIds({})}
                  >
                    {t("Cancel")}
                  </Button>
                </Group>
              </div>
            )}
          </>
        ) : (
          <>
            {isEditable && (!isMobileViewport || !viewState.kanban) && (
              <Group gap="xs" wrap="wrap" className={classes.createControls}>
                {!isMobileViewport && propertyCreator}

                {!viewState.kanban && (
                  <Button
                    className={classes.createRowButton}
                    aria-label={t("Row")}
                    variant="light"
                    leftSection={<IconPlus size={14} />}
                    onClick={() => void handleCreateRow()}
                    loading={createRowMutation.isPending}
                    disabled={
                      createRowMutation.isPending || Boolean(pinnedCreatedRow)
                    }
                  >
                    <span className={classes.createRowLabel}>{t("Row")}</span>
                  </Button>
                )}
              </Group>
            )}

            {summaryQuery.data && !isMobileViewport && (
              <Text c="dimmed" size="xs">
                {t("Rows")}: {summaryQuery.data.count}
              </Text>
            )}
            <Group
              wrap={isMobileViewport ? "nowrap" : "wrap"}
              gap={isMobileViewport ? 4 : "md"}
              className={classes.primaryViewControls}
            >
              <Group
                gap="xs"
                wrap="nowrap"
                className={classes.viewSelectorGroup}
              >
                <Select
                  aria-label={t("View")}
                  placeholder={t("View")}
                  w={isMobileViewport ? undefined : 200}
                  className={classes.viewSelector}
                  styles={
                    isMobileViewport
                      ? {
                          input: {
                            height: 44,
                            fontSize: 16,
                            textOverflow: "ellipsis",
                          },
                        }
                      : undefined
                  }
                  data={databaseViews.map((view) => ({
                    value: view.id,
                    label: view.name,
                  }))}
                  value={selectedViewId}
                  allowDeselect={false}
                  onChange={(viewId) => {
                    setSelectedViewId(viewId);
                    if (!viewId) {
                      setViewNameDraft("");
                    }
                  }}
                  clearable
                />
              </Group>

              {isMobileViewport && (
                <AccessibleActionIcon
                  size={44}
                  label={t(viewState.kanban ? "Table" : "dbBoard.board")}
                  disabled={!arePropertiesLoaded}
                  variant="light"
                  onClick={() =>
                    chooseLayout(viewState.kanban ? "table" : "kanban")
                  }
                >
                  {viewState.kanban ? (
                    <IconTable size={18} />
                  ) : (
                    <IconLayoutKanban size={18} />
                  )}
                </AccessibleActionIcon>
              )}
              {!isMobileViewport && secondaryViewControls}
              <DatabaseViewControls
                nameError={
                  selectedViewId && isEditable && !viewAutosave.nameValid
                    ? t("database.editor.nameRequired")
                    : undefined
                }
                nestedOverlayOpened={
                  propertyCreatorOpened ||
                  Boolean(formulaDraftName || formulaSettingsProperty)
                }
                onClose={() => setPropertyCreatorOpened(false)}
                boardSettings={
                  viewState.kanban ? (
                    <DatabaseKanbanSettings
                      state={queryViewState}
                      properties={activeProperties}
                      summary={summaryQuery.data}
                      onChange={(next) => {
                        setViewStateDraft(next);
                        setVisibleColumns(next.visibleColumns);
                        setBoardGroup(undefined);
                      }}
                    />
                  ) : undefined
                }
                state={viewState}
                properties={activeProperties}
                onChange={(state) => {
                  setViewStateDraft(state);
                  setVisibleColumns(state.visibleColumns);
                  setActiveGroupKey(undefined);
                }}
              >
                {isMobileViewport && (
                  <Group wrap="wrap">
                    {isEditable && propertyCreator}
                    {secondaryViewControls}
                  </Group>
                )}
                {isEditable && (
                  <Group align="flex-end">
                    <TextInput
                      label={t("Name")}
                      value={viewNameDraft}
                      data-autofocus={
                        selectedViewId && !viewAutosave.nameValid
                          ? true
                          : undefined
                      }
                      error={
                        selectedViewId && !viewAutosave.nameValid
                          ? t("database.editor.nameRequired")
                          : undefined
                      }
                      onChange={(event) =>
                        setViewNameDraft(event.currentTarget.value)
                      }
                    />
                    {!selectedViewId ? (
                      <Button
                        variant="default"
                        onClick={() => void saveCurrentView()}
                        loading={createViewMutation.isPending}
                        disabled={!viewAutosave.nameValid}
                      >
                        {t("Create")}
                      </Button>
                    ) : (
                      <AccessibleActionIcon
                        label={t("Delete")}
                        color="red"
                        loading={deleteViewMutation.isPending}
                        onClick={() => void deleteCurrentView()}
                      >
                        <IconTrash size={16} />
                      </AccessibleActionIcon>
                    )}
                  </Group>
                )}
                {isEditable && (
                  <DatabaseKeyProperties
                    databaseId={databaseId}
                    spaceId={spaceId}
                    properties={activeProperties}
                  />
                )}
              </DatabaseViewControls>
            </Group>
          </>
        )}
      </Group>
      {Object.values(cellConflicts).map((conflict) => (
        <Alert
          key={conflict.key}
          id={`database-cell-conflict-${conflict.key}`}
          color="orange"
          mb="sm"
          role="alert"
        >
          <Group justify="space-between">
            <Text size="sm">
              {t("dbTable.cellConflictNotice", {
                row: getRowTitle(conflict.row, t("Untitled")),
                property: conflict.property.name,
              })}
            </Text>
            <Button
              variant="light"
              size="xs"
              onClick={() => setReviewedCellKey(conflict.key)}
            >
              {t("dbTable.cellConflictReview")}
            </Button>
          </Group>
        </Alert>
      ))}
      <DatabaseCellConflictDialog
        conflict={
          reviewedCellKey ? (cellConflicts[reviewedCellKey] ?? null) : null
        }
        databaseId={databaseId}
        spaceId={spaceId}
        onClose={() => setReviewedCellKey(null)}
        onUseCurrent={resolveCellConflict}
        onApply={(conflict, current) =>
          saveEditing(current.row, current.property, conflict.draftValue, {
            conflict,
            current,
          }).then((saved) => saved === true)
        }
        onReturnFocus={(conflict) => {
          if (editingSession.current !== conflict.session) return;
          const cell = Array.from(
            tableViewportRef.current?.querySelectorAll<HTMLElement>(
              "[data-database-cell-key]",
            ) ?? [],
          ).find((element) => element.dataset.databaseCellKey === conflict.key);
          const active = document.activeElement;
          if (!active || active === document.body || cell?.contains(active))
            cell?.focus({ preventScroll: true });
        }}
      />
      <Group className={classes.feedback}>
        {selectedViewId && (
          <Text size="sm" role="status">
            {t(`dbTable.${viewAutosave.status}`)}
          </Text>
        )}
        {viewAutosave.status === "error" && (
          <Button
            size="xs"
            disabled={!viewAutosave.nameValid}
            onClick={viewAutosave.retry}
          >
            {t("Retry")}
          </Button>
        )}
        {viewAutosave.status === "conflict" && (
          <>
            <Button size="xs" onClick={viewAutosave.reload}>
              {t("dbTable.loadLatest")}
            </Button>
            <Button
              size="xs"
              disabled={!viewAutosave.nameValid}
              onClick={viewAutosave.overwrite}
            >
              {t("dbTable.applyMine")}
            </Button>
          </>
        )}
        {cellSaveState !== "idle" && (
          <Text size="sm" role="status">
            {t(`dbTable.${cellSaveState}`)}
          </Text>
        )}
      </Group>
      {(rowsError || propertiesError || summaryQuery.isError) && (
        <Alert color="red" mb="sm" role="alert">
          {t("Failed to load data")}{" "}
          <Button
            size="xs"
            onClick={() => {
              if (rowsError) {
                if (isFetchNextPageError) loadMoreRows();
                else void refetchRows();
              }
              if (propertiesError) void refetchProperties();
              if (summaryQuery.isError) void summaryQuery.refetch();
            }}
          >
            {t("Retry")}
          </Button>
        </Alert>
      )}
      {!viewState.kanban && isRowsPending && (
        <Loader aria-label={t("Loading...")} />
      )}
      {!viewState.kanban &&
        !isRowsPending &&
        !rowsError &&
        rows.length === 0 && (
          <EmptyState
            compact
            icon={IconList}
            title={t(
              queryViewState.filter?.conditions.length
                ? "dbTable.noResults"
                : "dbTable.emptyDatabase",
            )}
          />
        )}
      {summaryQuery.data &&
        !!(
          queryViewState.filter?.conditions.length ||
          queryViewState.sorts.length ||
          (viewState.groupBy && !viewState.kanban)
        ) && (
          <Group mb="xs" gap="xs">
            {!!(
              queryViewState.filter?.conditions.length ||
              queryViewState.sorts.length
            ) && (
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => {
                  setViewStateDraft((current) => ({
                    ...current,
                    sorts: [],
                    filter: undefined,
                  }));
                  setActiveGroupKey(undefined);
                }}
              >
                {t("dbTable.clearConditions", {
                  filters: queryViewState.filter?.conditions.length ?? 0,
                  sorts: queryViewState.sorts.length,
                })}
              </Button>
            )}
            {viewState.groupBy && !viewState.kanban && (
              <>
                <Button
                  size="compact-sm"
                  variant={activeGroupKey === undefined ? "filled" : "default"}
                  onClick={() => setActiveGroupKey(undefined)}
                >
                  {t("dbTable.allRows")}
                </Button>
                {summaryQuery.data.groups.map((group) => (
                  <Button
                    key={group.key}
                    size="compact-sm"
                    variant={
                      activeGroupKey === group.key ? "filled" : "default"
                    }
                    onClick={() => setActiveGroupKey(group.key)}
                  >
                    {group.label || t("Empty value")} ({group.count})
                  </Button>
                ))}
              </>
            )}
          </Group>
        )}

      {viewState.kanban ? (
        <DatabaseKanbanView
          key={databaseId + selectedViewId + viewState.groupBy}
          databaseId={databaseId}
          spaceId={spaceId}
          isEditable={isEditable}
          properties={activeProperties}
          view={databaseViews.find((v) => v.id === selectedViewId)}
          state={queryViewState}
          summary={summaryQuery.data}
          onChange={(next) => {
            setViewStateDraft(next);
            setVisibleColumns(next.visibleColumns);
          }}
          selectionMode={selectionMode}
          onEnterSelection={enterSelection}
          onCreated={emitDatabaseInvalidation}
          selection={selectedRowPageIds}
          onSelect={(id, selected) =>
            setSelectedRowPageIds((current) => ({ ...current, [id]: selected }))
          }
          onOpen={(row, group, index) => {
            setBoardGroup(group);
            openRecord(row.pageId, group, index);
          }}
        />
      ) : (
        <DictionaryHighlightLayer
          terms={activeDictionaryTerms}
          spaceId={spaceId}
          canCreate={dictionaryEnabled && canManageDictionary}
          enableSelectionCreate
        >
          <div
            ref={attachGrid}
            data-database-grid=""
            className={classes.databaseScroll}
            data-sparse={sparseTable}
            style={
              {
                minHeight: grid.minHeight,
                "--database-title-column-left": showSelection
                  ? isMobileViewport
                    ? "40px"
                    : "52px"
                  : "0px",
              } as CSSProperties
            }
          >
            <Table
              withTableBorder
              withColumnBorders
              layout={sparseTable ? "fixed" : "auto"}
              className={classes.databaseTable}
              data-sparse={sparseTable}
            >
              {sparseTable && (
                <colgroup>
                  {showSelection && (
                    <col style={{ width: isMobileViewport ? 40 : 52 }} />
                  )}
                  <col />
                </colgroup>
              )}
              <Table.Thead>
                <Table.Tr>
                  {showSelection && (
                    <Table.Th
                      w={isMobileViewport ? 40 : 52}
                      className={classes.selectColumn}
                    >
                      <Checkbox
                        aria-label={t("Select all rows")}
                        checked={
                          preparedRows.length > 0 &&
                          selectedRowIds.length === preparedRows.length
                        }
                        indeterminate={
                          selectedRowIds.length > 0 &&
                          selectedRowIds.length < preparedRows.length
                        }
                        onChange={(event) =>
                          toggleSelectAllPreparedRows(
                            event.currentTarget.checked,
                          )
                        }
                      />
                    </Table.Th>
                  )}
                  <Table.Th className={classes.titleColumn}>
                    <Group gap={4} wrap="nowrap" justify="space-between">
                      {t("Title")}
                      {isMobileViewport && grid.wide && !sparseTable && (
                        <IconArrowsHorizontal
                          size={17}
                          role="img"
                          aria-label={t(
                            "Scroll horizontally to see all columns",
                          )}
                        />
                      )}
                    </Group>
                  </Table.Th>
                  {displayedProperties.map((property, propertyIndex) => (
                    <Table.Th
                      key={property.id}
                      miw={columnWidth(property.id)}
                      w={columnWidth(property.id)}
                      className={classes.propertyHeader}
                      style={
                        {
                          "--database-property-width": `${columnWidth(property.id)}px`,
                        } as CSSProperties
                      }
                      data-database-property-id={property.id}
                      data-dragging={draggedPropertyId === property.id}
                      data-drop-target={
                        Boolean(draggedPropertyId) &&
                        dragOverPropertyId === property.id &&
                        draggedPropertyId !== property.id
                      }
                      onDragOver={(event) => {
                        const movedPropertyId = draggedPropertyIdRef.current;
                        if (
                          !isEditable ||
                          !movedPropertyId ||
                          movedPropertyId === property.id
                        ) {
                          return;
                        }

                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        setDragOverPropertyId(property.id);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        const movedPropertyId =
                          resolveDraggedDatabasePropertyId(
                            draggedPropertyIdRef.current,
                            event.dataTransfer,
                          );

                        clearPropertyDragState();

                        if (
                          movedPropertyId &&
                          movedPropertyId !== property.id
                        ) {
                          void moveProperty(movedPropertyId, property.id);
                        }
                      }}
                    >
                      <Group
                        className={classes.propertyHeaderContent}
                        justify="space-between"
                        gap={4}
                        wrap="nowrap"
                      >
                        {isEditable ? (
                          <>
                            <AccessibleActionIcon
                              className={classes.propertyDragHandle}
                              variant="subtle"
                              label={t("Move")}
                              tooltip={false}
                              draggable
                              disabled={updatePropertyMutation.isPending}
                              style={{ touchAction: "none" }}
                              onPointerDown={(event) => {
                                if (event.pointerType === "mouse") {
                                  return;
                                }

                                event.preventDefault();
                                event.currentTarget.setPointerCapture(
                                  event.pointerId,
                                );
                                draggedPropertyIdRef.current = property.id;
                                setDraggedPropertyId(property.id);
                                setDragOverPropertyId(null);
                              }}
                              onPointerMove={(event) => {
                                const movedPropertyId =
                                  draggedPropertyIdRef.current;
                                if (
                                  event.pointerType === "mouse" ||
                                  !movedPropertyId
                                ) {
                                  return;
                                }

                                event.preventDefault();
                                const targetPropertyId = getPropertyIdAtPoint(
                                  event.clientX,
                                  event.clientY,
                                );
                                setDragOverPropertyId(
                                  targetPropertyId &&
                                    targetPropertyId !== movedPropertyId
                                    ? targetPropertyId
                                    : null,
                                );
                              }}
                              onPointerUp={(event) => {
                                if (event.pointerType === "mouse") {
                                  return;
                                }

                                const movedPropertyId =
                                  draggedPropertyIdRef.current;
                                const targetPropertyId = getPropertyIdAtPoint(
                                  event.clientX,
                                  event.clientY,
                                );
                                clearPropertyDragState();

                                if (
                                  movedPropertyId &&
                                  targetPropertyId &&
                                  movedPropertyId !== targetPropertyId
                                ) {
                                  void moveProperty(
                                    movedPropertyId,
                                    targetPropertyId,
                                  );
                                }
                              }}
                              onPointerCancel={clearPropertyDragState}
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = "move";
                                event.dataTransfer.setData(
                                  DATABASE_PROPERTY_DRAG_MIME,
                                  property.id,
                                );
                                event.dataTransfer.setData(
                                  "text/plain",
                                  property.id,
                                );
                                draggedPropertyIdRef.current = property.id;
                                setDraggedPropertyId(property.id);
                                setDragOverPropertyId(null);
                              }}
                              onDragEnd={clearPropertyDragState}
                              onKeyDown={(event) => {
                                if (event.key === "ArrowLeft") {
                                  event.preventDefault();
                                  movePropertyByVisibleOffset(property.id, -1);
                                }

                                if (event.key === "ArrowRight") {
                                  event.preventDefault();
                                  movePropertyByVisibleOffset(property.id, 1);
                                }
                              }}
                            >
                              <IconGripVertical size={14} />
                            </AccessibleActionIcon>
                            <Text
                              className={classes.propertyName}
                              size="sm"
                              fw="bold"
                              title={property.name}
                            >
                              {property.name}
                            </Text>
                          </>
                        ) : (
                          <Text
                            className={classes.propertyName}
                            size="sm"
                            fw="bold"
                            title={property.name}
                          >
                            {property.name}
                          </Text>
                        )}
                        {isEditable && (
                          <DatabasePropertyMenu
                            property={property}
                            disabled={updatePropertyMutation.isPending}
                            onRename={(name) =>
                              savePropertyRename(property, name)
                            }
                          >
                            <Menu.Item
                              leftSection={<IconArrowLeft size={14} />}
                              disabled={
                                propertyIndex === 0 ||
                                updatePropertyMutation.isPending
                              }
                              onClick={() =>
                                movePropertyByVisibleOffset(property.id, -1)
                              }
                            >
                              {`${t("Move")} ←`}
                            </Menu.Item>
                            <Menu.Item
                              leftSection={<IconArrowRight size={14} />}
                              disabled={
                                propertyIndex ===
                                  displayedProperties.length - 1 ||
                                updatePropertyMutation.isPending
                              }
                              onClick={() =>
                                movePropertyByVisibleOffset(property.id, 1)
                              }
                            >
                              {`${t("Move")} →`}
                            </Menu.Item>
                            <Menu.Label>{t("dbBoard.columnWidth")}</Menu.Label>
                            <NumberInput
                              aria-label={t("dbBoard.columnWidth")}
                              min={80}
                              max={1200}
                              value={
                                viewState.columnWidths?.[property.id] ?? 220
                              }
                              onChange={(width) => {
                                if (
                                  typeof width === "number" &&
                                  width >= 80 &&
                                  width <= 1200
                                )
                                  setViewStateDraft((current) => ({
                                    ...current,
                                    version: 3,
                                    columnWidths: {
                                      ...current.columnWidths,
                                      [property.id]: width,
                                    },
                                  }));
                              }}
                            />
                            <Menu.Divider />
                            <Menu.Sub>
                              <Menu.Sub.Target>
                                <Menu.Sub.Item
                                  disabled={
                                    isDatabaseComputedProperty(property.type) ||
                                    property.type === "file"
                                  }
                                  leftSection={
                                    <IconSwitchHorizontal size={14} />
                                  }
                                >
                                  {t("Type")}
                                </Menu.Sub.Item>
                              </Menu.Sub.Target>
                              <Menu.Sub.Dropdown>
                                {DATABASE_PROPERTY_TYPES.filter(
                                  (type) =>
                                    !isDatabaseComputedProperty(type) &&
                                    type !== "file",
                                ).map((propertyType) => (
                                  <Menu.Item
                                    key={`${property.id}-${propertyType}`}
                                    leftSection={renderPropertyTypeIcon(
                                      propertyType,
                                      14,
                                    )}
                                    disabled={propertyType === property.type}
                                    onClick={() =>
                                      updatePropertyMutation.mutate(
                                        {
                                          propertyId: property.id,
                                          payload: { type: propertyType },
                                        },
                                        {
                                          onSuccess: () => {
                                            emitDatabaseInvalidation({
                                              invalidateProperties: true,
                                              invalidateRows: true,
                                              invalidateRowContext: true,
                                            });
                                            resetRowsPagination();
                                          },
                                        },
                                      )
                                    }
                                  >
                                    {propertyTypeLabels[propertyType]}
                                  </Menu.Item>
                                ))}
                              </Menu.Sub.Dropdown>
                            </Menu.Sub>
                            {property.type === "number" && (
                              <Menu.Item
                                onClick={() =>
                                  setNumberSettingsProperty(property)
                                }
                              >
                                {t("dbTable.numberFormat")}
                              </Menu.Item>
                            )}
                            {property.type === "formula" && (
                              <Menu.Item
                                onClick={() =>
                                  setFormulaSettingsProperty(property)
                                }
                              >
                                {t("dbTable.formula")}
                              </Menu.Item>
                            )}
                            {(property.type === "select" ||
                              property.type === "multi_select") && (
                              <Menu.Item
                                leftSection={<IconSettings size={14} />}
                                onClick={() => setSettingsProperty(property)}
                              >
                                {t("Select settings")}
                              </Menu.Item>
                            )}
                            <Menu.Item
                              color="red"
                              leftSection={<IconTrash size={14} />}
                              onClick={() => confirmDeleteProperty(property)}
                            >
                              {t("Delete property with name", {
                                name: property.name,
                              })}
                            </Menu.Item>
                          </DatabasePropertyMenu>
                        )}
                      </Group>
                    </Table.Th>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {grid.items.map(({ row, index: rowIndex, gap }) => {
                  const rowIsEditable = isEditable && row.canWrite !== false;
                  return (
                    <Fragment key={row.id}>
                      {gap > 0 && (
                        <Table.Tr aria-hidden>
                          <Table.Td
                            colSpan={
                              displayedProperties.length +
                              (showSelection ? 2 : 1)
                            }
                            p={0}
                            style={{ height: gap }}
                          />
                        </Table.Tr>
                      )}
                      <Table.Tr data-row-id={row.pageId}>
                        {showSelection && (
                          <Table.Td className={classes.selectColumn}>
                            <Checkbox
                              aria-label={t("Select row")}
                              disabled={!rowIsEditable}
                              checked={Boolean(selectedRowPageIds[row.pageId])}
                              onChange={(event) => {
                                const checked = event.currentTarget.checked;
                                setSelectedRowPageIds((previousSelection) => ({
                                  ...previousSelection,
                                  [row.pageId]: checked,
                                }));
                              }}
                            />
                          </Table.Td>
                        )}
                        <Table.Td
                          className={classes.titleColumn}
                          tabIndex={embedded ? -1 : undefined}
                          onClick={(event) => {
                            if (
                              renamingRowPageId !== row.pageId &&
                              event.currentTarget.contains(
                                event.target as Node,
                              ) &&
                              !(event.target as Element).closest(
                                "a, button, input",
                              )
                            ) {
                              event.currentTarget.querySelector("a")?.click();
                            }
                          }}
                          onKeyDown={(event) => {
                            if (
                              event.target === event.currentTarget &&
                              event.key === "Enter"
                            ) {
                              event.preventDefault();
                              openRecord(row.pageId);
                            }
                          }}
                        >
                          <Group
                            justify="space-between"
                            wrap="nowrap"
                            align="flex-start"
                          >
                            <div className={classes.titleContent}>
                              {renamingRowPageId === row.pageId ? (
                                <TextInput
                                  aria-label={t("Row title")}
                                  autoFocus
                                  value={renamingRowTitleDraft}
                                  onChange={(event) =>
                                    setRenamingRowTitleDraft(
                                      event.currentTarget.value,
                                    )
                                  }
                                  onBlur={() => void saveRowRename(row)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                      event.preventDefault();
                                      event.currentTarget.blur();
                                    }

                                    if (event.key === "Escape") {
                                      event.preventDefault();
                                      cancelRowRename();
                                    }
                                  }}
                                />
                              ) : (
                                <Text
                                  component={Link}
                                  className={classes.rowTitle}
                                  title={getRowTitle(row, t("untitled"))}
                                  to={`/s/${spaceSlug}/p/${row.page?.slugId ?? row.pageId}`}
                                  onClick={(event) => {
                                    if (
                                      !event.ctrlKey &&
                                      !event.metaKey &&
                                      !event.shiftKey &&
                                      !event.altKey &&
                                      event.button === 0
                                    ) {
                                      event.preventDefault();
                                      openRecord(row.pageId);
                                    }
                                  }}
                                >
                                  {getRowTitle(row, t("untitled"))}
                                </Text>
                              )}
                            </div>

                            <Menu
                              position="bottom-end"
                              shadow="md"
                              withinPortal
                              returnFocus={false}
                            >
                              <Menu.Target>
                                <AccessibleActionIcon
                                  size={isMobileViewport ? 44 : 32}
                                  variant="subtle"
                                  label={t("Row actions")}
                                  tooltip={false}
                                >
                                  <IconDotsVertical size={14} />
                                </AccessibleActionIcon>
                              </Menu.Target>

                              <Menu.Dropdown>
                                {rowIsEditable && !selectionMode && (
                                  <Menu.Item
                                    leftSection={<IconCheckbox size={16} />}
                                    onClick={() => enterSelection(row.pageId)}
                                  >
                                    {t("Select row")}
                                  </Menu.Item>
                                )}
                                {rowIsEditable && (
                                  <Menu.Item
                                    leftSection={<IconPencil size={14} />}
                                    onClick={() => openRowRenameFromMenu(row)}
                                  >
                                    {t("Rename row")}
                                  </Menu.Item>
                                )}

                                {rowIsEditable && (
                                  <PageOperationMenuItems
                                    onDuplicate={() =>
                                      void handleDuplicateRow(row)
                                    }
                                    onMove={() => setMovingRow(row)}
                                    onCopyToSpace={() => setCopyingRow(row)}
                                  />
                                )}

                                <Menu.Item
                                  leftSection={<IconMessageCircle size={14} />}
                                  onClick={() =>
                                    navigate(
                                      `/s/${spaceSlug}/p/${row.page?.slugId ?? row.pageId}`,
                                      {
                                        state: { openCommentsAside: true },
                                      },
                                    )
                                  }
                                >
                                  {t("Row comments")}
                                </Menu.Item>

                                {rowIsEditable && (
                                  <Menu.Item
                                    color="red"
                                    leftSection={<IconTrash size={14} />}
                                    onClick={() =>
                                      confirmDeleteRows([row.pageId])
                                    }
                                  >
                                    {t("Delete row")}
                                  </Menu.Item>
                                )}
                              </Menu.Dropdown>
                            </Menu>
                          </Group>
                        </Table.Td>

                        {displayedProperties.map((property, propertyIndex) => {
                          const key = `${row.pageId}:${property.id}`;
                          const isEditing = editingCellKey === key;

                          return (
                            <Table.Td
                              key={property.id}
                              miw={columnWidth(property.id)}
                              w={columnWidth(property.id)}
                              data-database-cell-key={key}
                              aria-describedby={
                                cellConflicts[key]
                                  ? `database-cell-conflict-${key}`
                                  : undefined
                              }
                              tabIndex={0}
                              aria-label={`${property.name}: ${getRowTitle(row, t("untitled"))}`}
                              className={classes.editableCell}
                              onClick={(event) => {
                                if (
                                  !isMobileViewport ||
                                  !rowIsEditable ||
                                  isEditing ||
                                  event.target !== event.currentTarget
                                )
                                  return;
                                event.currentTarget
                                  .querySelector<HTMLElement>(
                                    "[data-database-value]",
                                  )
                                  ?.click();
                              }}
                              onKeyDown={(event) => {
                                if (!isEditing) {
                                  if (
                                    event.target === event.currentTarget &&
                                    (event.key === "Enter" ||
                                      event.key === "F2")
                                  ) {
                                    event.preventDefault();
                                    startEditing(row, property);
                                  }
                                  return;
                                }

                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  setEditingCellKey(null);
                                  setEditingValue("");
                                  return;
                                }

                                const canHandleEnter =
                                  event.key === "Enter" &&
                                  !(event.target as HTMLElement).closest(
                                    '[aria-expanded="true"]',
                                  ) &&
                                  property.type !== "multiline_text" &&
                                  property.type !== "code";
                                const canHandleTab = event.key === "Tab";
                                if (!canHandleEnter && !canHandleTab) {
                                  return;
                                }

                                event.preventDefault();
                                const navigationCell = event.currentTarget;
                                const navigationSession =
                                  editingSession.current;
                                void (async () => {
                                  if (
                                    (await saveEditing(row, property)) === false
                                  )
                                    return;
                                  if (
                                    editingSession.current !== navigationSession
                                  )
                                    return;
                                  const focusedCell =
                                    document.activeElement?.closest(
                                      "[data-database-cell-key]",
                                    );
                                  if (
                                    focusedCell &&
                                    focusedCell !== navigationCell
                                  )
                                    return;
                                  const nextCell = navigateEditingCell(
                                    rowIndex,
                                    propertyIndex,
                                    canHandleTab
                                      ? event.shiftKey
                                        ? "prev"
                                        : "next"
                                      : "down",
                                  );
                                  if (!nextCell) {
                                    return;
                                  }

                                  const nextRow =
                                    preparedRows[nextCell.rowIndex];
                                  const nextProperty =
                                    displayedProperties[nextCell.propertyIndex];
                                  if (!nextRow || !nextProperty) {
                                    return;
                                  }

                                  startEditing(nextRow, nextProperty);
                                })();
                              }}
                              onPaste={(event) => {
                                if (!isEditable) {
                                  return;
                                }

                                const pastedText =
                                  event.clipboardData.getData("text");
                                if (
                                  !shouldHandleDatabaseMatrixPaste(
                                    pastedText,
                                    isEditing,
                                    property.type,
                                  )
                                ) {
                                  return;
                                }

                                event.preventDefault();
                                const matrix = parseTsvMatrix(pastedText);
                                void applyPastedMatrix(
                                  rowIndex,
                                  propertyIndex,
                                  matrix,
                                ).catch(() =>
                                  notifications.show({
                                    color: "red",
                                    message: t("dbTable.invalidValue"),
                                  }),
                                );
                              }}
                            >
                              <DatabaseCellRenderer
                                property={property}
                                value={getRawCellValue(row, property.id)}
                                isEditable={rowIsEditable}
                                isEditing={isEditing}
                                autoFocus={false}
                                editingValue={editingValue}
                                spaceId={spaceId}
                                pageId={row.pageId}
                                dictionaryTerms={activeDictionaryTerms}
                                dictionaryMatcherIndex={dictionaryMatcherIndex}
                                dictionaryEnabled={dictionaryEnabled}
                                canManageDictionary={canManageDictionary}
                                pageOptions={pageReferenceOptions}
                                pageReferenceUrlById={pageReferenceUrlById}
                                isPageOptionsLoading={allPagesQuery.isLoading}
                                cellLabel={`${property.name}: ${getRowTitle(row, t("untitled"))}`}
                                mobile={isMobileViewport}
                                onCancel={() => {
                                  setEditingCellKey(null);
                                  setEditingValue("");
                                }}
                                onStartEdit={() => startEditing(row, property)}
                                onChange={setEditingValue}
                                onSave={(nextValue) =>
                                  saveEditing(row, property, nextValue)
                                }
                              />
                            </Table.Td>
                          );
                        })}
                      </Table.Tr>
                    </Fragment>
                  );
                })}
                {grid.bottom > 0 && (
                  <Table.Tr aria-hidden>
                    <Table.Td
                      colSpan={
                        displayedProperties.length + (showSelection ? 2 : 1)
                      }
                      p={0}
                      style={{ height: grid.bottom }}
                    />
                  </Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </div>
        </DictionaryHighlightLayer>
      )}
      {summaryQuery.data && Object.keys(viewState.calculations).length > 0 && (
        <Group mt="sm" role="status">
          {Object.entries(
            (activeGroupKey
              ? summaryQuery.data.groups.find(
                  (group) => group.key === activeGroupKey,
                )?.values
              : summaryQuery.data.values) ?? {},
          ).map(([id, value]) => (
            <Text key={id} size="sm">
              {properties.find((property) => property.id === id)?.name}:{" "}
              {formatDatabaseAggregate(
                properties.find((property) => property.id === id),
                viewState.calculations[id],
                value,
                i18n.resolvedLanguage ?? i18n.language,
              ) || t("Empty value")}
              {((activeGroupKey
                ? summaryQuery.data.groups.find(
                    (group) => group.key === activeGroupKey,
                  )?.errors
                : summaryQuery.data.errors)?.[id] ?? 0) > 0 && (
                <Text span c="orange">
                  {" "}
                  {t("dbTable.calculationErrors", {
                    count: (activeGroupKey
                      ? summaryQuery.data.groups.find(
                          (group) => group.key === activeGroupKey,
                        )?.errors
                      : summaryQuery.data.errors)?.[id],
                  })}
                </Text>
              )}
            </Text>
          ))}
        </Group>
      )}
      {summaryQuery.data && isMobileViewport && (
        <Text c="dimmed" size="xs" ta="center" mt="xs">
          {t("Rows")}: {summaryQuery.data.count}
        </Text>
      )}
      {!viewState.kanban && (moreRows || expanded > 0) && (
        <Group ref={loadMarker} justify="center" mt="xs" gap="xs">
          {moreRows && (
            <Button
              variant="subtle"
              onClick={() =>
                pageSize
                  ? setExpanded((value) => value + pageSize)
                  : loadMoreRows()
              }
              disabled={isRowsFetching || isFetchNextPageError}
            >
              {isRowsFetching
                ? t("Loading...")
                : pageSize && remaining
                  ? t("dbTable.showMoreRows", {
                      count: Math.min(pageSize, remaining),
                    })
                  : t("Load more")}
            </Button>
          )}
          {expanded > 0 && (
            <Button
              variant="subtle"
              onClick={() => {
                setExpanded(0);
                setSelectedRowPageIds({});
                tableViewportRef.current?.scrollIntoView({ block: "start" });
              }}
            >
              {t("Collapse")}
            </Button>
          )}
        </Group>
      )}
      <NumberPropertySettingsModal
        property={numberSettingsProperty}
        onClose={() => setNumberSettingsProperty(null)}
        onSave={async (settings) => {
          if (numberSettingsProperty)
            await updatePropertyMutation.mutateAsync({
              propertyId: numberSettingsProperty.id,
              payload: { settings },
            });
        }}
      />
      <FormulaPropertySettingsModal
        opened={Boolean(formulaSettingsProperty || formulaDraftName)}
        title={
          formulaSettingsProperty?.name ??
          formulaDraftName ??
          t("dbTable.formula")
        }
        propertyId={formulaSettingsProperty?.id}
        initialSettings={
          formulaSettingsProperty?.settings as
            | DatabaseFormulaSettings
            | undefined
        }
        properties={properties}
        onClose={() => {
          setFormulaSettingsProperty(null);
          setFormulaDraftName(null);
        }}
        onSave={async (settings) => {
          if (formulaSettingsProperty)
            await updatePropertyMutation.mutateAsync({
              propertyId: formulaSettingsProperty.id,
              payload: { settings },
            });
          else if (formulaDraftName)
            await createPropertyMutation.mutateAsync({
              name: formulaDraftName,
              type: "formula",
              settings,
            });
          emitDatabaseInvalidation({
            invalidateProperties: true,
            invalidateRows: true,
            invalidateRowContext: true,
          });
          resetRowsPagination();
          setNewPropertyName("");
          setNewPropertyType("multiline_text");
        }}
      />
      <SelectPropertySettingsModal
        opened={Boolean(settingsProperty || selectPropertyDraft)}
        propertyName={settingsProperty?.name || selectPropertyDraft?.name || ""}
        initialSettings={
          settingsProperty
            ? getDatabaseSelectSettings(settingsProperty)
            : selectPropertyDraft?.initialSettings || { options: [] }
        }
        onClose={() => {
          setSettingsProperty(null);
          setSelectPropertyDraft(null);
        }}
        onSave={async (settings) => {
          if (settingsProperty) {
            await updatePropertyMutation.mutateAsync({
              propertyId: settingsProperty.id,
              payload: { settings },
            });
            emitDatabaseInvalidation({
              invalidateProperties: true,
              invalidateRows: true,
              invalidateRowContext: true,
            });
            resetRowsPagination();
            return;
          }

          if (!selectPropertyDraft) {
            return;
          }

          await createPropertyMutation.mutateAsync({
            name: selectPropertyDraft.name,
            type: selectPropertyDraft.type,
            settings: {
              options: settings.options,
            },
          });
          emitDatabaseInvalidation({
            invalidateProperties: true,
            invalidateRows: true,
            invalidateRowContext: true,
          });
          resetRowsPagination();
          setNewPropertyName("");
          setNewPropertyType("multiline_text");
        }}
      />
      {movingRow && (
        <MovePageModal
          pageId={movingRow.pageId}
          slugId={movingRow.page?.slugId ?? movingRow.pageId}
          currentSpaceSlug={spaceSlug}
          nodeType="databaseRow"
          title={getRowTitle(movingRow, t("untitled"))}
          open
          onClose={() => {
            setMovingRow(null);
            emitDatabaseInvalidation({
              invalidateRows: true,
              invalidateRowContext: true,
            });
            resetRowsPagination();
          }}
        />
      )}
      {copyingRow && (
        <CopyPageModal
          pageId={copyingRow.pageId}
          currentSpaceSlug={spaceSlug}
          nodeType="databaseRow"
          open
          onClose={() => setCopyingRow(null)}
        />
      )}
    </Paper>
  );
}
