import React, { useState, useEffect } from "react";
import { TextInput, Group, CloseButton } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconSearch } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

export interface SearchInputProps {
  placeholder?: string;
  ariaLabel?: string;
  debounceDelay?: number;
  onSearch: (value: string) => void;
}

export function SearchInput({
  placeholder,
  ariaLabel,
  debounceDelay = 500,
  onSearch,
}: SearchInputProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [debouncedValue, cancel] = useDebouncedValue(value, debounceDelay);
  const input = React.useRef<HTMLInputElement>(null);

  useEffect(() => {
    onSearch(debouncedValue);
  }, [debouncedValue, onSearch]);

  return (
    <Group mb="sm">
      <TextInput
        ref={input}
        size="sm"
        aria-label={ariaLabel || placeholder || t("Search")}
        placeholder={placeholder || t("Search...")}
        leftSection={<IconSearch size={16} />}
        rightSection={value && (
          <CloseButton
            size={32}
            aria-label={t("Clear search")}
            onClick={() => {
              cancel();
              setValue("");
              onSearch("");
              input.current?.focus();
            }}
          />
        )}
        value={value}
        onChange={(e) => setValue(e.currentTarget.value)}
      />
    </Group>
  );
}
