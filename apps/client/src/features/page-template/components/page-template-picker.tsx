import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Center,
  Group,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue, useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconAlertCircle,
  IconArrowLeft,
  IconFile,
  IconFolder,
  IconRefresh,
  IconSearch,
  IconTemplate,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { EmptyState } from "@/components/ui/empty-state";
import {
  createPageFromTemplate,
  discoverPageTemplates,
  getPageTemplateDestinations,
  getPageTemplatePreview,
  isCollaborationUnavailable,
  applyPageTemplate,
} from "../services/page-template-api";
import type {
  PageTemplateDestination,
  PageTemplateDiscoveryItem,
} from "../types/page-template.types";
import type { PageTemplatePreview } from "@docmost/api-contract";
import { TemplateRevisionPreview } from "@/features/page/components/template-revision-preview";
import classes from "./page-template-picker.module.css";
import { type Editor, useEditorState } from "@tiptap/react";
import { isEmptyTemplateTarget } from "@docmost/editor-ext";
import { usePageTemplateCapabilitiesQuery } from "../queries/page-template-query";
import { useEditorIsolation } from "@/features/editor/editor-isolation-context";
import { getPageBreadcrumbs } from "@/features/page/services/page-service";
import { queryClient } from "@/lib/query-client";
import { useCreatedPageEditMode } from "@/features/user/hooks/use-created-page-edit-mode";

type PickerRequest = {
  mode: "create" | "apply";
  pageId?: string;
};

export const PAGE_TEMPLATE_PICKER_EVENT = "docmost:page-template-picker";

function errorMessage(error: any, fallback: string): string {
  const message = error?.response?.data?.message;
  return typeof message === "string" ? message : fallback;
}

export function PageTemplatePicker({
  pageId,
  spaceId,
  editor,
  allowApply = false,
}: {
  pageId: string;
  spaceId: string;
  editor?: Editor | null;
  allowApply?: boolean;
}) {
  const { t } = useTranslation();
  const isolated = useEditorIsolation();
  const empty = useEditorState({
    editor: editor ?? null,
    selector: ({ editor }) =>
      Boolean(
        editor &&
          !editor.isDestroyed &&
          isEmptyTemplateTarget(editor.getJSON()),
      ),
  });
  const capabilities = usePageTemplateCapabilitiesQuery(
    allowApply && empty ? spaceId : undefined,
  ).data;
  const navigate = useNavigate();
  const [request, setRequest] = useState<PickerRequest | null>(null);

  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<PickerRequest>).detail;
      if (!detail || (detail.pageId ? detail.pageId !== pageId : isolated))
        return;
      setRequest(detail);
    };
    window.addEventListener(PAGE_TEMPLATE_PICKER_EVENT, listener);
    return () =>
      window.removeEventListener(PAGE_TEMPLATE_PICKER_EVENT, listener);
  }, [pageId, isolated]);

  return (
    <>
      {allowApply &&
        empty &&
        capabilities?.enabled &&
        (capabilities.useRegular || capabilities.useSynced) && (
          <Button
            variant="subtle"
            leftSection={<IconTemplate size={18} />}
            onClick={() => setRequest({ mode: "apply", pageId })}
          >
            {t("docBlocks.applyTemplate")}
          </Button>
        )}
      <TemplateUseModal
        opened={Boolean(request)}
        spaceId={spaceId}
        defaultParentPageId={pageId}
        targetPageId={request?.mode === "apply" ? pageId : undefined}
        onClose={() => setRequest(null)}
        onCreated={(page) => {
          if (request?.mode === "apply") {
            void queryClient.invalidateQueries({
              predicate: (query) => query.queryKey.includes(pageId),
            });
            setRequest(null);
            return;
          }
          setRequest(null);
          navigate(`/p/${page.slugId}`);
        }}
      />
    </>
  );
}

