import { useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Divider,
  Group,
  Loader,
  Paper,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { modals } from "@mantine/modals";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import { AsyncQueryState } from "@/components/ui/async-query-state";
import {
  SettingsSaveBar,
  useSettingsDraft,
} from "@/features/space/components/settings/settings-draft";
import {
  getPageTemplateGroupPolicy,
  getPageTemplatePolicyGroups,
  getPageTemplateSpacePolicy,
  updatePageTemplateGroupPolicy,
  updatePageTemplateSpacePolicy,
} from "../services/page-template-api";
import { PAGE_TEMPLATE_QUERY_KEYS } from "../queries/page-template-query";
import type {
  PageTemplateAction,
  PageTemplateGroupPolicy,
  PageTemplateSpacePolicy,
} from "../services/page-template-api";

const spaceFields = [
  ["templatesEnabled", "Enable page templates in this space"],
  ["allowCreateTemplate", "Allow creating and managing templates"],
  ["allowRegularTemplate", "Allow independent copies"],
  ["allowSyncedTemplate", "Allow linked pages"],
] as const;
const groupActions: ReadonlyArray<readonly [PageTemplateAction, string]> = [
  ["create_template", "Create template"],
  ["manage_template", "Template actions"],
  ["use_regular_template", "Allow independent copies"],
  ["use_synced_template", "Allow linked pages"],
];

type Policy = PageTemplateSpacePolicy | PageTemplateGroupPolicy;

function policyOptions(policy: Policy): Array<[string, boolean]> {
  if ("allowedActions" in policy) {
    return [
      ["Inherit from space policy", policy.allowedActions === null],
      ...groupActions.map(([action, label]): [string, boolean] => [
        label,
        policy.allowedActions?.includes(action) ?? true,
      ]),
    ];
  }
  return spaceFields.map(([field, label]) => [label, policy[field]]);
}

// Only apply fields edited here. The next save must preserve other admins' changes.
function keepSpaceEdits(
  initial: PageTemplateSpacePolicy,
  draft: PageTemplateSpacePolicy,
  latest: PageTemplateSpacePolicy,
) {
  const next = { ...latest };
  for (const [field] of spaceFields) {
    if (draft[field] !== initial[field]) next[field] = draft[field];
  }
  return next;
}

function keepGroupEdits(
  initial: PageTemplateGroupPolicy,
  draft: PageTemplateGroupPolicy,
  latest: PageTemplateGroupPolicy,
) {
  const selected = draft.allowedActions;
  if (selected === null) return { ...latest, allowedActions: null };
  const actions = groupActions.map(([action]) => action);
  const allowedActions = actions.filter((action) => {
    const before = initial.allowedActions?.includes(action) ?? true;
    const edited = selected.includes(action);
    return edited !== before
      ? edited
      : (latest.allowedActions?.includes(action) ?? true);
  });
  return { ...latest, allowedActions };
}

type Conflict<T extends Policy> =
  | { state: "loading" | "error" }
  | { state: "ready"; latest: T };

function usePolicyDraft<T extends Policy>(
  policy: T,
  reload: () => Promise<T | undefined>,
  keepEdits: (initial: T, draft: T, latest: T) => T,
) {
  const form = useSettingsDraft(policy);
  const [conflict, setConflict] = useState<Conflict<T> | null>(null);
  const readLatest = async () => {
    setConflict({ state: "loading" });
    try {
      const latest = await reload();
      if (latest && latest.revision !== form.initial.revision) {
        setConflict({ state: "ready", latest });
        return;
      }
    } catch {
      // A failed refresh must never replace the draft with stale cached data.
    }
    setConflict({ state: "error" });
  };

  const save = (submit: (draft: T, initial: T) => Promise<T>) => {
    if (conflict || !form.dirty) return;
    return form.save(async (draft, initial) => {
      try {
        return await submit(draft, initial);
      } catch (error) {
        if (isAxiosError(error) && error.response?.status === 409)
          await readLatest();
        throw error;
      }
    });
  };
  const resolve = (keep: boolean) => {
    if (conflict?.state !== "ready") return;
    const { latest } = conflict;
    if (keep) {
      form.replaceSaved(latest, keepEdits(form.initial, form.value, latest));
    } else {
      form.reset(latest);
    }
    setConflict(null);
  };
  return {
    ...form,
    save,
    conflict: conflict && (
      <ConflictNotice
        draft={form.value}
        conflict={conflict}
        retry={readLatest}
        resolve={resolve}
      />
    ),
  };
}

export function PageTemplateSpacePolicySettings({
  spaceId,
  readOnly,
}: {
  spaceId: string;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["page-templates", "space-policy", spaceId],
    queryFn: () => getPageTemplateSpacePolicy(spaceId),
  });
  return (
    <AsyncQueryState
      state={
        query.data
          ? "ready"
          : query.isPending
            ? "loading"
            : query.isError
              ? "error"
              : "ready"
      }
      loadingLabel={t("Page templates")}
      errorTitle={t("Could not load templates")}
      emptyTitle={t("No templates found")}
      onRetry={() => void query.refetch()}
      retryLabel={t("Retry")}
    >
      {query.data && (
        <SpacePolicyForm
          key={spaceId}
          policy={query.data}
          readOnly={readOnly}
          refreshFailed={query.isError}
          reload={async () =>
            (await query.refetch({ throwOnError: true })).data
          }
        />
      )}
    </AsyncQueryState>
  );
}

