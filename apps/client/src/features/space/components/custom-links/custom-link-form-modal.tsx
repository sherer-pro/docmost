import React, { useEffect, useState } from "react";
import {
  ActionIcon,
  Button,
  Group,
  Modal,
  Popover,
  ScrollArea,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useTranslation } from "react-i18next";
import {
  CUSTOM_LINK_ICON_NAMES,
  DEFAULT_CUSTOM_LINK_ICON,
  getCustomLinkIcon,
} from "./custom-link-icons.ts";
import { isSafeCustomLinkUrl } from "./custom-link-utils.ts";
import { useModalBackgroundInert } from "@/components/ui/use-modal-background-inert.ts";

export interface CustomLinkFormValue {
  label: string;
  url: string;
  icon: string;
}

interface CustomLinkFormModalProps {
  opened: boolean;
  onClose: () => void;
  onSubmit: (value: CustomLinkFormValue) => void;
  isPending?: boolean;
  submitLabel?: string;
  initialValue?: CustomLinkFormValue;
}

export default function CustomLinkFormModal({
  opened,
  onClose,
  onSubmit,
  isPending,
  submitLabel,
  initialValue,
}: CustomLinkFormModalProps) {
  const { t } = useTranslation();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [urlTouched, setUrlTouched] = useState(false);
  const [icon, setIcon] = useState(DEFAULT_CUSTOM_LINK_ICON);
  const [error, setError] = useState<string | null>(null);
  const [iconPickerOpened, setIconPickerOpened] = useState(false);
  const [iconQuery, setIconQuery] = useState("");
  useModalBackgroundInert(opened);

  useEffect(() => {
    if (opened) {
      setLabel(initialValue?.label ?? "");
      setUrl(initialValue?.url ?? "");
      setUrlTouched(false);
      setIcon(initialValue?.icon ?? DEFAULT_CUSTOM_LINK_ICON);
      setError(null);
      setIconPickerOpened(false);
      setIconQuery("");
    }
  }, [opened, initialValue]);

  const trimmedUrl = url.trim();
  const urlError =
    urlTouched && trimmedUrl && !isSafeCustomLinkUrl(trimmedUrl)
      ? t("Enter a valid http(s) URL.")
      : null;

  const filteredIconNames = CUSTOM_LINK_ICON_NAMES.filter((name) =>
    name.includes(iconQuery.trim().toLowerCase()),
  );

  const handleSubmit = () => {
    const trimmedLabel = label.trim();

    if (!trimmedLabel) {
      setError(t("Link name is required."));
      return;
    }
    if (!isSafeCustomLinkUrl(trimmedUrl)) {
      setUrlTouched(true);
      setError(null);
      return;
    }

    setError(null);
    onSubmit({ label: trimmedLabel, url: trimmedUrl, icon });
  };

  const SelectedIcon = getCustomLinkIcon(icon);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t(initialValue ? "Edit link" : "Add link")}
      closeButtonProps={{ "aria-label": t("Close") }}
      size="sm"
    >
      <Stack gap="sm">
        <TextInput
          label={t("Link name")}
          value={label}
          onChange={(event) => setLabel(event.currentTarget.value)}
          maxLength={80}
          data-autofocus
        />
        <TextInput
          label={t("URL")}
          placeholder="https://example.com"
          value={url}
          onChange={(event) => setUrl(event.currentTarget.value)}
          onBlur={() => setUrlTouched(true)}
          error={urlError}
          maxLength={2048}
        />

        <div>
          <Text size="sm" fw={500} mb={4}>
            {t("Icon")}
          </Text>
          <Popover
            opened={iconPickerOpened}
            onChange={setIconPickerOpened}
            position="bottom-start"
            withArrow
          >
            <Popover.Target>
              <ActionIcon
                variant="default"
                size="lg"
                aria-label={t("Select icon")}
                onClick={() => setIconPickerOpened((value) => !value)}
              >
                <SelectedIcon size={20} stroke={2} />
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown>
              <Stack gap="xs">
                <TextInput
                  size="xs"
                  placeholder={t("Search icons")}
                  value={iconQuery}
                  onChange={(event) => setIconQuery(event.currentTarget.value)}
                  aria-label={t("Search icons")}
                />
                <ScrollArea.Autosize mah={220} type="auto">
                  <SimpleGrid cols={7} spacing="xs">
                    {filteredIconNames.map((name) => {
                      const OptionIcon = getCustomLinkIcon(name);
                      return (
                        <Tooltip key={name} label={name} withArrow>
                          <ActionIcon
                            variant={name === icon ? "filled" : "subtle"}
                            aria-label={name}
                            onClick={() => {
                              setIcon(name);
                              setIconPickerOpened(false);
                            }}
                          >
                            <OptionIcon size={18} stroke={2} />
                          </ActionIcon>
                        </Tooltip>
                      );
                    })}
                  </SimpleGrid>
                </ScrollArea.Autosize>
              </Stack>
            </Popover.Dropdown>
          </Popover>
        </div>

        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            onClick={handleSubmit}
            loading={isPending}
            disabled={!!urlError}
          >
            {submitLabel ?? t("Save")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
