// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PageTemplateSpacePolicySettings } from "./page-template-policy-settings";

const mocks = vi.hoisted(() => ({
  getSpacePolicy: vi.fn(),
  updateSpacePolicy: vi.fn(),
  getGroupPolicy: vi.fn(),
  updateGroupPolicy: vi.fn(),
  getWorkspacePolicy: vi.fn(),
  updateWorkspacePolicy: vi.fn(),
  getPolicyGroups: vi.fn(),
  notify: vi.fn(),
  t: (key: string, values?: Record<string, unknown>) =>
    Object.entries(values ?? {}).reduce(
      (result, [name, value]) => result.replace(`{{${name}}}`, String(value)),
      key,
    ),
}));

vi.mock("@mantine/core", () => {
  const Wrapper = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  const Button = ({
    children,
    leftSection,
    variant,
    loading,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    leftSection?: React.ReactNode;
    variant?: string;
    loading?: boolean;
  }) => {
    void variant;
    void loading;
    return (
      <button type="button" {...props}>
        {leftSection}
        {children}
      </button>
    );
  };
  const Checkbox = ({
    label,
    checked,
    disabled,
    onChange,
  }: {
    label: React.ReactNode;
    checked: boolean;
    disabled?: boolean;
    onChange: React.ChangeEventHandler<HTMLInputElement>;
  }) => (
    <label>
      <input
        type="checkbox"
        aria-label={String(label)}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      {label}
    </label>
  );
  const Select = ({
    label,
    disabled,
    data = [],
    value,
    onChange,
  }: {
    label?: React.ReactNode;
    disabled?: boolean;
    data?: Array<{ value: string; label: string }>;
    value?: string | null;
    onChange?: (value: string | null) => void;
  }) => (
    <label>
      {label}
      <select
        aria-label={String(label)}
        disabled={disabled}
        value={value ?? ""}
        onChange={(event) => onChange?.(event.currentTarget.value || null)}
      >
        <option value="" />
        {data.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
  return {
    Center: Wrapper,
    Loader: Wrapper,
    Modal: Wrapper,
    Alert: Wrapper,
    Badge: Wrapper,
    Button,
    Checkbox,
    Divider: Wrapper,
    Group: Wrapper,
    Paper: Wrapper,
    Select,
    Skeleton: () => <div role="status" />,
    Stack: Wrapper,
    Text: Wrapper,
    Tooltip: Wrapper,
  };
});

vi.mock("@tabler/icons-react", () => ({
  IconAlertCircle: () => null,
  IconChevronRight: () => null,
  IconRefresh: () => null,
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notify },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock("@/components/ui/empty-state", () => ({
  EmptyState: ({
    title,
    action,
  }: {
    title: string;
    action?: React.ReactNode;
  }) => (
    <div>
      {title}
      {action}
    </div>
  ),
}));

vi.mock("@/components/ui/responsive-settings-row", () => ({
  ResponsiveSettingsContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ResponsiveSettingsControl: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ResponsiveSettingsRow: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("../services/page-template-api", () => ({
  getPageTemplateGroupPolicy: mocks.getGroupPolicy,
  getPageTemplatePolicyGroups: mocks.getPolicyGroups,
  getPageTemplateSpacePolicy: mocks.getSpacePolicy,
  getPageTemplateWorkspacePolicy: mocks.getWorkspacePolicy,
  updatePageTemplateGroupPolicy: mocks.updateGroupPolicy,
  updatePageTemplateSpacePolicy: mocks.updateSpacePolicy,
  updatePageTemplateWorkspacePolicy: mocks.updateWorkspacePolicy,
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("PageTemplateSpacePolicySettings", () => {
  let client: QueryClient;
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    vi.resetAllMocks();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.getPolicyGroups.mockResolvedValue({ items: [], nextCursor: null });
  });

  afterEach(() => {
    act(() => root?.unmount());
    client.clear();
    container?.remove();
    root = null;
    container = null;
  });

  function render(spaceId = "space-1") {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <PageTemplateSpacePolicySettings spaceId={spaceId} />
        </QueryClientProvider>,
      );
    });
  }

  function rerender(spaceId: string) {
    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <PageTemplateSpacePolicySettings spaceId={spaceId} />
        </QueryClientProvider>,
      );
    });
  }

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  const input = (label: string) =>
    container!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const button = (label: string) =>
    Array.from(container!.querySelectorAll("button")).find(
      (item) => item.textContent === label,
    );
  const submit = async (index = 0) => {
    const form = container!.querySelectorAll("form").item(index);
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    await settle();
  };

  it("keeps edits local until Save and ignores the retired workspace gate", async () => {
    mocks.getSpacePolicy.mockResolvedValue(policy({ workspaceEnabled: false }));
    mocks.updateSpacePolicy.mockImplementation(async (initial, value) => ({
      ...initial,
      ...value,
      revision: 4,
    }));
    render();
    await settle();
    await settle();
    await act(async () => input("Allow independent copies").click());
    expect(mocks.updateSpacePolicy).not.toHaveBeenCalled();
    await submit();
    expect(mocks.updateSpacePolicy).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 3 }),
      expect.objectContaining({ allowRegularTemplate: false }),
    );
    expect(mocks.getWorkspacePolicy).not.toHaveBeenCalled();
  });
  it("keeps the draft and original revision across a background refetch after a 500", async () => {
    mocks.getSpacePolicy
      .mockResolvedValueOnce(policy())
      .mockResolvedValue(policy({ revision: 5 }));
    mocks.updateSpacePolicy
      .mockRejectedValueOnce(httpError(500))
      .mockImplementation(async (_, value) => ({ ...value, revision: 6 }));
    render();
    await settle();
    await settle();
    await act(async () => input("Allow independent copies").click());
    await submit();
    expect(container!.textContent).toContain("spaceAdmin.saveFailed");
    expect(mocks.getSpacePolicy).toHaveBeenCalledTimes(1);
    await act(async () =>
      client.refetchQueries({
        queryKey: ["page-templates", "space-policy", "space-1"],
      }),
    );
    await settle();
    expect(input("Allow independent copies").checked).toBe(false);
    expect(button("Save")!.disabled).toBe(false);
    await submit();
    expect(mocks.updateSpacePolicy).toHaveBeenNthCalledWith(
      2,
      policy(),
      policy({ allowRegularTemplate: false }),
    );
    expect(container!.textContent).not.toContain("spaceAdmin.saveFailed");
  });
  it("blocks a stale save after a 409 and rebases only the chosen edits after comparison", async () => {
    const reload = deferred<ReturnType<typeof policy>>();
    const latest = policy({ revision: 5, allowSyncedTemplate: false });
    mocks.getSpacePolicy
      .mockResolvedValueOnce(policy())
      .mockReturnValueOnce(reload.promise);
    mocks.updateSpacePolicy
      .mockRejectedValueOnce(httpError(409))
      .mockImplementation(async (_, value) => ({ ...value, revision: 6 }));
    render();
    await settle();
    await settle();
    await act(async () => input("Allow independent copies").click());
    await submit();
    expect(mocks.getSpacePolicy).toHaveBeenCalledTimes(2);
    expect(input("Allow independent copies").checked).toBe(false);
    expect(input("Allow independent copies").disabled).toBe(true);
    expect(button("spaceAdmin.resetDraft")).toBeUndefined();
    await act(async () => reload.resolve(latest));
    await settle();
    expect(input("Allow independent copies").checked).toBe(false);
    expect(input("Allow linked pages").checked).toBe(true);
    expect(button("Save")).toBeUndefined();
    await submit();
    expect(mocks.updateSpacePolicy).toHaveBeenCalledTimes(1);

    const comparison = container!.querySelector("details")!;
    await act(async () => comparison.querySelector("summary")!.click());
    expect(comparison.open).toBe(true);
    const options = Array.from(
      comparison.querySelectorAll(":scope > div"),
      (row) => Array.from(row.children, (field) => field.textContent),
    );
    expect(options).toContainEqual([
      "Allow independent copies",
      "spaceAdmin.savedVersion · Enabled",
      "spaceAdmin.yourDraft · Disabled",
    ]);
    expect(options).toContainEqual([
      "Allow linked pages",
      "spaceAdmin.savedVersion · Disabled",
      "spaceAdmin.yourDraft · Enabled",
    ]);
    await act(async () => button("spaceAdmin.keepDraft")!.click());
    expect(mocks.updateSpacePolicy).toHaveBeenCalledTimes(1);
    expect(input("Allow independent copies").checked).toBe(false);
    expect(input("Allow linked pages").checked).toBe(false);
    expect(button("Save")!.disabled).toBe(false);
    await submit();
    expect(mocks.updateSpacePolicy).toHaveBeenNthCalledWith(2, latest, {
      ...latest,
      allowRegularTemplate: false,
    });
    expect(button("Save")!.disabled).toBe(true);
  });
  it("keeps the draft when the 409 reload fails and resets only to the explicitly accepted latest policy", async () => {
    mocks.getSpacePolicy
      .mockResolvedValueOnce(policy())
      .mockRejectedValueOnce(httpError(500))
      .mockResolvedValueOnce(
        policy({ revision: 5, allowSyncedTemplate: false }),
      );
    mocks.updateSpacePolicy.mockRejectedValueOnce(httpError(409));
    render();
    await settle();
    await settle();
    await act(async () => input("Allow independent copies").click());
    await submit();
    expect(container!.textContent).toContain("spaceAdmin.loadLatestFailed");
    expect(button("spaceAdmin.resetDraft")).toBeUndefined();
    expect(button("Save")).toBeUndefined();
    expect(input("Allow independent copies").checked).toBe(false);
    await act(async () => button("Retry")!.click());
    await settle();
    expect(mocks.getSpacePolicy).toHaveBeenCalledTimes(3);
    expect(input("Allow independent copies").checked).toBe(false);
    expect(input("Allow linked pages").checked).toBe(true);
    await act(async () => button("spaceAdmin.resetDraft")!.click());
    expect(input("Allow independent copies").checked).toBe(true);
    expect(input("Allow linked pages").checked).toBe(false);
    expect(button("Save")!.disabled).toBe(true);
    expect(mocks.updateSpacePolicy).toHaveBeenCalledTimes(1);
  });
  it("saves the selected group independently with its own revision", async () => {
    mocks.getSpacePolicy.mockResolvedValue(policy());
    mocks.getPolicyGroups.mockResolvedValue({
      items: [{ id: "group-a", name: "Group A" }],
      nextCursor: null,
    });
    mocks.getGroupPolicy.mockResolvedValue(groupPolicy("group-a"));
    mocks.updateGroupPolicy.mockImplementation(
      async (initial, allowedActions) => ({
        ...initial,
        allowedActions,
        revision: 2,
      }),
    );
    render();
    await settle();
    await settle();
    await vi.waitFor(() => {
      expect(
        container!.querySelector('select option[value="group-a"]'),
      ).not.toBeNull();
    });
    await act(async () =>
      setSelectValue(container!.querySelector("select"), "group-a"),
    );
    await vi.waitFor(async () => {
      await settle();
      expect(input("Inherit from space policy")).not.toBeNull();
    });
    await act(async () => input("Inherit from space policy").click());
    expect(mocks.updateGroupPolicy).not.toHaveBeenCalled();
    await submit(1);
    expect(mocks.updateGroupPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: "group-a", revision: 1 }),
      null,
    );
    expect(mocks.updateSpacePolicy).not.toHaveBeenCalled();
  });
  it("discards edits only when Cancel is chosen", async () => {
    mocks.getSpacePolicy.mockResolvedValue(policy());
    render();
    await settle();
    await settle();
    await act(async () => input("Allow independent copies").click());
    await act(async () => button("Cancel")!.click());
    expect(input("Allow independent copies").checked).toBe(true);
    expect(mocks.updateSpacePolicy).not.toHaveBeenCalled();
  });
  it("ignores a late response for a previous space", async () => {
    const old = deferred<ReturnType<typeof policy>>();
    mocks.getSpacePolicy.mockImplementation((id) =>
      id === "space-1"
        ? old.promise
        : Promise.resolve(policy({ spaceId: id, allowRegularTemplate: false })),
    );
    render();
    rerender("space-2");
    await settle();
    await settle();
    await act(async () => old.resolve(policy()));
    await settle();
    expect(input("Allow independent copies").checked).toBe(false);
  });
});

function httpError(status: number) {
  return { isAxiosError: true, response: { status } };
}

function policy(overrides: Record<string, unknown> = {}) {
  return {
    spaceId: "space-1",
    systemEnabled: true,
    workspaceEnabled: true,
    templatesEnabled: true,
    allowCreateTemplate: true,
    allowRegularTemplate: true,
    allowSyncedTemplate: true,
    revision: 3,
    ...overrides,
  };
}

function groupPolicy(groupId: string) {
  return {
    groupId,
    spaceId: "space-1",
    allowedActions: [],
    revision: 1,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function setSelectValue(
  select: HTMLSelectElement | null | undefined,
  value: string,
) {
  if (!select) return;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}