function ConflictNotice({
  draft,
  conflict,
  retry,
  resolve,
}: {
  draft: Policy;
  conflict: Conflict<Policy>;
  retry: () => void;
  resolve: (keep: boolean) => void;
}) {
  const { t } = useTranslation();
  const alert = useRef<HTMLDivElement>(null);
  const draftOptions = new Map(policyOptions(draft));
  useEffect(() => {
    if (conflict.state !== "loading") {
      alert.current?.focus({ preventScroll: true });
      alert.current?.scrollIntoView({ block: "center" });
    }
  }, [conflict.state]);
  return (
    <Alert
      ref={alert}
      tabIndex={-1}
      color="orange"
      title={t("spaceAdmin.conflictTitle")}
      styles={{
        body: { minWidth: 0 },
        title: { color: "var(--mantine-color-text)" },
      }}
    >
      {conflict.state === "loading" && (
        <Loader size="sm" aria-label={t("page.access.state.loading")} />
      )}
      {conflict.state === "error" && (
        <Stack gap="xs">
          <Text size="sm">{t("spaceAdmin.loadLatestFailed")}</Text>
          <Button type="button" onClick={retry}>
            {t("Retry")}
          </Button>
        </Stack>
      )}
      {conflict.state === "ready" && (
        <Stack gap="sm">
          <Text size="sm">{t("spaceAdmin.conflictHelp")}</Text>
          <details>
            <summary>{t("spaceAdmin.savedVersion")}</summary>
            {policyOptions(conflict.latest).map(([label, saved]) => {
              const mine = draftOptions.get(label);
              return (
                <Stack key={label} mt="sm" gap={2}>
                  <Text size="sm" fw={600}>
                    {t(label)}
                  </Text>
                  <Text size="sm">
                    {t("spaceAdmin.savedVersion")} ·{" "}
                    {t(saved ? "Enabled" : "Disabled")}
                  </Text>
                  <Text size="sm">
                    {t("spaceAdmin.yourDraft")} ·{" "}
                    {t(mine ? "Enabled" : "Disabled")}
                  </Text>
                </Stack>
              );
            })}
          </details>
          <Group gap="xs">
            <Button type="button" onClick={() => resolve(true)}>
              {t("spaceAdmin.keepDraft")}
            </Button>
            <Button
              type="button"
              variant="default"
              onClick={() => resolve(false)}
            >
              {t("spaceAdmin.resetDraft")}
            </Button>
          </Group>
        </Stack>
      )}
    </Alert>
  );
}