export function TemplateUseModal({
  opened,
  spaceId,
  defaultParentPageId,
  initialTemplate,
  targetPageId,
  onClose,
  onCreated,
}: {
  opened: boolean;
  spaceId: string;
  defaultParentPageId?: string;
  initialTemplate?: PageTemplateDiscoveryItem | null;
  targetPageId?: string;
  onClose: () => void;
  onCreated: (page: any) => void;
}) {
  const { t } = useTranslation();
  const isMobile = useMediaQuery("(max-width: 48em)");
  const markEditable = useCreatedPageEditMode();
  const [step, setStep] = useState<0 | 1>(initialTemplate ? 1 : 0);
  const [selectedTemplate, setSelectedTemplate] =
    useState<PageTemplateDiscoveryItem | null>(initialTemplate ?? null);
  const [query, setQuery] = useState("");
  const [debouncedQuery] = useDebouncedValue(query, 200);
  const [items, setItems] = useState<PageTemplateDiscoveryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const templateRequestRef = useRef(0);

  const [title, setTitle] = useState(initialTemplate?.title ?? "");
  const draftTitles = useRef(new Map<string, string>());
  const chosenParent = useRef<string | undefined>(undefined);
  const [destinationQuery, setDestinationQuery] = useState("");
  const [debouncedDestinationQuery] = useDebouncedValue(destinationQuery, 200);
  const [destinations, setDestinations] = useState<PageTemplateDestination[]>(
    [],
  );
  const [destinationNextCursor, setDestinationNextCursor] = useState<
    string | null
  >(null);
  const [rootAllowed, setRootAllowed] = useState(false);
  const [parent, setParent] = useState<"root" | PageTemplateDestination>();
  const selectedParent = parent === "root" ? parent : parent?.id;
  const [path, setPath] = useState<string[]>([]);
  const [changingDestination, setChangingDestination] = useState(false);
  const [preview, setPreview] = useState<PageTemplatePreview | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [changed, setChanged] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const previewId =
    opened && step === 1 && selectedTemplate?.actions.use
      ? selectedTemplate.id
      : undefined;
  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setPreviewError(false);
    if (!previewId) return;
    getPageTemplatePreview(previewId)
      .then((result) => {
        if (!cancelled) {
          if (result.templatePageId === previewId && result.version)
            setPreview(result);
          else setPreviewError(true);
        }
      })
      .catch(() => {
        if (!cancelled) setPreviewError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, refresh]);
  const sending = useRef(false);
  useEffect(() => {
    setPath((current) => (current.length ? [] : current));
    if (!parent || parent === "root" || !parent.parentPageId) return;
    let cancelled = false;
    getPageBreadcrumbs(parent.id)
      .then((items) => {
        if (!cancelled)
          setPath(
            items
              .filter((item) => item && item.id !== parent.id)
              .map((item) => item.title ?? ""),
          );
      })
      .catch(() => {
        // The selected page's title remains available without ancestors.
      });
    return () => {
      cancelled = true;
    };
  }, [parent]);
  const [destinationsLoading, setDestinationsLoading] = useState(false);
  const [destinationsLoadingMore, setDestinationsLoadingMore] = useState(false);
  const [destinationsError, setDestinationsError] = useState(false);
  const destinationRequestRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const [collaborationUnavailable, setCollaborationUnavailable] =
    useState(false);

  const loadTemplates = useCallback(
    async (cursor?: string) => {
      const requestId = ++templateRequestRef.current;
      const append = Boolean(cursor);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setLoadingMore(false);
      }
      if (!append) setLoadError(false);
      try {
        const result = await discoverPageTemplates({
          spaceId,
          query: debouncedQuery || undefined,
          cursor,
          limit: 20,
          archiveState: "active",
        });
        if (requestId !== templateRequestRef.current) return;
        setItems((current) => {
          if (!append) return result.items;
          const byId = new Map(current.map((item) => [item.id, item]));
          result.items.forEach((item) => byId.set(item.id, item));
          return [...byId.values()];
        });
        setNextCursor(result.nextCursor);
      } catch {
        if (requestId !== templateRequestRef.current) return;
        if (!append) {
          setItems([]);
          setNextCursor(null);
          setLoadError(true);
        } else {
          notifications.show({
            color: "red",
            message: t("Could not load more templates."),
          });
        }
      } finally {
        if (requestId === templateRequestRef.current) {
          append ? setLoadingMore(false) : setLoading(false);
        }
      }
    },
    [debouncedQuery, spaceId, t],
  );

  useEffect(() => {
    if (!opened || step !== 0) return;
    void loadTemplates();
    return () => {
      templateRequestRef.current += 1;
    };
  }, [loadTemplates, opened, step]);

  useEffect(() => {
    draftTitles.current.clear();
    chosenParent.current = undefined;
    if (!opened) return;
    setStep(initialTemplate ? 1 : 0);
    setSelectedTemplate(initialTemplate ?? null);
    setTitle(initialTemplate?.title ?? "");
    setQuery("");
    setDestinationQuery("");
    setParent(undefined);
    setChangingDestination(false);
    setChanged(false);
    setCollaborationUnavailable(false);
  }, [defaultParentPageId, initialTemplate, opened, spaceId, targetPageId]);

  const [parentError, setParentError] = useState(false);
  const [checkParent, setCheckParent] = useState(0);
  useEffect(() => {
    if (!opened || step !== 1 || targetPageId) return;
    let cancelled = false;
    setParent(undefined);
    setParentError(false);
    setChangingDestination(false);
    setDestinationQuery("");
    const requestedParent = chosenParent.current ?? defaultParentPageId;
    const pageId = requestedParent === "root" ? undefined : requestedParent;
    getPageTemplateDestinations({
      spaceId,
      purpose: "destination",
      pageId,
      limit: 1,
    })
      .then((result) => {
        if (cancelled) return;
        const initial = pageId
          ? result.items.find((item) => item.id === pageId)
          : result.rootAllowed
            ? "root"
            : undefined;
        setRootAllowed(result.rootAllowed);
        setParent(initial);
        setChangingDestination(!initial);
      })
      .catch(() => {
        if (!cancelled) setParentError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [opened, step, spaceId, defaultParentPageId, targetPageId, checkParent]);

  const loadDestinations = useCallback(
    async (cursor?: string) => {
      if (!selectedTemplate) return;
      const requestId = ++destinationRequestRef.current;
      const append = Boolean(cursor);
      if (append) {
        setDestinationsLoadingMore(true);
      } else {
        setDestinationsLoading(true);
        setDestinationsLoadingMore(false);
      }
      if (!append) setDestinationsError(false);
      try {
        const result = await getPageTemplateDestinations({
          spaceId,
          query: debouncedDestinationQuery || undefined,
          cursor,
          limit: 20,
        });
        if (requestId !== destinationRequestRef.current) return;
        const nextItems = result.items;
        setRootAllowed(result.rootAllowed);
        setDestinations((current) => {
          if (!append) return nextItems;
          const byId = new Map(current.map((item) => [item.id, item]));
          nextItems.forEach((item) => byId.set(item.id, item));
          return [...byId.values()];
        });
        setDestinationNextCursor(result.nextCursor);
        setParent((current) => {
          if (current === "root")
            return result.rootAllowed ? current : undefined;
          return nextItems.find((item) => item.id === current?.id) ?? current;
        });
      } catch {
        if (requestId !== destinationRequestRef.current) return;
        if (!append) {
          setDestinations([]);
          setDestinationNextCursor(null);
          setDestinationsError(true);
        } else {
          notifications.show({
            color: "red",
            message: t("Could not load destinations"),
          });
        }
      } finally {
        if (requestId === destinationRequestRef.current) {
          append
            ? setDestinationsLoadingMore(false)
            : setDestinationsLoading(false);
        }
      }
    },
    [debouncedDestinationQuery, selectedTemplate, spaceId, t],
  );

  useEffect(() => {
    if (
      !opened ||
      step !== 1 ||
      !selectedTemplate ||
      targetPageId ||
      !changingDestination
    )
      return;
    void loadDestinations();
    return () => {
      destinationRequestRef.current += 1;
    };
  }, [
    loadDestinations,
    opened,
    selectedTemplate,
    step,
    targetPageId,
    changingDestination,
  ]);

  const chooseTemplate = (template: PageTemplateDiscoveryItem) => {
    setSelectedTemplate(template);
    setTitle(draftTitles.current.get(template.id) ?? template.title ?? "");
    setStep(1);
  };

  const canSubmit = Boolean(
    selectedTemplate &&
      preview &&
      preview.templatePageId === previewId &&
      !submitting &&
      (targetPageId ||
        (title.trim() &&
          selectedParent &&
          (!changingDestination ||
            (!destinationsLoading && !destinationsError)) &&
          (selectedParent !== "root" || rootAllowed))),
  );

  const submit = async () => {
    if (!canSubmit || !selectedTemplate || !preview || sending.current) return;
    sending.current = true;
    setSubmitting(true);
    setCollaborationUnavailable(false);
    try {
      if (targetPageId) {
        await applyPageTemplate(
          targetPageId,
          selectedTemplate.id,
          preview.version,
        );
        onCreated({ id: targetPageId });
        return;
      }
      const destination = await getPageTemplateDestinations({
        spaceId,
        purpose: "destination",
        pageId: selectedParent === "root" ? undefined : selectedParent,
        limit: 1,
      });
      if (
        selectedParent === "root"
          ? !destination.rootAllowed
          : !destination.items.some((item) => item.id === selectedParent)
      ) {
        setParent(undefined);
        if (changingDestination) void loadDestinations();
        else setChangingDestination(true);
        notifications.show({
          color: "red",
          message: t("Action is not allowed"),
        });
        return;
      }
      const result = await createPageFromTemplate({
        templatePageId: selectedTemplate.id,
        expectedTemplateVersion: preview.version,
        spaceId,
        parentPageId: selectedParent === "root" ? undefined : selectedParent,
        title: title.trim(),
      });
      markEditable(result.page.id);
      onCreated(result.page);
    } catch (error) {
      if (error?.response?.data?.code === "page_template_source_changed") {
        setChanged(true);
        setPreview(null);
        setRefresh((current) => current + 1);
        return;
      }
      if (!targetPageId && [403, 404].includes(error?.response?.status)) {
        setParent(undefined);
        if (changingDestination) void loadDestinations();
        else setChangingDestination(true);
      }
      if (isCollaborationUnavailable(error)) {
        setCollaborationUnavailable(true);
      } else {
        notifications.show({
          color: "red",
          message:
            error?.response?.data?.code === "page_template_target_not_empty"
              ? t("docBlocks.templateTargetChanged")
              : errorMessage(error, t("Could not create page from template.")),
        });
      }
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={submitting ? () => undefined : onClose}
      title={t(
        targetPageId ? "docBlocks.applyTemplate" : "Create page from template",
      )}
      centered={step === 0}
      size={step === 1 ? "min(66rem, 95vw)" : "lg"}
      fullScreen={Boolean(isMobile)}
      closeOnClickOutside={!submitting}
      closeOnEscape={!submitting}
      closeButtonProps={{
        "aria-label": t("Close"),
        disabled: submitting,
      }}
    >
      {step === 0 ? (
        <Stack gap="md">
          <TextInput
            label={t("Search templates")}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={t("Search templates")}
            leftSection={<IconSearch size={16} />}
            autoFocus
          />
          {!debouncedQuery && (
            <Text size="sm" fw={600}>
              {t("Recently updated")}
            </Text>
          )}
          <ScrollArea
            h={isMobile ? "clamp(8rem, calc(100dvh - 190px), 32rem)" : 360}
          >
            {loading ? (
              <Center py="xl" role="status">
                <Loader size="sm" />
              </Center>
            ) : loadError ? (
              <EmptyState
                compact
                icon={IconAlertCircle}
                title={t("Could not load templates")}
                action={
                  <Button
                    variant="light"
                    leftSection={<IconRefresh size={16} />}
                    onClick={() => void loadTemplates()}
                  >
                    {t("Retry")}
                  </Button>
                }
              />
            ) : items.length === 0 ? (
              <EmptyState
                compact
                icon={IconTemplate}
                title={t("No matching templates")}
                description={t("Try a different search term.")}
                action={
                  nextCursor ? (
                    <Button
                      variant="light"
                      loading={loadingMore}
                      onClick={() => void loadTemplates(nextCursor)}
                    >
                      {t("Load more")}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <Stack gap={4}>
                {items.map((item) => (
                  <PickerOption
                    key={item.id}
                    selected={selectedTemplate?.id === item.id}
                    title={item.title || t("Untitled")}
                    description={
                      item.kind === "synced"
                        ? t(
                            "This page stays linked. Template blocks are read-only; fields are yours to fill.",
                          )
                        : t(
                            "This page is an independent copy and will not receive template updates.",
                          )
                    }
                    outcome={
                      item.kind === "synced"
                        ? t("Linked page")
                        : t("Independent copy")
                    }
                    status={
                      item.kind === "synced" && item.publishedRevision
                        ? t("Published v{{version}}", {
                            version: item.publishedRevision,
                          })
                        : undefined
                    }
                    disabled={!item.actions.use}
                    disabledReason={
                      item.archiveState === "archived"
                        ? t("Archived")
                        : item.kind === "synced" && !item.publishedRevision
                          ? t("Not published")
                          : !item.actions.use
                            ? t("Action is not allowed")
                            : undefined
                    }
                    icon={item.icon || <IconTemplate size={18} />}
                    onClick={() => chooseTemplate(item)}
                  />
                ))}
                {nextCursor && (
                  <Button
                    variant="subtle"
                    loading={loadingMore}
                    onClick={() => void loadTemplates(nextCursor)}
                  >
                    {t("Load more")}
                  </Button>
                )}
              </Stack>
            )}
          </ScrollArea>
        </Stack>
      ) : (
        <div className={classes.useLayout}>
          <Stack gap="sm" className={classes.useForm}>
            <Alert
              color={
                (preview?.kind ?? selectedTemplate?.kind) === "synced"
                  ? "teal"
                  : "blue"
              }
              icon={<IconTemplate size={18} />}
            >
              <Group gap="xs" wrap="wrap">
                <Text fw={600} lineClamp={2}>
                  {selectedTemplate?.title || t("Untitled")}
                </Text>
                <Badge size="xs" variant="light">
                  {(preview?.kind ?? selectedTemplate?.kind) === "synced"
                    ? t("Linked page")
                    : t("Independent copy")}
                </Badge>
              </Group>
              <Text size="sm" c="dimmed" mt={4}>
                {(preview?.kind ?? selectedTemplate?.kind) === "synced"
                  ? t(
                      "This page stays linked. Template blocks are read-only; fields are yours to fill.",
                    )
                  : t(
                      "This page is an independent copy and will not receive template updates.",
                    )}
              </Text>
            </Alert>

            {targetPageId ? (
              <Text size="sm">{t("docBlocks.templateApplyHint")}</Text>
            ) : (
              <>
                <TextInput
                  disabled={submitting}
                  label={t("Page title")}
                  value={title}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (selectedTemplate)
                      draftTitles.current.set(selectedTemplate.id, value);
                    setTitle(value);
                  }}
                  placeholder={selectedTemplate?.title || t("Untitled")}
                />

                <Group justify="space-between" gap="xs" wrap="nowrap">
                  <Text fw={500} size="sm">
                    {t("Choose page destination")}
                  </Text>
                  {parent && (
                    <Button
                      variant="subtle"
                      size="sm"
                      disabled={submitting}
                      aria-expanded={changingDestination}
                      onClick={() =>
                        setChangingDestination((current) => !current)
                      }
                    >
                      {changingDestination
                        ? t("Close")
                        : t("Change", { defaultValue: "Change" })}
                    </Button>
                  )}
                </Group>
                {parent && (
                  <Text
                    role="status"
                    size="sm"
                    fw={500}
                    style={{ overflowWrap: "anywhere" }}
                  >
                    {[
                      t("Space root"),
                      ...(parent === "root"
                        ? []
                        : [
                            ...path.map((name) => name || t("Untitled")),
                            parent.title || t("Untitled"),
                          ]),
                    ].join(" / ")}
                  </Text>
                )}

                {parentError ? (
                  <Alert role="alert" color="red">
                    {t("Could not load destinations")}
                    <Button
                      variant="subtle"
                      disabled={submitting}
                      onClick={() => setCheckParent((n) => n + 1)}
                    >
                      {t("Retry")}
                    </Button>
                  </Alert>
                ) : !parent && !changingDestination ? (
                  <Loader size="sm" />
                ) : null}
                {changingDestination && (
                  <>
                    <TextInput
                      disabled={submitting}
                      label={t("Search parent pages")}
                      value={destinationQuery}
                      onChange={(event) =>
                        setDestinationQuery(event.currentTarget.value)
                      }
                      placeholder={t("Search parent pages")}
                      leftSection={<IconSearch size={16} />}
                    />
                    <ScrollArea
                      h={
                        isMobile
                          ? "clamp(8rem, calc(100dvh - 430px), 16.25rem)"
                          : 260
                      }
                    >
                      {destinationsLoading ? (
                        <Center py="xl" role="status">
                          <Loader size="sm" />
                        </Center>
                      ) : destinationsError ? (
                        <EmptyState
                          compact
                          icon={IconAlertCircle}
                          title={t("Could not load destinations")}
                          action={
                            <Button
                              variant="light"
                              leftSection={<IconRefresh size={16} />}
                              onClick={() => void loadDestinations()}
                            >
                              {t("Retry")}
                            </Button>
                          }
                        />
                      ) : (
                        <Stack gap={4}>
                          {rootAllowed && (
                            <PickerOption
                              disabled={submitting}
                              selected={selectedParent === "root"}
                              title={t("Space root")}
                              description={t("Create a top-level page.")}
                              icon={<IconFolder size={18} />}
                              onClick={() => {
                                chosenParent.current = "root";
                                setParent("root");
                                setChangingDestination(false);
                              }}
                            />
                          )}
                          {destinations.map((item) => (
                            <PickerOption
                              key={item.id}
                              disabled={submitting}
                              selected={selectedParent === item.id}
                              title={item.title || t("Untitled")}
                              icon={item.icon || <IconFile size={18} />}
                              onClick={() => {
                                chosenParent.current = item.id;
                                setParent(item);
                                setChangingDestination(false);
                              }}
                            />
                          ))}
                          {!rootAllowed && destinations.length === 0 && (
                            <EmptyState
                              compact
                              icon={IconFolder}
                              title={t("No available destinations")}
                              description={t(
                                "You do not have permission to create a page in the available locations.",
                              )}
                            />
                          )}
                          {destinationNextCursor && (
                            <Button
                              variant="subtle"
                              loading={destinationsLoadingMore}
                              onClick={() =>
                                void loadDestinations(destinationNextCursor)
                              }
                            >
                              {t("Load more")}
                            </Button>
                          )}
                        </Stack>
                      )}
                    </ScrollArea>
                  </>
                )}
              </>
            )}
            {collaborationUnavailable && (
              <Alert
                color="red"
                icon={<IconAlertCircle size={18} />}
                role="alert"
              >
                <Group justify="space-between" align="center" wrap="wrap">
                  <Text size="sm">
                    {t(
                      "Live editing is temporarily unavailable. Your input is preserved. Try again.",
                    )}
                  </Text>
                  <Button
                    size="compact-sm"
                    variant="light"
                    leftSection={<IconRefresh size={15} />}
                    loading={submitting}
                    disabled={!canSubmit}
                    onClick={() => void submit()}
                  >
                    {t("Retry")}
                  </Button>
                </Group>
              </Alert>
            )}
          </Stack>
          <Stack gap="xs" className={classes.usePreview}>
            <Group gap="xs">
              <Text size="sm" fw={600}>
                {t("Preview")}
              </Text>
              {preview?.publishedRevision && (
                <Badge size="sm" color="teal" variant="light">
                  {t("Published v{{version}}", {
                    version: preview.publishedRevision,
                  })}
                </Badge>
              )}
            </Group>
            {changed && (
              <Alert color="orange" role="alert">
                {t(
                  "The template changed. Review the new preview before continuing.",
                  {
                    defaultValue:
                      "The template changed. Review the new preview before continuing.",
                  },
                )}
              </Alert>
            )}
            {previewError || !previewId ? (
              <EmptyState
                compact
                icon={IconAlertCircle}
                title={t("Could not load template preview.", {
                  defaultValue: "Could not load template preview.",
                })}
                action={
                  previewId && (
                    <Button
                      variant="light"
                      onClick={() => setRefresh((n) => n + 1)}
                    >
                      {t("Retry")}
                    </Button>
                  )
                }
              />
            ) : preview ? (
              <TemplateRevisionPreview
                pageId={preview.templatePageId}
                content={preview.content}
                label={t("Preview")}
              />
            ) : (
              <Center py="md" role="status">
                <Loader size="sm" />
              </Center>
            )}
          </Stack>
          <div className={classes.useActions}>
            <Group justify="space-between" wrap="nowrap">
              <Button
                variant="default"
                leftSection={<IconArrowLeft size={16} />}
                disabled={submitting}
                onClick={() => {
                  setStep(0);
                  setCollaborationUnavailable(false);
                  setChanged(false);
                }}
              >
                {t("Back")}
              </Button>
              <Button
                loading={submitting}
                disabled={!canSubmit}
                onClick={() => void submit()}
              >
                {t(targetPageId ? "docBlocks.applyAction" : "Create page")}
              </Button>
            </Group>
          </div>
        </div>
      )}
    </Modal>
  );
}

function PickerOption({
  selected,
  title,
  description,
  outcome,
  status,
  disabled,
  disabledReason,
  icon,
  onClick,
}: {
  selected: boolean;
  title: string;
  description?: string;
  outcome?: string;
  status?: string;
  disabled?: boolean;
  disabledReason?: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  const descriptionId = useId();
  return (
    <UnstyledButton
      className={classes.item}
      data-selected={selected || undefined}
      aria-pressed={selected}
      aria-disabled={disabled || undefined}
      aria-describedby={disabledReason ? descriptionId : undefined}
      onClick={disabled ? undefined : onClick}
    >
      <Group gap="sm" wrap="nowrap">
        <Text className={classes.icon} aria-hidden>
          {icon}
        </Text>
        <div className={classes.content}>
          <Text fw={500} lineClamp={2}>
            {title}
          </Text>
          <Group gap="xs" wrap="wrap">
            {outcome && (
              <Badge size="xs" variant="light">
                {outcome}
              </Badge>
            )}
            {description && (
              <Text size="xs" c="dimmed" lineClamp={1}>
                {description}
              </Text>
            )}
            {status && (
              <Badge size="xs" variant="light" color="teal">
                {status}
              </Badge>
            )}
            {disabledReason && (
              <Text id={descriptionId} size="xs" c="dimmed">
                {disabledReason}
              </Text>
            )}
          </Group>
        </div>
      </Group>
    </UnstyledButton>
  );
}
