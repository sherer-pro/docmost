import { posToDOMRect, findParentNode, useEditorState } from "@tiptap/react";
import { Node as PMNode } from "@tiptap/pm/model";
import React, { useCallback, useRef } from "react";
import {
  EditorMenuProps,
  ShouldShowProps,
} from "@/features/editor/components/table/types/types.ts";
import { ActionIcon, Tooltip } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconColumnInsertLeft,
  IconColumnInsertRight,
  IconColumnRemove,
  IconArrowLeft,
  IconArrowRight,
  IconRowInsertBottom,
  IconRowInsertTop,
  IconRowRemove,
  IconTableColumn,
  IconTableRow,
  IconTrashX,
} from "@tabler/icons-react";
import { BubbleMenu } from "@tiptap/react/menus";
import { isCellSelection } from "@docmost/editor-ext";
import { useTranslation } from "react-i18next";
import { TableWidthModeSelector } from "./table-width-mode";
import classes from "./table-menu.module.css";

export const TableMenu = React.memo(
  ({ editor }: EditorMenuProps): JSX.Element => {
    const { t } = useTranslation();
    const compact = useMediaQuery("(max-width: 30em)");
    const activeTable = useRef<HTMLElement | null>(null);
    const releaseSpace = useCallback(() => {
      activeTable.current?.classList.remove(classes.withToolbar);
      activeTable.current = null;
    }, []);
    const columnMoveState = useEditorState({
      editor,
      selector: ({ editor: currentEditor }) => ({
        canMoveLeft: currentEditor?.can().moveColumnLeft() ?? false,
        canMoveRight: currentEditor?.can().moveColumnRight() ?? false,
      }),
    });
    const shouldShow = useCallback(
      ({ state }: ShouldShowProps) => {
        if (!state) {
          return false;
        }

        return editor.isActive("table") && !isCellSelection(state.selection);
      },
      [editor],
    );

    const getReferencedVirtualElement = useCallback(() => {
      const { selection } = editor.state;
      const predicate = (node: PMNode) => node.type.name === "table";
      const parent = findParentNode(predicate)(selection);

      if (parent) {
        const dom = editor.view.nodeDOM(parent?.pos) as HTMLElement;
        if (compact && activeTable.current !== dom) {
          releaseSpace();
          dom.classList.add(classes.withToolbar);
          activeTable.current = dom;
        }
        const rect = dom.getBoundingClientRect();
        return {
          getBoundingClientRect: () => rect,
          getClientRects: () => [rect],
        };
      }

      const rect = posToDOMRect(editor.view, selection.from, selection.to);
      return {
        getBoundingClientRect: () => rect,
        getClientRects: () => [rect],
      };
    }, [editor, compact, releaseSpace]);

    const toggleHeaderColumn = useCallback(() => {
      editor.chain().focus().toggleHeaderColumn().run();
    }, [editor]);

    const toggleHeaderRow = useCallback(() => {
      editor.chain().focus().toggleHeaderRow().run();
    }, [editor]);

    const addColumnLeft = useCallback(() => {
      editor.chain().focus().addColumnBefore().run();
    }, [editor]);

    const addColumnRight = useCallback(() => {
      editor.chain().focus().addColumnAfter().run();
    }, [editor]);

    const deleteColumn = useCallback(() => {
      editor.chain().focus().deleteColumn().run();
    }, [editor]);

    const moveColumnLeft = useCallback(() => {
      editor.chain().focus().moveColumnLeft().run();
    }, [editor]);

    const moveColumnRight = useCallback(() => {
      editor.chain().focus().moveColumnRight().run();
    }, [editor]);

    const addRowAbove = useCallback(() => {
      editor.chain().focus().addRowBefore().run();
    }, [editor]);

    const addRowBelow = useCallback(() => {
      editor.chain().focus().addRowAfter().run();
    }, [editor]);

    const deleteRow = useCallback(() => {
      editor.chain().focus().deleteRow().run();
    }, [editor]);

    const deleteTable = useCallback(() => {
      editor.chain().focus().deleteTable().run();
    }, [editor]);

    const Actions = compact ? "div" : ActionIcon.Group;
    const headerColumn = (
      <Tooltip position="top" label={t("Toggle header column")}>
        <ActionIcon
          onClick={toggleHeaderColumn}
          variant="default"
          size="lg"
          aria-label={t("Toggle header column")}
        >
          <IconTableColumn size={18} />
        </ActionIcon>
      </Tooltip>
    );

    return (
      <BubbleMenu
        key={compact ? "compact" : "desktop"}
        editor={editor}
        pluginKey="table-menu"
        resizeDelay={0}
        getReferencedVirtualElement={getReferencedVirtualElement}
        ref={(element) => {
          element.style.zIndex = "99";
        }}
        options={{
          placement: compact ? "bottom" : "top",
          offset: {
            mainAxis: compact ? 8 : 15,
          },
          flip: !compact && {
            fallbackPlacements: ["top", "bottom"],
            padding: { top: 35 + 15, left: 8, right: 8, bottom: -Infinity },
            boundary: editor.options.element as HTMLElement,
          },
          shift: {
            padding: compact ? 8 : 8 + 15,
            crossAxis: !compact,
          },
          onHide: releaseSpace,
        }}
        shouldShow={shouldShow}
      >
        <Actions
          role="group"
          aria-label={t("Table")}
          className={compact ? classes.touchActions : undefined}
        >
          <Tooltip position="top" label={t("Add left column")}>
            <ActionIcon
              onClick={addColumnLeft}
              variant="default"
              size="lg"
              aria-label={t("Add left column")}
            >
              <IconColumnInsertLeft size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Add right column")}>
            <ActionIcon
              onClick={addColumnRight}
              variant="default"
              size="lg"
              aria-label={t("Add right column")}
            >
              <IconColumnInsertRight size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Delete column")}>
            <ActionIcon
              onClick={deleteColumn}
              variant="default"
              size="lg"
              aria-label={t("Delete column")}
            >
              <IconColumnRemove size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Move column left")}>
            <ActionIcon
              onClick={moveColumnLeft}
              variant="default"
              size="lg"
              disabled={!columnMoveState.canMoveLeft}
              aria-label={t("Move column left")}
            >
              <IconArrowLeft size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Move column right")}>
            <ActionIcon
              onClick={moveColumnRight}
              variant="default"
              size="lg"
              disabled={!columnMoveState.canMoveRight}
              aria-label={t("Move column right")}
            >
              <IconArrowRight size={18} />
            </ActionIcon>
          </Tooltip>

          {compact && headerColumn}

          <Tooltip position="top" label={t("Add row above")}>
            <ActionIcon
              onClick={addRowAbove}
              variant="default"
              size="lg"
              aria-label={t("Add row above")}
            >
              <IconRowInsertTop size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Add row below")}>
            <ActionIcon
              onClick={addRowBelow}
              variant="default"
              size="lg"
              aria-label={t("Add row below")}
            >
              <IconRowInsertBottom size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Delete row")}>
            <ActionIcon
              onClick={deleteRow}
              variant="default"
              size="lg"
              aria-label={t("Delete row")}
            >
              <IconRowRemove size={18} />
            </ActionIcon>
          </Tooltip>

          <Tooltip position="top" label={t("Toggle header row")}>
            <ActionIcon
              onClick={toggleHeaderRow}
              variant="default"
              size="lg"
              aria-label={t("Toggle header row")}
            >
              <IconTableRow size={18} />
            </ActionIcon>
          </Tooltip>

          {!compact && headerColumn}

          <TableWidthModeSelector editor={editor} />

          <Tooltip position="top" label={t("Delete table")}>
            <ActionIcon
              onClick={deleteTable}
              variant="default"
              size="lg"
              color="red"
              aria-label={t("Delete table")}
            >
              <IconTrashX size={18} />
            </ActionIcon>
          </Tooltip>
        </Actions>
      </BubbleMenu>
    );
  },
);

export default TableMenu;