function SpacePolicyForm({
  policy,
  readOnly,
  refreshFailed,
  reload,
}: {
  policy: PageTemplateSpacePolicy;
  readOnly?: boolean;
  refreshFailed: boolean;
  reload: () => Promise<PageTemplateSpacePolicy | undefined>;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const form = usePolicyDraft(policy, reload, keepSpaceEdits);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [groupDirty, setGroupDirty] = useState(false);
  const [groupPending, setGroupPending] = useState(false);
  const groups = useQuery({
    queryKey: ["page-templates", "policy-groups", policy.spaceId],
    enabled: !readOnly,
    queryFn: async () => {
      const items: Array<{ value: string; label: string }> = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await getPageTemplatePolicyGroups(policy.spaceId, {
          limit: 50,
          cursor,
        });
        items.push(
          ...page.items.map((group) => ({
            value: group.id,
            label: group.name,
          })),
        );
        if (!page.nextCursor) break;
        if (seen.has(page.nextCursor))
          throw new Error("group_pagination_cursor_repeated");
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
      } while (cursor);
      return [...new Map(items.map((group) => [group.value, group])).values()];
    },
  });
  const selectGroup = (next: string | null) => {
    const change = () => {
      setGroupDirty(false);
      setGroupId(next);
    };
    if (!groupDirty) return change();
    modals.openConfirmModal({
      title: t("spaceAdmin.leaveTitle"),
      children: <Text>{t("spaceAdmin.leaveDescription")}</Text>,
      labels: {
        confirm: t("spaceAdmin.discardAndLeave"),
        cancel: t("spaceAdmin.keepEditing"),
      },
      onConfirm: change,
    });
  };
  const effective = policy.systemEnabled && policy.templatesEnabled;
  return (
    <Stack gap="lg">
      {refreshFailed && !form.conflict && (
        <Alert color="orange">{t("spaceAdmin.refreshFailed")}</Alert>
      )}
      <Group>
        <Badge
          color={effective ? "teal" : "gray"}
          variant="light"
          c="var(--mantine-color-text)"
        >
          {t("Effective: {{value}}", {
            value: t(effective ? "Enabled" : "Disabled"),
          })}
        </Badge>
      </Group>
      {!policy.systemEnabled && (
        <Alert color="yellow">
          {t("Page templates are disabled by the server administrator.")}
        </Alert>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async (value, initial) => {
            const saved = await updatePageTemplateSpacePolicy(initial, value);
            client.setQueryData(
              ["page-templates", "space-policy", policy.spaceId],
              saved,
            );
            void client.invalidateQueries({
              queryKey: PAGE_TEMPLATE_QUERY_KEYS.capabilities(policy.spaceId),
            });
            void client.invalidateQueries({ queryKey: ["spaces"] });
            notifications.show({ message: t("Saved") });
            return saved;
          });
        }}
      >
        <Stack>
          {spaceFields.map(([key, label]) => (
            <Checkbox
              key={key}
              label={t(label)}
              checked={form.value[key]}
              disabled={readOnly || form.pending || !!form.conflict}
              onChange={(event) =>
                form.setValue({
                  ...form.value,
                  [key]: event.currentTarget.checked,
                })
              }
            />
          ))}
          {form.conflict}
        </Stack>
        {!readOnly && !form.conflict && (
          <SettingsSaveBar {...form} onCancel={form.reset} />
        )}
      </form>
      {!readOnly && (
        <>
          <Divider label={t("Groups")} labelPosition="left" />
          <Text size="sm" c="dimmed">
            {t(
              "Group permissions are intersected. A denied action in any group stays denied.",
            )}
          </Text>
          <Text size="sm" c="dimmed">
            {t("spaceAdmin.templateAdminRules")}
          </Text>
          <AsyncQueryState
            state={
              groups.isPending ? "loading" : groups.isError ? "error" : "ready"
            }
            loadingLabel={t("Groups")}
            errorTitle={t("Could not load templates")}
            emptyTitle={t("No templates found")}
            onRetry={() => void groups.refetch()}
            retryLabel={t("Retry")}
          >
            <Select
              label={t("Groups")}
              comboboxProps={{ floatingStrategy: "fixed", position: "top" }}
              placeholder={t("Select a group")}
              data={groups.data ?? []}
              value={groupId}
              onChange={selectGroup}
              disabled={groupPending}
              searchable
              clearable
            />
          </AsyncQueryState>
          {groupId && (
            <GroupPolicySettings
              key={`${policy.spaceId}:${groupId}`}
              spaceId={policy.spaceId}
              groupId={groupId}
              onDirty={setGroupDirty}
              onPending={setGroupPending}
            />
          )}
        </>
      )}
    </Stack>
  );
}

