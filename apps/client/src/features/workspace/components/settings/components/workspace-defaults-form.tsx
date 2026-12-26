import { workspaceAtom } from "@/features/user/atoms/current-user-atom";
import { useAtom } from "jotai";
import { updateWorkspace } from "@/features/workspace/services/workspace-service";
import { Select, TextInput } from "@mantine/core";
import { useRef, useState } from "react";
import type { IWorkspace } from "@/features/workspace/types/workspace.types";
import { notifications } from "@mantine/notifications";
import useUserRole from "@/hooks/use-user-role";
import { useTranslation } from "react-i18next";
import classes from "@/features/space/components/settings/space-settings-page.module.css";
import {
  SettingsSaveBar,
  useSettingsDraft,
} from "@/features/space/components/settings/settings-draft";

function defaults(workspace?: IWorkspace | null) {
  return {
    name: workspace?.name ?? "",
    defaultPageEditMode:
      workspace?.settings?.editor?.defaultPageEditMode ?? "read",
  };
}

export default function WorkspaceDefaultsForm() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useAtom(workspaceAtom);
  const { isAdmin } = useUserRole();
  const input = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const form = useSettingsDraft(defaults(workspace));
  const name = form.value.name.trim();
  const changedName = name !== form.initial.name;
  const changedMode =
    form.value.defaultPageEditMode !== form.initial.defaultPageEditMode;
  return (
    <form
      className={classes.identityForm}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!isAdmin || form.pending) return;
        if (!name) {
          setInvalid(true);
          input.current?.focus();
          return;
        }
        if (!changedName && !changedMode) return;
        void form.save(async ({ defaultPageEditMode }) => {
          const updated = await updateWorkspace({
            ...(changedName && { name }),
            ...(changedMode && { defaultPageEditMode }),
          });
          setWorkspace(updated);
          notifications.show({ message: t("workspace.identitySaved") });
          return defaults(updated);
        });
      }}
    >
      <TextInput
        ref={input}
        label={t("Workspace Name")}
        value={form.value.name}
        error={invalid && t("workspace.enterName")}
        required
        maxLength={64}
        readOnly={!isAdmin}
        disabled={form.pending}
        onChange={(event) => {
          const nextName = event.currentTarget.value;
          setInvalid(!nextName.trim());
          form.setValue({ ...form.value, name: nextName });
        }}
        onBlur={() => {
          if (name && name !== form.value.name)
            form.setValue({ ...form.value, name });
        }}
      />
      <Select
        mt="md"
        label={t("docBlocks.initialEditMode")}
        description={t("docBlocks.initialEditModeDescription")}
        data={[
          { value: "read", label: t("Read") },
          { value: "edit", label: t("Edit") },
        ]}
        readOnly={!isAdmin}
        disabled={form.pending}
        allowDeselect={false}
        value={form.value.defaultPageEditMode}
        onChange={(value) => {
          if (value === "read" || value === "edit") {
            form.setValue({ ...form.value, defaultPageEditMode: value });
          }
        }}
      />
      {isAdmin && (
        <SettingsSaveBar
          {...form}
          onCancel={() => {
            setInvalid(false);
            form.reset();
          }}
        />
      )}
    </form>
  );
}
