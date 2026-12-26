import { useState } from "react";
import {
  Button,
  Group,
  Loader,
  Modal,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconX } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { AccessibleActionIcon } from "@/components/ui/accessible-action-icon";
import {
  useGetDatabaseQuery,
  useUpdateDatabaseMutation,
} from "../queries/database-query";
import type { IDatabaseProperty } from "../types/database.types";
import { sortDatabasePropertiesByPosition } from "../utils/database-property-order";

export function DatabaseKeyProperties({
  databaseId,
  spaceId,
  properties,
}: {
  databaseId: string;
  spaceId: string;
  properties: IDatabaseProperty[];
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const query = useGetDatabaseQuery(opened ? databaseId : undefined);
  const save = useUpdateDatabaseMutation(spaceId, databaseId);
  const [draft, setDraft] = useState<{
    initial: string[] | null;
    ids: string[] | null;
  }>();
  const initial = query.data?.keyPropertyIds ?? null;
  const keys = draft ? draft.ids : initial;
  const selected =
    keys ??
    sortDatabasePropertiesByPosition(properties)
      .slice(0, 3)
      .map((p) => p.id);
  const change = (ids: string[] | null) =>
    setDraft({ initial: draft ? draft.initial : initial, ids });
  const dirty =
    !!draft && JSON.stringify(draft.ids) !== JSON.stringify(draft.initial);
  const close = () => {
    if (!save.isPending) {
      setOpened(false);
      setDraft(undefined);
      save.reset();
    }
  };
  return (
    <>
      <Button variant="light" onClick={() => setOpened(true)}>
        {t("dbTable.keyProperties")}
      </Button>
      <Modal
        opened={opened}
        title={t("dbTable.keyProperties")}
        onClose={close}
        closeButtonProps={{ "aria-label": t("Close") }}
        closeOnClickOutside={!dirty}
        closeOnEscape={!dirty}
      >
        {query.isError ? (
          <Button onClick={() => void query.refetch()}>{t("Retry")}</Button>
        ) : !query.data ? (
          <Loader />
        ) : (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              {t("dbTable.sharedProperties")}
            </Text>
            {selected.map((id, i) => {
              const property = properties.find((p) => p.id === id);
              return (
                <Group key={id} gap="xs" wrap="nowrap">
                  <Text flex={1} truncate>
                    {property?.name ?? t("Unknown")}
                  </Text>
                  {[-1, 1].map((delta) => (
                    <AccessibleActionIcon
                      key={delta}
                      label={
                        t(delta === -1 ? "Move up" : "Move down") +
                        " " +
                        property?.name
                      }
                      disabled={save.isPending || !selected[i + delta]}
                      onClick={() => {
                        const next = [...selected];
                        [next[i], next[i + delta]] = [next[i + delta], next[i]];
                        change(next);
                      }}
                    >
                      {delta < 0 ? (
                        <IconArrowUp size={16} />
                      ) : (
                        <IconArrowDown size={16} />
                      )}
                    </AccessibleActionIcon>
                  ))}
                  <AccessibleActionIcon
                    disabled={save.isPending}
                    label={t("Remove") + " " + property?.name}
                    onClick={() => change(selected.filter((p) => p !== id))}
                  >
                    <IconX size={16} />
                  </AccessibleActionIcon>
                </Group>
              );
            })}
            <Select
              label={t("Property")}
              searchable
              disabled={save.isPending}
              data={properties
                .filter((p) => !selected.includes(p.id))
                .map((p) => ({ value: p.id, label: p.name }))}
              value={null}
              onChange={(id) => {
                if (id) change([...selected, id]);
              }}
            />
            {save.isError && (
              <Text role="alert" c="red">
                {t(
                  (save.error as any)?.response?.status === 409
                    ? "dbTable.layoutConflict"
                    : "Failed to update data",
                )}
              </Text>
            )}
            <Group justify="space-between" gap="xs">
              <Button
                variant="subtle"
                disabled={save.isPending}
                onClick={() => change(null)}
              >
                {t("Default")}
              </Button>
              <Button
                variant="default"
                disabled={save.isPending}
                onClick={close}
              >
                {t("Cancel")}
              </Button>
              <Button
                loading={save.isPending}
                disabled={!dirty}
                onClick={() => {
                  if (draft)
                    save.mutate(
                      {
                        keyPropertyIds: draft.ids,
                        expectedKeyPropertyIds: draft.initial,
                      },
                      {
                        onSuccess: () => {
                          setDraft(undefined);
                          setOpened(false);
                        },
                      },
                    );
                }}
              >
                {t("dbBoard.saveShared")}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
