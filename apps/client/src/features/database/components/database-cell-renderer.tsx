import { DatabaseValueEditor } from "./database-value-editor";
import { DatabaseFileCell } from "./database-file-cell";
import { getDatabaseCellDisplayValue } from "../utils/database-cell-value";
import {
  alpha,
  Button,
  Drawer,
  Stack,
  Badge,
  Checkbox,
  Group,
  Select,
  MultiSelect,
  Text,
  TextInput,
  useMantineTheme,
} from "@mantine/core";
import {
  DatabasePropertyType,
  databaseUserIds,
  isDatabaseComputedProperty,
} from "@docmost/api-contract";
import { useTranslation } from "react-i18next";
import { useMemo, useState, useRef, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  getSpaceMemberSearchProps,
  renderSpaceMemberOption,
  renderSpaceMemberValue,
  useSpaceMemberSelectOptions,
} from "@/features/page/components/document-fields/space-member-select-utils.tsx";
import { IDatabaseProperty } from "@/features/database/types/database.types.ts";
import { CustomAvatar } from "@/components/ui/custom-avatar.tsx";
import {
  getDatabaseSelectOption,
  normalizeDatabaseCheckboxValue,
  normalizeDatabasePageReferenceValue,
  normalizeDatabaseSelectValue,
  normalizeDatabaseStringValue,
  normalizeDatabaseUserId,
} from "@/features/database/utils/database-cell-value.ts";
import type { SpaceMemberSelectOption } from "@/features/page/components/document-fields/space-member-select-utils.tsx";
import { DictionaryTextHighlighter } from "@/features/dictionary/components/dictionary-text-highlighter";
import { DictionaryTextarea } from "@/features/dictionary/components/dictionary-textarea";
import { IDictionaryTerm } from "@/features/dictionary/types/dictionary.types";
import { DictionaryMatcherIndex } from "@/features/dictionary/utils/dictionary-matcher";

interface DatabasePageReferenceOption {
  value: string;
  label: string;
}

interface DatabaseCellRendererProps {
  property: IDatabaseProperty;
  value: unknown;
  isEditable: boolean;
  isEditing: boolean;
  autoFocus?: boolean;
  editingValue: unknown;
  spaceId: string;
  pageId?: string;
  dictionaryTerms?: IDictionaryTerm[];
  dictionaryMatcherIndex?: DictionaryMatcherIndex;
  dictionaryEnabled?: boolean;
  canManageDictionary?: boolean;
  pageOptions?: DatabasePageReferenceOption[];
  pageReferenceUrlById?: Map<string, string | null>;
  isPageOptionsLoading?: boolean;
  cellLabel?: string;
  mobile?: boolean;
  onCancel?: () => void;
  onStartEdit: () => void;
  onChange: (value: unknown) => void;
  onSave: (value?: unknown) => void;
}

function getSelectedUserIdentity(
  value: unknown,
  userId: string | null,
): SpaceMemberSelectOption[] {
  if (!userId || !value || typeof value !== "object") return [];
  const candidate = value as { name?: unknown; avatarUrl?: unknown };
  if (
    typeof candidate.name !== "string" ||
    !candidate.name ||
    candidate.name === userId
  ) {
    return [];
  }
  return [
    {
      value: userId,
      label: candidate.name,
      avatarUrl:
        typeof candidate.avatarUrl === "string"
          ? candidate.avatarUrl
          : undefined,
    },
  ];
}

function DatabaseUserViewValue({
  value,
  spaceId,
  pageId,
}: {
  value: unknown;
  spaceId: string;
  pageId?: string;
}) {
  const { t, i18n } = useTranslation();
  const selectedUserIds = useMemo(() => databaseUserIds(value), [value]);

  if (!selectedUserIds.length) {
    return <Text c="dimmed">{t("Empty value")}</Text>;
  }

  return (
    <ResolvedDatabaseUserViewValue
      selectedUserIds={selectedUserIds}
      value={value}
      spaceId={spaceId}
      pageId={pageId}
    />
  );
}

