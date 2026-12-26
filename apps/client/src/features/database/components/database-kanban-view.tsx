import { useEffect, useId, useRef, useState } from "react";
import { useMediaQuery } from "@mantine/hooks";
import {
  Badge,
  Button,
  Checkbox,
  Group,
  Menu,
  MultiSelect,
  Paper,
  Portal,
  Tabs,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconDotsVertical,
  IconLayoutKanban,
  IconMaximize,
  IconMinimize,
  IconAdjustments,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DatabaseSummary, DatabaseViewState } from "@docmost/api-contract";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon";
import { EmptyState } from "@/components/ui/empty-state";
import {
  useDatabaseRowsQuery,
  useBatchUpdateDatabaseCellsMutation,
} from "../queries/database-table-query";
import type { IDatabaseProperty, IDatabaseView } from "../types/database.types";
import type { IDatabaseRowWithCells } from "../types/database-table.types";
import {
  getDatabaseSelectSettings,
  extractCurrentDatabaseCellValue,
} from "../utils/database-cell-value";
import { getRowTitle } from "../utils/database-markdown";
import { DatabaseCellRenderer } from "./database-cell-renderer";
import api from "@/lib/api-client";
import classes from "./database-kanban-view.module.css";

type Props = {
  databaseId: string;
  spaceId: string;
  isEditable: boolean;
  view?: IDatabaseView;
  state: DatabaseViewState;
  properties: IDatabaseProperty[];
  summary?: DatabaseSummary;
  onChange: (state: DatabaseViewState) => void;
  onOpen: (row: IDatabaseRowWithCells, groupKey: string, index: number) => void;
  selection: Record<string, boolean>;
  onSelect: (pageId: string, selected: boolean) => void;
};

