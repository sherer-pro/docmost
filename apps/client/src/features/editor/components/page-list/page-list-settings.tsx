import { useState } from "react";
import {
  Button,
  Group,
  Modal,
  MultiSelect,
  NumberInput,
  Stack,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import {
  MAX_PAGE_LIST_LABELS,
  MAX_PAGE_LIST_LIMIT,
  normalizePageListConfig,
} from "@docmost/editor-ext";
import { searchLabels } from "@/features/search/services/search-service";
import { userAtom } from "@/features/user/atoms/current-user-atom";

type PageListConfig = ReturnType<typeof normalizePageListConfig>;

export function PageListSettings({
  config,
  initialLabels,
  spaceId,
  onClose,
  onSave,
}: {
  config: PageListConfig;
  initialLabels: { id: string; name: string }[];
  spaceId: string;
  onClose: () => void;
  onSave: (config: PageListConfig) => void;
}) {
  const { t } = useTranslation();
  const user = useAtomValue(userAtom);
  const [labelIds, setLabelIds] = useState(config.labelIds);
  const [selectedLabels, setSelectedLabels] = useState(
    () => new Map(initialLabels.map(({ id, name }) => [id, name])),
  );
  const [limit, setLimit] = useState<number | string>(config.limit);
  const [search, setSearch] = useState("");
  const [query] = useDebouncedValue(search.trim().slice(0, 100), 200);
  const byLabels = config.kind === "labels";
  const labels = useQuery({
    queryKey: ["page-list-labels", user?.id, spaceId, query],
    queryFn: () => searchLabels({ spaceId, query }),
    enabled: byLabels && !!user?.id,
    staleTime: 0,
    gcTime: 0,
  });
  const options = new Map(selectedLabels);
  for (const { id, name } of labels.isError ? [] : (labels.data ?? []))
    options.set(id, name);
  const validLimit =
    typeof limit === "number" &&
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= MAX_PAGE_LIST_LIMIT;
  return (
    <Modal
      opened
      onClose={onClose}
      title={t("spaceHome.configure")}
      closeButtonProps={{ "aria-label": t("Close") }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (validLimit) onSave({ kind: config.kind, limit, labelIds });
        }}
      >
        <Stack>
          {byLabels && (
            <MultiSelect
              label={t("Labels")}
              description={t("spaceHome.matchAnyLabel")}
              searchable
              comboboxProps={{ withinPortal: false }}
              searchValue={search}
              onSearchChange={setSearch}
              value={labelIds}
              onChange={(ids) => {
                setSelectedLabels(
                  new Map(
                    ids.flatMap((id) =>
                      options.has(id) ? [[id, options.get(id)!] as const] : [],
                    ),
                  ),
                );
                setLabelIds(ids);
              }}
              maxValues={MAX_PAGE_LIST_LABELS}
              data={[
                ...[...options].map(([value, label]) => ({ value, label })),
                ...labelIds
                  .filter((id) => !options.has(id))
                  .map((value) => ({
                    value,
                    label: t("spaceHome.unavailableLabel"),
                  })),
              ]}
              nothingFoundMessage={
                labels.isFetching
                  ? t("page.access.state.loading")
                  : t("spaceHome.noLabels")
              }
              error={labels.isError ? t("spaceHome.loadFailed") : undefined}
            />
          )}
          <NumberInput
            label={t("spaceHome.maxPages")}
            value={limit}
            onChange={setLimit}
            min={1}
            max={MAX_PAGE_LIST_LIMIT}
            allowDecimal={false}
            allowNegative={false}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={!validLimit}>
              {t("Save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