function ResolvedDatabaseUserViewValue({
  selectedUserIds,
  value,
  spaceId,
  pageId,
}: {
  selectedUserIds: string[];
  value: unknown;
  spaceId: string;
  pageId?: string;
}) {
  const { t, i18n } = useTranslation();
  const selectedUsers = useMemo(
    () =>
      pageId
        ? []
        : (Array.isArray(value) ? value : [value]).flatMap((user) =>
            getSelectedUserIdentity(user, databaseUserIds(user)[0]),
          ),
    [pageId, value],
  );
  const { options: memberOptions, knownUsersById } =
    useSpaceMemberSelectOptions(spaceId, selectedUserIds, {
      pageId,
      selectedUsers,
    });
  return (
    <Group gap="xs">
      {selectedUserIds.map((id) => {
        const member =
          knownUsersById[id] ??
          memberOptions.find((option) => option.value === id);
        return (
          <Group gap={4} wrap="nowrap" key={id}>
            {member ? (
              renderSpaceMemberValue(member)
            ) : (
              <CustomAvatar avatarUrl="" size={18} name={t("Unknown")} />
            )}
            <Text lineClamp={1} c={member ? undefined : "dimmed"}>
              {member?.label ?? t("Unknown")}
            </Text>
          </Group>
        );
      })}
    </Group>
  );
}

function DatabaseUserEditor({
  value,
  spaceId,
  pageId,
  ariaLabel,
  autoFocus,
  onChange,
  onSave,
  onBlur,
}: {
  value: unknown;
  spaceId: string;
  pageId?: string;
  ariaLabel: string;
  autoFocus: boolean;
  onChange: (value: unknown) => void;
  onSave: (value?: unknown) => void;
  onBlur: () => void;
}) {
  const { t, i18n } = useTranslation();
  const selectedUserIds = useMemo(() => databaseUserIds(value), [value]);
  const selectedUsers = useMemo(
    () =>
      pageId
        ? []
        : (Array.isArray(value) ? value : [value]).flatMap((user) =>
            getSelectedUserIdentity(user, databaseUserIds(user)[0]),
          ),
    [pageId, value],
  );
  const {
    options: memberOptions,
    searchValue,
    setSearchValue,
    isLoading: isMembersLoading,
    knownUsersById,
  } = useSpaceMemberSelectOptions(spaceId, selectedUserIds, {
    pageId,
    selectedUsers,
  });
  return (
    <MultiSelect
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      data={memberOptions}
      value={selectedUserIds}
      maxValues={20}
      onChange={(nextValue) => {
        const normalizedValue = nextValue.map((id) => ({ id }));
        onChange(normalizedValue);
        onSave(normalizedValue);
      }}
      {...getSpaceMemberSearchProps(
        {
          placeholder: t("Select member"),
          loadingMessage: t("Loading..."),
          nothingFoundMessage: t("No members found"),
        },
        searchValue,
        setSearchValue,
        isMembersLoading,
      )}
      renderOption={renderSpaceMemberOption}
      onBlur={onBlur}
    />
  );
}

/**
 * Unified database cell renderer.
 *
 * Encapsulates both view and edit modes for all supported
 * property types so value rendering and editing behavior stay
 * centralized and predictable.
 */
