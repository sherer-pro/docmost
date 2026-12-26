import { Box, Text } from "@mantine/core";
import React from "react";
import classes from "./responsive-settings-row.module.css";

export function SettingsSwitchRow({
  title,
  description,
  control,
  children,
}: {
  title: string;
  description: string;
  control: (id: string) => React.ReactNode;
  children?: React.ReactNode;
}) {
  const id = React.useId();
  return (
    <div className={classes.switchRow}>
      <div>
        <Text component="label" className={classes.switchLabel} htmlFor={id}>
          {title}
        </Text>
        <Text component="span" display="block" size="sm" c="dimmed">
          {description}
        </Text>
      </div>
      {control(id)}
      {children && <div className={classes.frequency}>{children}</div>}
    </div>
  );
}

interface ResponsiveSettingsRowProps {
  children: React.ReactNode;
}

export function ResponsiveSettingsRow({
  children,
}: ResponsiveSettingsRowProps) {
  return <Box className={classes.row}>{children}</Box>;
}

interface ResponsiveSettingsContentProps {
  children: React.ReactNode;
}

export function ResponsiveSettingsContent({
  children,
}: ResponsiveSettingsContentProps) {
  return <Box className={classes.content}>{children}</Box>;
}

interface ResponsiveSettingsControlProps {
  children: React.ReactNode;
  wide?: boolean;
}

export function ResponsiveSettingsControl({
  children,
  wide = false,
}: ResponsiveSettingsControlProps) {
  return (
    <Box
      className={[classes.control, wide && classes.wide]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </Box>
  );
}