function GroupPolicySettings({
  spaceId,
  groupId,
  onDirty,
  onPending,
}: {
  spaceId: string;
  groupId: string;
  onDirty: (value: boolean) => void;
  onPending: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["page-templates", "group-policy", spaceId, groupId],
    queryFn: () => getPageTemplateGroupPolicy(spaceId, groupId),
  });
  return (
    <AsyncQueryState
      state={
        query.data
          ? "ready"
          : query.isPending
            ? "loading"
            : query.isError
              ? "error"
              : "ready"
      }
      loadingLabel={t("Groups")}
      errorTitle={t("Could not load templates")}
      emptyTitle={t("No templates found")}
      onRetry={() => void query.refetch()}
      retryLabel={t("Retry")}
    >
      {query.data && (
        <GroupPolicyForm
          policy={query.data}
          refreshFailed={query.isError}
          onDirty={onDirty}
          onPending={onPending}
          reload={async () =>
            (await query.refetch({ throwOnError: true })).data
          }
        />
      )}
    </AsyncQueryState>
  );
}

function GroupPolicyForm({
  policy,
  refreshFailed,
  onDirty,
  onPending,
  reload,
}: {
  policy: PageTemplateGroupPolicy;
  refreshFailed: boolean;
  onDirty: (value: boolean) => void;
  onPending: (value: boolean) => void;
  reload: () => Promise<PageTemplateGroupPolicy | undefined>;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const form = usePolicyDraft(policy, reload, keepGroupEdits);
  useEffect(() => {
    onDirty(form.dirty);
    return () => onDirty(false);
  }, [form.dirty, onDirty]);
  useEffect(() => {
    onPending(form.pending);
    return () => onPending(false);
  }, [form.pending, onPending]);
  const change = (allowedActions: PageTemplateAction[] | null) =>
    form.setValue({ ...form.value, allowedActions });
  return (
    <Paper withBorder p="md">
      {refreshFailed && !form.conflict && (
        <Alert color="orange">{t("spaceAdmin.refreshFailed")}</Alert>
      )}
      <form
        aria-label={t("spaceAdmin.groupPermissions")}
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async (value, initial) => {
            const saved = await updatePageTemplateGroupPolicy(
              initial,
              value.allowedActions,
            );
            client.setQueryData(
              [
                "page-templates",
                "group-policy",
                policy.spaceId,
                policy.groupId,
              ],
              saved,
            );
            void client.invalidateQueries({
              queryKey: PAGE_TEMPLATE_QUERY_KEYS.capabilities(policy.spaceId),
            });
            notifications.show({ message: t("Saved") });
            return saved;
          });
        }}
      >
        <Stack>
          <Text fw={600}>{t("spaceAdmin.groupPermissions")}</Text>
          <Checkbox
            label={t("Inherit from space policy")}
            checked={form.value.allowedActions === null}
            disabled={form.pending || !!form.conflict}
            onChange={(event) =>
              change(
                event.currentTarget.checked
                  ? null
                  : groupActions.map(([action]) => action),
              )
            }
          />
          {groupActions.map(([action, label]) => (
            <Checkbox
              key={action}
              label={t(label)}
              checked={
                form.value.allowedActions === null ||
                form.value.allowedActions.includes(action)
              }
              disabled={
                form.pending ||
                !!form.conflict ||
                form.value.allowedActions === null
              }
              onChange={(event) =>
                change(
                  event.currentTarget.checked
                    ? [...(form.value.allowedActions ?? []), action]
                    : (form.value.allowedActions ?? []).filter(
                        (item) => item !== action,
                      ),
                )
              }
            />
          ))}
          {form.conflict}
        </Stack>
        {!form.conflict && <SettingsSaveBar {...form} onCancel={form.reset} />}
      </form>
    </Paper>
  );
}