export function DatabaseCellRenderer({
  property,
  value,
  isEditable: canEdit,
  isEditing,
  autoFocus = isEditing,
  editingValue,
  spaceId,
  pageId,
  dictionaryTerms = [],
  dictionaryMatcherIndex,
  dictionaryEnabled = false,
  canManageDictionary = false,
  pageOptions = [],
  pageReferenceUrlById,
  isPageOptionsLoading = false,
  cellLabel,
  mobile = false,
  onStartEdit: begin,
  onCancel,
  onChange,
  onSave: commit,
}: DatabaseCellRendererProps) {
  const { t, i18n } = useTranslation();
  const theme = useMantineTheme();
  const isEditable = canEdit && !isDatabaseComputedProperty(property.type);
  const editorValue = isEditing ? editingValue : value;
  const activeDictionaryTerms = dictionaryEnabled ? dictionaryTerms : [];
  const activeDictionaryMatcherIndex = dictionaryEnabled
    ? dictionaryMatcherIndex
    : undefined;

  const isDropdownPropertyType = (type: DatabasePropertyType) => {
    return (
      type === "select" ||
      type === "multi_select" ||
      type === "user" ||
      type === "page_reference"
    );
  };

  const host = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState(false);
  const [pending, setPending] = useState(false);
  const sheet = panel && isEditing && isEditable;
  const onStartEdit = () => {
    const cell = host.current;
    const rect = cell?.getBoundingClientRect();
    const grid = cell?.closest("[data-database-grid]");
    const bounds = grid?.getBoundingClientRect();
    const title = cell?.closest("tr")?.querySelector("a")?.closest("td");
    const left =
      title && getComputedStyle(title).position === "sticky"
        ? title.getBoundingClientRect().right
        : (bounds?.left ?? 0);
    const availableWidth =
      Math.min(innerWidth, bounds?.right ?? innerWidth) - left;
    const clipped = rect && (rect.width > availableWidth || rect.width < 110);
    const simple = [
      "text",
      "multiline_text",
      "number",
      "phone",
      "email",
      "url",
    ].includes(property.type);
    if (
      mobile &&
      grid &&
      simple &&
      !clipped &&
      rect &&
      bounds &&
      (rect.left < left || rect.right > bounds.right)
    ) {
      cell?.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
    setPanel(
      !!mobile &&
        (!simple ||
          !!clipped ||
          (typeof value === "string" &&
            (value.length > 48 || value.includes("\n")))) &&
        property.type !== "file",
    );
    begin();
  };
  const onSave = sheet ? () => {} : commit;
  const shouldRenderDropdownEditor =
    isEditable && !mobile && isDropdownPropertyType(property.type);
  const shouldRenderEditor =
    isEditable && (isEditing || shouldRenderDropdownEditor);

  const handleBlurSave = () => {
    if (isEditing) {
      onSave();
    }
  };

  const renderViewValue = () => {
    if (property.type === "file")
      return (
        <DatabaseFileCell
          value={value}
          pageId={pageId}
          editing={false}
          label={cellLabel ?? property.name}
          onChange={onChange}
          onSave={onSave}
          onEdit={isEditable ? onStartEdit : undefined}
        />
      );
    if (isDatabaseComputedProperty(property.type)) {
      if (value && typeof value === "object" && "error" in value)
        return (
          <Text c="red" role="status">
            {t(`dbTable.formulaErrors.${String(value.error)}`, {
              defaultValue: t("dbTable.error"),
            })}
          </Text>
        );
      if (property.type === "updated_by")
        return (
          <DatabaseUserViewValue
            value={value}
            spaceId={spaceId}
            pageId={pageId}
          />
        );
      if (
        property.type === "formula" &&
        property.settings &&
        "resultType" in property.settings &&
        property.settings.resultType === "checkbox" &&
        typeof value === "boolean"
      )
        return (
          <Checkbox
            aria-label={cellLabel ?? property.name}
            checked={value}
            disabled
            readOnly
          />
        );
      return (
        <Text style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {getDatabaseCellDisplayValue({
            property,
            value,
            locale: i18n.language,
          }) || t("Empty value")}
        </Text>
      );
    }
    if (property.type === "checkbox") {
      const checked = normalizeDatabaseCheckboxValue(value);
      const checkboxLabel = cellLabel
        ? `${cellLabel}: ${checked ? t("Checked") : t("Unchecked")}`
        : undefined;

      if (!isEditable) {
        return (
          <Checkbox
            aria-label={checkboxLabel}
            checked={checked}
            disabled
            readOnly
          />
        );
      }

      return (
        <div
          onClick={(event) => {
            event.stopPropagation();
            if (mobile && !(event.target as Element).closest("input, label")) {
              event.currentTarget.querySelector("input")?.click();
            }
          }}
          style={
            mobile
              ? { display: "flex", alignItems: "center", minHeight: 44 }
              : undefined
          }
          onMouseDown={(event) => event.stopPropagation()}
        >
          {/*
            In view mode for editable tables, the checkbox persists the value immediately,
            without switching to a separate edit state.
          */}
          <Checkbox
            aria-label={checkboxLabel}
            checked={checked}
            size={mobile ? "md" : "sm"}
            onChange={(event) => {
              const nextChecked = event.currentTarget.checked;
              onChange(nextChecked);
              onSave(nextChecked);
            }}
            my="8"
          />
        </div>
      );
    }

    if (property.type === "code") {
      const codeValue = normalizeDatabaseStringValue(value);

      return codeValue ? (
        <Text component="div" ff="monospace" style={{ whiteSpace: "pre-wrap" }}>
          {codeValue}
        </Text>
      ) : (
        <Text c="dimmed">{t("Empty value")}</Text>
      );
    }

    if (property.type === "select") {
      const selectValue = normalizeDatabaseSelectValue(value);
      if (!selectValue) {
        return <Text c="dimmed">{t("Empty value")}</Text>;
      }

      const selectedOption = getDatabaseSelectOption(property, selectValue);
      const label = selectedOption?.label || selectValue;

      return (
        <Badge color={selectedOption?.color || "gray"} variant="light">
          {label}
        </Badge>
      );
    }

    if (property.type === "user") {
      return (
        <DatabaseUserViewValue
          value={value}
          spaceId={spaceId}
          pageId={pageId}
        />
      );
    }

    if (property.type === "page_reference") {
      const refId = normalizeDatabasePageReferenceValue(value);
      if (!refId) {
        return <Text c="dimmed">{t("Empty value")}</Text>;
      }

      const targetPage = pageOptions.find((option) => option.value === refId);
      const targetPageUrl = pageReferenceUrlById?.get(refId);

      if (targetPageUrl && !isEditable) {
        return (
          <Text component={Link} to={targetPageUrl}>
            {targetPage?.label || refId}
          </Text>
        );
      }

      return <Text>{targetPage?.label || refId}</Text>;
    }

    if (property.type === "multi_select")
      return (
        <Group gap="xs">
          {(Array.isArray(value) ? value : []).map((id) => {
            const option = (property.settings as any)?.options?.find(
              (option) => option.value === id,
            );
            return (
              <Badge key={id} color={option?.color ?? "gray"}>
                {option?.label ?? id}
              </Badge>
            );
          })}
        </Group>
      );
    if (["number", "date", "url", "email", "phone"].includes(property.type)) {
      const display = getDatabaseCellDisplayValue({
        property,
        value,
        locale: i18n.language,
      });
      if (display && ["url", "email", "phone"].includes(property.type)) {
        const href =
          property.type === "email"
            ? `mailto:${display}`
            : property.type === "phone"
              ? `tel:${display.replace(/[^+\d]/g, "")}`
              : /^https?:\/\//i.test(display)
                ? display
                : undefined;
        return (
          <Text
            component="a"
            href={href}
            target={property.type === "url" ? "_blank" : undefined}
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
          >
            {display}
          </Text>
        );
      }
      return (
        <Text
          style={{
            textAlign: property.type === "number" ? "right" : undefined,
          }}
        >
          {display || t("Empty value")}
        </Text>
      );
    }
    const textValue = normalizeDatabaseStringValue(value);

    return textValue ? (
      <Text component="div" style={{ whiteSpace: "pre-wrap" }}>
        <DictionaryTextHighlighter
          text={textValue}
          terms={activeDictionaryTerms}
          matcherIndex={activeDictionaryMatcherIndex}
          withLayer={false}
        />
      </Text>
    ) : (
      <Text c="dimmed">{t("Empty value")}</Text>
    );
  };

  const renderEditorByType = (type: DatabasePropertyType) => {
    if (type === "file")
      return (
        <DatabaseFileCell
          value={editorValue}
          pageId={pageId}
          editing
          label={cellLabel ?? property.name}
          onChange={onChange}
          onSave={onSave}
        />
      );
    if (
      ["number", "date", "multi_select", "url", "email", "phone"].includes(type)
    )
      return (
        <DatabaseValueEditor
          property={property}
          value={editorValue}
          onChange={onChange}
          onSave={sheet ? undefined : onSave}
          onBlur={handleBlurSave}
          label={cellLabel}
          autoFocus={autoFocus}
        />
      );
    if (type === "checkbox") {
      const checked = normalizeDatabaseCheckboxValue(editorValue);
      const checkboxLabel = cellLabel
        ? `${cellLabel}: ${checked ? t("Checked") : t("Unchecked")}`
        : undefined;

      return (
        <div
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <Checkbox
            aria-label={checkboxLabel}
            autoFocus={autoFocus}
            checked={checked}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              onChange(checked);
              onSave(checked);
            }}
          />
        </div>
      );
    }

    if (type === "multiline_text") {
      return (
        <DictionaryTextarea
          autoFocus={autoFocus}
          aria-label={cellLabel ?? property.name}
          autosize
          minRows={2}
          spaceId={spaceId}
          canCreate={dictionaryEnabled && canManageDictionary}
          value={normalizeDatabaseStringValue(editorValue)}
          onChange={(event) => onChange(event.currentTarget.value)}
          onBlur={handleBlurSave}
        />
      );
    }

    if (type === "code") {
      return (
        <DictionaryTextarea
          autoFocus={autoFocus}
          aria-label={cellLabel ?? property.name}
          autosize
          minRows={3}
          ff="monospace"
          spaceId={spaceId}
          canCreate={dictionaryEnabled && canManageDictionary}
          value={normalizeDatabaseStringValue(editorValue)}
          onChange={(event) => onChange(event.currentTarget.value)}
          onBlur={handleBlurSave}
        />
      );
    }

    if (type === "select") {
      const settings =
        property.settings && "options" in property.settings
          ? property.settings.options
          : [];
      const selectValue = normalizeDatabaseSelectValue(editorValue);
      const selectOptionByValue = new Map(
        settings.map((option) => [option.value, option]),
      );
      const selectedOption = selectOptionByValue.get(selectValue);
      const selectedColorScale = selectedOption?.color
        ? (theme.colors[selectedOption.color] ?? theme.colors.gray)
        : null;
      const selectInputStyles = selectedColorScale
        ? {
            input: {
              backgroundColor: alpha(selectedColorScale[1], 0.35),
              borderColor: selectedColorScale[4],
            },
          }
        : undefined;

      return (
        <Select
          autoFocus={autoFocus}
          aria-label={cellLabel ?? property.name}
          data={settings.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          value={selectValue || null}
          onChange={(nextValue) => {
            const normalizedValue = nextValue || "";
            onChange(normalizedValue);
            onSave(normalizedValue);
          }}
          onBlur={handleBlurSave}
          clearable
          styles={selectInputStyles}
          renderOption={({ option }) => {
            const selectOption = selectOptionByValue.get(option.value);

            return (
              <Badge color={selectOption?.color || "gray"} variant="light">
                {option.label}
              </Badge>
            );
          }}
        />
      );
    }

    if (type === "user") {
      return (
        <DatabaseUserEditor
          value={editorValue}
          spaceId={spaceId}
          pageId={pageId}
          ariaLabel={cellLabel ?? property.name}
          autoFocus={autoFocus}
          onChange={onChange}
          onSave={onSave}
          onBlur={handleBlurSave}
        />
      );
    }

    if (type === "page_reference") {
      const pageReferenceValue =
        normalizeDatabasePageReferenceValue(editorValue);

      return (
        <Select
          autoFocus={autoFocus}
          aria-label={cellLabel ?? property.name}
          searchable
          clearable
          data={pageOptions}
          value={pageReferenceValue || null}
          onChange={(nextValue) => {
            const normalizedValue = nextValue || "";
            onChange(normalizedValue);
            onSave(normalizedValue);
          }}
          nothingFoundMessage={
            isPageOptionsLoading ? t("Loading...") : t("No pages found")
          }
          onBlur={handleBlurSave}
        />
      );
    }

    return (
      <TextInput
        autoFocus={autoFocus}
        aria-label={cellLabel ?? property.name}
        value={normalizeDatabaseStringValue(editorValue)}
        onChange={(event) => onChange(event.currentTarget.value)}
        onBlur={handleBlurSave}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            onSave();
          }
        }}
      />
    );
  };

  return (
    <div
      ref={host}
      data-database-value=""
      onClick={() => {
        if (
          !isEditing &&
          isEditable &&
          property.type !== "checkbox" &&
          (mobile || !isDropdownPropertyType(property.type)) &&
          property.type !== "file"
        ) {
          onStartEdit();
        }
      }}
      style={{
        ...(mobile &&
          !isEditing && {
            minHeight: 44,
            display: "grid",
            gridTemplateColumns: "minmax(0,1fr)",
            alignItems: "center",
          }),
        cursor: isEditable
          ? property.type === "checkbox"
            ? "pointer"
            : shouldRenderDropdownEditor
              ? "default"
              : "text"
          : "default",
      }}
    >
      {sheet ? (
        <>
          {renderViewValue()}
          <CellSheet
            title={cellLabel ?? property.name}
            pending={pending}
            onClose={() => {
              if (!pending) onCancel?.();
            }}
            onClear={() => onChange(null)}
            onConfirm={async () => {
              if (pending) return;
              setPending(true);
              try {
                await commit(editorValue);
              } finally {
                setPending(false);
              }
            }}
          >
            {renderEditorByType(property.type)}
          </CellSheet>
        </>
      ) : shouldRenderEditor ? (
        <>
          {mobile && cellLabel && property.type !== "checkbox" && (
            <Text size="xs" c="dimmed" lineClamp={2} mb={4} title={cellLabel}>
              {cellLabel}
            </Text>
          )}
          {renderEditorByType(property.type)}
        </>
      ) : (
        renderViewValue()
      )}
    </div>
  );
}

