import { useState } from "react";
import { Alert, Button, Loader, Paper, Select, Stack } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { userAtom } from "@/features/user/atoms/current-user-atom";
import { useSpaceHome } from "../../queries/space-home-query";
import {
  getSpaceHomeCandidates,
  setSpaceHome,
  spaceHomeKey,
  type SpacePageLink,
} from "../../services/space-home-service";
import { SettingsSaveBar, useSettingsDraft } from "./settings-draft";

const overview = "overview";

export function SpaceStartPageSettings({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const home = useSpaceHome(spaceId);

  if (home.isPending)
    return <Loader size="sm" aria-label={t("page.access.state.loading")} />;
  if (home.isError) {
    return (
      <Alert color="red" role="alert">
        <Stack gap="xs" align="flex-start">
          {t("spaceHome.loadFailed")}
          <Button
            size="xs"
            variant="default"
            onClick={() => void home.refetch()}
          >
            {t("Retry")}
          </Button>
        </Stack>
      </Alert>
    );
  }
  return <StartPageForm spaceId={spaceId} page={home.data.page} />;
}

function StartPageForm({
  spaceId,
  page,
}: {
  spaceId: string;
  page: SpacePageLink | null;
}) {
  const { t } = useTranslation();
  const user = useAtomValue(userAtom);
  const queryClient = useQueryClient();
  const form = useSettingsDraft(page);
  const [search, setSearch] = useState("");
  const searchTerm = search.trim().slice(0, 100);
  const [query] = useDebouncedValue(searchTerm, 200);
  const [opened, setOpened] = useState(false);
  const candidates = useQuery({
    queryKey: ["space-home-candidates", spaceId, user?.id, query],
    queryFn: ({ signal }) => getSpaceHomeCandidates(spaceId, query, signal),
    enabled: opened && !!user?.id,
    staleTime: 0,
    gcTime: 0,
  });

  const matches =
    searchTerm === query && !candidates.isError ? (candidates.data ?? []) : [];
  const pages = new Map(matches.map((candidate) => [candidate.id, candidate]));
  if (form.value) pages.set(form.value.id, form.value);
  const overviewLabel = t("Overview");
  const matchIds = new Set(matches.map((candidate) => candidate.id));

  return (
    <Paper withBorder p="md">
      <form
        aria-label={t("spaceHome.startPage")}
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async (value) => {
            const result = await setSpaceHome(spaceId, value?.id ?? null);
            queryClient.setQueryData(spaceHomeKey(spaceId, user?.id), result);
            return result.page;
          });
        }}
      >
        <Select
          label={t("spaceHome.startPage")}
          description={t("spaceHome.startPageDescription")}
          value={form.value?.id ?? overview}
          data={[
            { value: overview, label: overviewLabel },
            ...[...pages.values()].map(({ id, title }) => ({
              value: id,
              label: title || t("Untitled"),
            })),
          ]}
          disabled={form.pending}
          searchable
          searchValue={
            opened
              ? search
              : form.value?.title ||
                (form.value ? t("Untitled") : overviewLabel)
          }
          onSearchChange={setSearch}
          onDropdownOpen={() => {
            setSearch("");
            setOpened(true);
          }}
          onDropdownClose={() => setOpened(false)}
          filter={({ options }) =>
            searchTerm
              ? options.filter(
                  (option) =>
                    "value" in option &&
                    (option.value === overview
                      ? overviewLabel
                          .toLocaleLowerCase()
                          .includes(searchTerm.toLocaleLowerCase())
                      : matchIds.has(option.value)),
                )
              : options
          }
          nothingFoundMessage={
            candidates.isError
              ? t("spaceHome.loadFailed")
              : candidates.isFetching || searchTerm !== query
                ? t("page.access.state.loading")
                : t("spaceHome.noCandidates")
          }
          allowDeselect={false}
          onChange={(value) => {
            if (value === overview) form.setValue(null);
            else if (value && pages.has(value))
              form.setValue(pages.get(value)!);
          }}
        />
        {opened && candidates.isError && (
          <Alert color="red" role="alert" mt="xs">
            {t("spaceHome.loadFailed")}
          </Alert>
        )}
        {(form.dirty || form.pending || form.error) && (
          <SettingsSaveBar {...form} onCancel={() => form.reset()} />
        )}
      </form>
    </Paper>
  );
}