export function DatabaseKanbanView(props: Props) {
  const { t } = useTranslation();
  const [dragged, setDragged] = useState<IDatabaseRowWithCells | null>(null);
  const property = props.properties.find(
    (p) => p.id === props.state.groupBy && p.type === "select",
  );
  const layout = props.state.kanban ?? {
    columnOrder: [],
    hiddenColumns: [],
    cardProperties: [],
  };
  const options = property ? getDatabaseSelectSettings(property).options : [];
  const columns = [
    { key: "null", value: null, label: t("dbBoard.emptyColumn") },
    ...options.map((o) => ({
      key: JSON.stringify(o.value),
      value: o.value,
      label: o.label,
    })),
  ];
  for (const group of props.summary?.groups ?? [])
    if (!columns.some((c) => c.key === group.key)) {
      try {
        columns.push({
          key: group.key,
          value: JSON.parse(group.key),
          label: group.label,
        });
      } catch {
        /* Invalid legacy keys are not rendered. */
      }
    }
  const initialOrder = columns.map((c) => c.key);
  columns.sort((a, b) => {
    const rank = (key: string) =>
      layout.columnOrder.includes(key)
        ? layout.columnOrder.indexOf(key)
        : layout.columnOrder.length + initialOrder.indexOf(key);
    return rank(a.key) - rank(b.key);
  });
  const updateLayout = (next: Partial<typeof layout>) =>
    props.onChange({
      ...props.state,
      version: 3,
      kanban: { ...layout, ...next },
    });
  const mobile = useMediaQuery("(max-width: 767px)");
  const [expanded, setExpanded] = useState(false);
  const [settings, setSettings] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const suppress = useRef(0);
  const region = useRef<HTMLDivElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const boardId = useId();
  const visible = columns.filter(
    (column) => !layout.hiddenColumns.includes(column.key),
  );
  const count = (key: string) =>
    props.summary?.groups.find((g) => g.key === key)?.count ?? 0;
  const selected =
    visible.find((column) => column.key === chosen) ??
    visible.find((column) => count(column.key) > 0) ??
    visible[0];
  const active = selected?.key;
  const index = visible.findIndex((column) => column.key === active);
  const full = expanded && !mobile;
  useEffect(() => {
    if (mobile) setExpanded(false);
  }, [mobile]);
  useEffect(() => {
    if (mobile && props.summary && active) setChosen(active);
    const list = tabList.current;
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (tab && list)
      list.scrollLeft +=
        tab.getBoundingClientRect().left -
        list.getBoundingClientRect().left -
        (list.clientWidth - tab.offsetWidth) / 2;
  }, [mobile, active, props.summary]);
  const changeColumn = (key: string | null) => {
    if (!key) return;
    setChosen(key);
    setMoved(null);
    if ((region.current?.getBoundingClientRect().top ?? 0) < 0) {
      tabList.current?.scrollIntoView({ block: "start" });
    }
  };
  const board = (
    <Stack
      className={classes.board}
      data-expanded={full}
      data-mobile={!!mobile}
      data-settings={settings}
      gap="xs"
      id={boardId}
    >
      <Group gap="xs" justify="space-between" wrap="nowrap">
        <Button
          size="compact-sm"
          variant="subtle"
          color="gray"
          leftSection={<IconAdjustments size={16} />}
          aria-expanded={settings}
          onClick={() => setSettings((value) => !value)}
        >
          {t("dbBoard.boardSettings")}
        </Button>
        {!mobile && (
          <Button
            ref={expandButton}
            variant="default"
            size="xs"
            leftSection={
              full ? <IconMinimize size={16} /> : <IconMaximize size={16} />
            }
            onClick={() => {
              setExpanded(!full);
              requestAnimationFrame(() =>
                expandButton.current?.focus({ preventScroll: true }),
              );
            }}
          >
            {t(full ? "dbBoard.collapseBoard" : "dbBoard.expandBoard")}
          </Button>
        )}
      </Group>
      {(settings || !property) && (
        <Group align="flex-start" className={classes.controls}>
          <Select
            w={220}
            label={t("dbTable.groupBy")}
            value={property?.id ?? null}
            data={props.properties
              .filter((p) => p.type === "select")
              .map((p) => ({ value: p.id, label: p.name }))}
            onChange={(id) =>
              props.onChange({
                ...props.state,
                version: 3,
                groupBy: id,
                kanban: { ...layout, columnOrder: [], hiddenColumns: [] },
              })
            }
          />
          <MultiSelect
            w={240}
            label={t("dbBoard.cardFields")}
            value={layout.cardProperties}
            data={props.properties
              .filter((p) => p.id !== property?.id)
              .map((p) => ({ value: p.id, label: p.name }))}
            onChange={(cardProperties) => updateLayout({ cardProperties })}
          />
          <MultiSelect
            label={t("dbBoard.hiddenColumns")}
            value={layout.hiddenColumns}
            data={columns.map((c) => ({ value: c.key, label: c.label }))}
            onChange={(hiddenColumns) => updateLayout({ hiddenColumns })}
          />
          {props.state.sorts.length > 0 && (
            <Text size="sm" c="dimmed">
              {t("dbBoard.sorted")}
            </Text>
          )}
        </Group>
      )}
      {mobile && property && active && (
        <Tabs
          className={classes.statusTabs}
          value={active}
          onChange={changeColumn}
          allowTabDeactivation={false}
        >
          <Tabs.List ref={tabList} className={classes.tabs}>
            {visible.map((column) => (
              <Tabs.Tab
                key={column.key}
                value={column.key}
                rightSection={
                  <Badge variant="light" size="sm">
                    {props.summary ? count(column.key) : "…"}
                  </Badge>
                }
              >
                {column.label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
      )}
      {moved && visible.some((c) => c.key === moved) && (
        <Group gap="xs" role="status">
          <Text size="sm">
            {t("dbBoard.movedTo", {
              column: visible.find((c) => c.key === moved)?.label,
            })}
          </Text>
          <Button
            variant="subtle"
            size="compact-sm"
            onClick={() => changeColumn(moved)}
          >
            {t("dbBoard.goToColumn")}
          </Button>
        </Group>
      )}
      {!property ? (
        <EmptyState
          icon={IconLayoutKanban}
          title={t("dbBoard.selectRequired")}
        />
      ) : !visible.length ? (
        <EmptyState
          icon={IconLayoutKanban}
          title={t("dbBoard.hiddenColumns")}
        />
      ) : mobile && !props.summary ? (
        <Text role="status">{t("Loading...")}</Text>
      ) : (
        <div className={classes.canvas}>
          <Group
            ref={region}
            align={full ? "stretch" : "flex-start"}
            className={classes.columns}
            onTouchStart={(event) => {
              const point = event.touches[0];
              touch.current =
                mobile &&
                event.touches.length === 1 &&
                point.clientX > 18 &&
                point.clientX < innerWidth - 18
                  ? { x: point.clientX, y: point.clientY }
                  : null;
            }}
            onTouchCancel={() => {
              touch.current = null;
            }}
            onTouchEnd={(event) => {
              const start = touch.current;
              touch.current = null;
              if (!start || !mobile || !event.changedTouches.length) return;
              const dx = event.changedTouches[0].clientX - start.x;
              const dy = event.changedTouches[0].clientY - start.y;
              if (Math.abs(dx) < 48 || Math.abs(dx) < 1.5 * Math.abs(dy))
                return;
              suppress.current = Date.now() + 350;
              const next = visible[index + (dx < 0 ? 1 : -1)];
              if (next) changeColumn(next.key);
            }}
            onClickCapture={(event) => {
              if (Date.now() < suppress.current && event.detail > 0) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            wrap="nowrap"
            gap="md"
            pb="md"
            role="region"
            aria-label={t("dbBoard.board")}
          >
            {visible
              .filter((c) => !mobile || c.key === active)
              .map((column) => (
                <Stack
                  key={column.key}
                  role="group"
                  aria-label={column.label}
                  gap="sm"
                  className={classes.column}
                >
                  <Group
                    justify="space-between"
                    className={classes.columnTitle}
                  >
                    <Group gap="xs">
                      <Text fw={600}>{column.label}</Text>
                      <Badge variant="light">
                        {props.summary?.groups.find((g) => g.key === column.key)
                          ?.count ?? 0}
                      </Badge>
                    </Group>
                    <Menu>
                      <Menu.Target>
                        <AccessibleActionIcon
                          label={t("dbBoard.columnActions")}
                          variant="subtle"
                        >
                          <IconDotsVertical size={16} />
                        </AccessibleActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        {[-1, 1].map((delta) => (
                          <Menu.Item
                            key={delta}
                            leftSection={
                              delta < 0 ? (
                                <IconArrowUp size={14} />
                              ) : (
                                <IconArrowDown size={14} />
                              )
                            }
                            disabled={
                              columns.indexOf(column) + delta < 0 ||
                              columns.indexOf(column) + delta >= columns.length
                            }
                            onClick={() => {
                              const keys = columns.map((c) => c.key),
                                current = keys.indexOf(column.key),
                                target = current + delta;
                              if (target >= 0 && target < keys.length) {
                                [keys[current], keys[target]] = [
                                  keys[target],
                                  keys[current],
                                ];
                                updateLayout({ columnOrder: keys });
                              }
                            }}
                          >
                            {t(delta < 0 ? "Move left" : "Move right")}
                          </Menu.Item>
                        ))}
                        <Menu.Item
                          onClick={() =>
                            updateLayout({
                              hiddenColumns: [
                                ...layout.hiddenColumns,
                                column.key,
                              ],
                            })
                          }
                        >
                          {t("Hide")}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                  <KanbanColumn
                    {...props}
                    column={column}
                    mobile={!!mobile}
                    onMoved={setMoved}
                    groupProperty={property}
                    cardProperties={layout.cardProperties}
                    columns={columns}
                    dragged={dragged}
                    onDrag={setDragged}
                  />
                </Stack>
              ))}
          </Group>
        </div>
      )}
    </Stack>
  );
  return full ? <Portal>{board}</Portal> : board;
}

function KanbanColumn(
  props: Props & {
    mobile: boolean;
    onMoved: (key: string) => void;
    column: { key: string; label: string; value: string | null };
    columns: Array<{ key: string; label: string; value: string | null }>;
    groupProperty: IDatabaseProperty;
    cardProperties: string[];
    dragged: IDatabaseRowWithCells | null;
    onDrag: (row: IDatabaseRowWithCells | null) => void;
  },
) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const rows = useDatabaseRowsQuery(props.databaseId, {
    viewState: JSON.stringify(props.state),
    viewId: props.view?.id,
    groupKey: props.column.key,
    limit: 30,
  });
  const update = useBatchUpdateDatabaseCellsMutation(props.databaseId);
  const move = useMutation({
    mutationFn: async ({
      row,
      value,
      before,
    }: {
      row: IDatabaseRowWithCells;
      value: string | null;
      before?: string;
    }) => {
      const cell = row.cells?.find(
        (c) => c.propertyId === props.groupProperty.id,
      );
      const current = extractCurrentDatabaseCellValue(cell?.value);
      if (JSON.stringify(current ?? null) !== JSON.stringify(value)) {
        await update.mutateAsync({
          pageId: row.pageId,
          payload: {
            cells: [
              {
                propertyId: props.groupProperty.id,
                value,
                expectedRevision: cell?.revision ?? 0,
              },
            ],
          },
        });
      } else if (props.view && !props.state.sorts.length) {
        await api.post(
          `/databases/${props.databaseId}/views/${props.view.id}/rows/actions/move`,
          {
            pageId: row.pageId,
            beforePageId: before,
            expectedPosition:
              row.viewPosition ?? row.pagePosition ?? row.page?.position ?? "",
            expectedViewRevision: props.view.revision ?? 1,
          },
        );
      }
    },
    onSuccess: (_, args) => {
      if (props.mobile && JSON.stringify(args.value) !== props.column.key)
        props.onMoved(JSON.stringify(args.value));
    },
    onSettled: () => {
      props.onDrag(null);
      void client.invalidateQueries({
        queryKey: ["database", props.databaseId],
      });
    },
  });
  const items = rows.data?.items ?? [];
  const drop = (before?: string) => {
    if (
      props.dragged &&
      props.isEditable &&
      props.dragged.canWrite !== false &&
      props.dragged.pageId !== before
    )
      move.mutate({ row: props.dragged, value: props.column.value, before });
  };
  return (
    <div className={classes.lane} data-column-key={props.column.key}>
      <Stack
        gap="xs"
        p={props.mobile ? 0 : "xs"}
        style={{
          minHeight: 80,
          border: props.mobile
            ? undefined
            : "1px dashed var(--mantine-color-default-border)",
          borderRadius: 8,
        }}
        onDragOver={(event) => {
          if (props.dragged && props.isEditable) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          drop();
        }}
      >
        {items.map((row, index) => (
          <Paper
            key={row.pageId}
            className={classes.card}
            data-card-id={row.pageId}
            withBorder
            p="sm"
            radius="md"
            draggable={
              !props.mobile &&
              props.isEditable &&
              row.canWrite !== false &&
              !move.isPending
            }
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", row.pageId);
              props.onDrag(row);
            }}
            onDragEnd={() => props.onDrag(null)}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              drop(row.pageId);
            }}
          >
            <Group wrap="nowrap" align="center" gap="sm">
              {props.isEditable && row.canWrite !== false && (
                <Checkbox
                  aria-label={t("Select row")}
                  checked={Boolean(props.selection[row.pageId])}
                  onChange={(event) =>
                    props.onSelect(row.pageId, event.currentTarget.checked)
                  }
                />
              )}
              <Button
                variant="subtle"
                color="gray"
                styles={{
                  label: {
                    whiteSpace: "normal",
                    textAlign: "start",
                    color: "var(--mantine-color-text)",
                  },
                  root: {
                    height: "auto",
                    minHeight: 36,
                    flex: 1,
                    minWidth: 0,
                    paddingInline: 0,
                    justifyContent: "flex-start",
                  },
                  inner: { justifyContent: "flex-start" },
                }}
                onClick={() => props.onOpen(row, props.column.key, index)}
              >
                {getRowTitle(row, t("untitled"))}
              </Button>
            </Group>
            {props.properties
              .filter((p) => props.cardProperties.includes(p.id))
              .map((property) => (
                <Stack key={property.id} gap={2} mt="xs">
                  <Text size="xs" c="dimmed">
                    {property.name}
                  </Text>
                  <DatabaseCellRenderer
                    property={property}
                    value={extractCurrentDatabaseCellValue(
                      row.cells?.find((c) => c.propertyId === property.id)
                        ?.value,
                    )}
                    spaceId={props.spaceId}
                    isEditable={false}
                    isEditing={false}
                    editingValue={null}
                    onStartEdit={() => {}}
                    onChange={() => {}}
                    onSave={() => {}}
                  />
                </Stack>
              ))}
            {props.isEditable &&
              row.canWrite !== false &&
              (props.mobile ? (
                <Menu position="bottom-end">
                  <Menu.Target>
                    <AccessibleActionIcon
                      label={t("dbBoard.moveTo")}
                      className={classes.move}
                      variant="subtle"
                      color="gray"
                      disabled={move.isPending}
                    >
                      <IconDotsVertical size={18} />
                    </AccessibleActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Label>{t("dbBoard.moveTo")}</Menu.Label>
                    {props.columns
                      .filter((c) => c.key !== props.column.key)
                      .map((column) => (
                        <Menu.Item
                          key={column.key}
                          onClick={() =>
                            move.mutate({ row, value: column.value })
                          }
                        >
                          {column.label}
                        </Menu.Item>
                      ))}
                    {props.view && !props.state.sorts.length && index > 0 && (
                      <Menu.Item
                        onClick={() =>
                          move.mutate({
                            row,
                            value: props.column.value,
                            before: items[index - 1].pageId,
                          })
                        }
                      >
                        {t("Move up")}
                      </Menu.Item>
                    )}
                    {props.view &&
                      !props.state.sorts.length &&
                      index + 1 < items.length &&
                      (items[index + 2] || !rows.hasNextPage) && (
                        <Menu.Item
                          onClick={() =>
                            move.mutate({
                              row,
                              value: props.column.value,
                              before: items[index + 2]?.pageId,
                            })
                          }
                        >
                          {t("Move down")}
                        </Menu.Item>
                      )}
                  </Menu.Dropdown>
                </Menu>
              ) : (
                <Group mt="sm" gap="xs">
                  <Select
                    size="xs"
                    aria-label={t("dbBoard.moveTo")}
                    data={props.columns.map((c) => ({
                      value: c.key,
                      label: c.label,
                    }))}
                    value={props.column.key}
                    disabled={move.isPending}
                    onChange={(key) => {
                      const target = props.columns.find((c) => c.key === key);
                      if (target) move.mutate({ row, value: target.value });
                    }}
                  />
                  {props.view && !props.state.sorts.length && index > 0 && (
                    <AccessibleActionIcon
                      label={t("Move up")}
                      disabled={move.isPending}
                      onClick={() =>
                        move.mutate({
                          row,
                          value: props.column.value,
                          before: items[index - 1].pageId,
                        })
                      }
                    >
                      <IconArrowUp size={16} />
                    </AccessibleActionIcon>
                  )}
                  {props.view &&
                    !props.state.sorts.length &&
                    index + 1 < items.length &&
                    (items[index + 2] || !rows.hasNextPage) && (
                      <AccessibleActionIcon
                        label={t("Move down")}
                        disabled={move.isPending}
                        onClick={() =>
                          move.mutate({
                            row,
                            value: props.column.value,
                            before: items[index + 2]?.pageId,
                          })
                        }
                      >
                        <IconArrowDown size={16} />
                      </AccessibleActionIcon>
                    )}
                </Group>
              ))}
          </Paper>
        ))}
        {rows.isPending && <Text role="status">{t("Loading...")}</Text>}
        {!rows.isPending && !rows.isError && !items.length && (
          <Text size="sm" c="dimmed">
            {t("No results")}
          </Text>
        )}
        {rows.isError && (
          <Text role="alert" size="sm" c="red">
            {t("database.editor.rowsFailed")}
          </Text>
        )}
        {(rows.isError || rows.data?.hasMore) && (
          <Button
            variant="default"
            aria-disabled={rows.isFetching}
            aria-busy={rows.isFetching}
            onClick={() => {
              if (rows.isFetching) return;
              if (rows.isError && !rows.isFetchNextPageError)
                void rows.refetch();
              else void rows.fetchNextPage({ cancelRefetch: false });
            }}
          >
            {rows.isFetching
              ? t("Loading...")
              : rows.isError
                ? t("Retry")
                : t("Load more")}
          </Button>
        )}
        {move.isError && (
          <Text c="red" role="alert">
            {t("dbBoard.moveFailed")}
          </Text>
        )}
      </Stack>
    </div>
  );
}
