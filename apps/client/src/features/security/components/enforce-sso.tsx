import { SettingsSwitchRow } from "@/components/ui/responsive-settings-row";
import { Switch, MantineSize } from "@mantine/core";
import { useAtom } from "jotai";
import { workspaceAtom } from "@/features/user/atoms/current-user-atom.ts";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { updateWorkspace } from "@/features/workspace/services/workspace-service.ts";
import { notifications } from "@mantine/notifications";

export default function EnforceSso() {
  const { t } = useTranslation();

  return (
    <SettingsSwitchRow
      title={t("Enforce SSO")}
      description={t(
        "Once enforced, members will not be able to login with email and password.",
      )}
      control={(id) => <EnforceSsoToggle id={id} />}
    />
  );
}

interface EnforceSsoToggleProps {
  id?: string;
  size?: MantineSize;
  label?: string;
}
export function EnforceSsoToggle({ id, size, label }: EnforceSsoToggleProps) {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useAtom(workspaceAtom);
  const [pending, setPending] = useState(false);

  const handleChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.currentTarget.checked;
    setPending(true);
    try {
      const updatedWorkspace = await updateWorkspace({ enforceSso: value });
      setWorkspace(updatedWorkspace);
    } catch (err) {
      notifications.show({
        message: err?.response?.data?.message,
        color: "red",
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <Switch
      id={id}
      size={size}
      label={label}
      labelPosition="left"
      checked={Boolean(workspace?.enforceSso)}
      disabled={pending}
      aria-busy={pending}
      onChange={handleChange}
      aria-label={t("Toggle sso enforcement")}
    />
  );
}