function CellSheet({
  title,
  pending,
  onClose,
  onConfirm,
  onClear,
  children,
}: {
  title: string;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
  onClear: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [viewport, setViewport] = useState({
    height: window.innerHeight,
    bottom: 0,
  });
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const size = () =>
      setViewport({
        height: view.height,
        bottom: Math.max(0, innerHeight - view.height - view.offsetTop),
      });
    size();
    view.addEventListener("resize", size);
    view.addEventListener("scroll", size);
    return () => {
      view.removeEventListener("resize", size);
      view.removeEventListener("scroll", size);
    };
  }, []);
  return (
    <Drawer
      opened
      position="bottom"
      size="auto"
      closeOnClickOutside={false}
      onClose={onClose}
      withCloseButton={false}
      title={
        <Text fw={600} lineClamp={2} style={{ overflowWrap: "anywhere" }}>
          {title}
        </Text>
      }
      styles={{
        inner: {
          bottom: viewport.bottom,
          top: "auto",
          height: viewport.height,
        },
        content: {
          height: "fit-content",
          alignSelf: "flex-end",
          maxHeight: viewport.height * 0.94,
          borderRadius: "16px 16px 0 0",
        },
        body: { paddingBottom: "max(16px, env(safe-area-inset-bottom))" },
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Stack gap="sm" data-cell-sheet="">
        <fieldset
          disabled={pending}
          style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
        >
          {children}
        </fieldset>
        <Group
          gap={4}
          wrap="nowrap"
          justify="space-between"
          bg="var(--mantine-color-body)"
          pos="sticky"
          bottom={0}
          py="xs"
        >
          <Button
            px={6}
            h={44}
            variant="subtle"
            color="gray"
            disabled={pending}
            onClick={onClear}
          >
            {t("Clear")}
          </Button>
          <Group gap={4} wrap="nowrap">
            <Button
              h={44}
              px={6}
              variant="default"
              disabled={pending}
              onClick={onClose}
            >
              {t("Cancel")}
            </Button>
            <Button px={8} h={44} loading={pending} onClick={onConfirm}>
              {t("Done")}
            </Button>
          </Group>
        </Group>
      </Stack>
    </Drawer>
  );
}
