import {
  QueryClient,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  UseQueryResult,
} from "@tanstack/react-query";
import {
  IAddSpaceMember,
  IChangeSpaceMemberRole,
  IRemoveSpaceMember,
  ISpace,
  ISpaceMember,
} from "@/features/space/types/space.types";
import {
  addSpaceMember,
  changeMemberRole,
  getSpaceByIdentifier,
  getSpaceBySlug,
  getSpaceMembers,
  getSpaces,
  getSpacePolicyContext,
  removeSpaceMember,
  archiveSpace,
  createSpace,
  updateSpace,
  unarchiveSpace,
  deleteSpace,
  manageSpaceTrash,
} from "@/features/space/services/space-service.ts";
import { notifications } from "@mantine/notifications";
import { IPagination, QueryParams } from "@/lib/types.ts";
import { useTranslation } from "react-i18next";
import { queryClient } from "@/lib/query-client.ts";
import { getRecentChanges } from "@/features/page/services/page-service.ts";
import { useEffect } from "react";
import { validate as isValidUuid } from "uuid";
import { useQueryEmit } from "@/features/websocket/use-query-emit.ts";
import {
  safeQueryRetryDelay,
  shouldRetrySafeQuery,
} from "@/lib/safe-query-retry";

function syncArchivedSpaceQueries(queryClient: QueryClient, space: ISpace) {
  queryClient.setQueryData(["space", space.id], (cachedSpace: ISpace) =>
    cachedSpace ? { ...cachedSpace, ...space } : space,
  );
  queryClient.invalidateQueries({ queryKey: ["space", space.id] });

  if (space.slug) {
    queryClient.setQueryData(["space", space.slug], (cachedSpace: ISpace) =>
      cachedSpace ? { ...cachedSpace, ...space } : space,
    );
    queryClient.invalidateQueries({ queryKey: ["space", space.slug] });
  }

  queryClient.invalidateQueries({
    predicate: (item) =>
      [
        "spaces",
        "recent-changes",
        "page-search",
        "search-tag-facets",
        "search-suggestion",
      ].includes(item.queryKey[0] as string),
  });
}

export function useGetSpacesQuery(
  params?: QueryParams,
): UseQueryResult<IPagination<ISpace>, Error> {
  return useQuery<IPagination<ISpace>, Error>({
    queryKey: ["spaces", params],
    queryFn: () => getSpaces(params),
    placeholderData: keepPreviousData,
    refetchOnMount: true,
    retry: shouldRetrySafeQuery,
    retryDelay: safeQueryRetryDelay,
  });
}

export function useSpacePolicyContextQuery(spaceSlug?: string) {
  return useQuery({
    queryKey: ["space-policy-context", spaceSlug],
    queryFn: () => getSpacePolicyContext(spaceSlug as string),
    enabled: Boolean(spaceSlug),
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function useSpaceQuery(
  spaceIdentifier: string,
): UseQueryResult<ISpace, Error> {
  const query = useQuery({
    queryKey: ["space", spaceIdentifier],
    queryFn: () => getSpaceByIdentifier(spaceIdentifier),
    enabled: !!spaceIdentifier,
  });
  useEffect(() => {
    if (query.data) {
      if (isValidUuid(spaceIdentifier)) {
        queryClient.setQueryData(["space", query.data.slug], query.data);
      } else {
        queryClient.setQueryData(["space", query.data.id], query.data);
      }
    }
  }, [query.data]);

  return query;
}

export const prefetchSpace = (spaceSlug: string, spaceId?: string) => {
  queryClient.prefetchQuery({
    queryKey: ["space", spaceSlug],
    queryFn: () => getSpaceBySlug(spaceSlug),
  });

  if (spaceId) {
    // this endpoint only accepts uuid for now
    queryClient.prefetchQuery({
      queryKey: ["recent-changes", spaceId],
      queryFn: () => getRecentChanges(spaceId),
    });
  }
};

export function useCreateSpaceMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  return useMutation<ISpace, Error, Partial<ISpace>>({
    mutationFn: (data) => createSpace(data),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["spaces"],
      });
      notifications.show({
        id: "space-created",
        position: "top-center",
        message: t("Space created successfully"),
      });
    },
  });
}

export function useGetSpaceBySlugQuery(
  spaceSlug: string,
): UseQueryResult<ISpace, Error> {
  return useQuery({
    queryKey: ["space", spaceSlug],
    queryFn: () => getSpaceBySlug(spaceSlug),
    enabled: !!spaceSlug,
    staleTime: 5 * 60 * 1000,
  });
}

export function useUpdateSpaceMutation({ inlineErrors = false } = {}) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const emit = useQueryEmit();

  return useMutation<ISpace, Error, Partial<ISpace>>({
    mutationFn: (data) => updateSpace(data),
    onSuccess: (data, variables) => {
      notifications.show({
        ...(inlineErrors && {
          id: `space-updated-${data.id}`,
          position: "top-center" as const,
        }),
        message: t("Space updated successfully"),
      });

      const space = queryClient.getQueryData([
        "space",
        variables.spaceId,
      ]) as ISpace;
      if (space) {
        const updatedSpace = { ...space, ...data };
        queryClient.setQueryData(["space", variables.spaceId], updatedSpace);
        queryClient.setQueryData(["space", data.slug], updatedSpace);
      }

      /**
       * Update all lists of database strings after changing settings
       * document fields in space so that the UI of tables/trees does not require
       * manual restart.
       */
      queryClient.invalidateQueries({
        predicate: (item) =>
          item.queryKey[0] === "database" && item.queryKey[2] === "rows",
      });
      queryClient.invalidateQueries({
        queryKey: ["spaces"],
      });

      emit({
        operation: "updateOne",
        spaceId: data.id,
        entity: ["space"],
        id: data.id,
        payload: data,
      });
    },
    onError: (error) => {
      if (inlineErrors) return;
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}

export function useArchiveSpaceMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const emit = useQueryEmit();

  return useMutation<ISpace, Error, string>({
    mutationFn: (spaceId) => archiveSpace(spaceId),
    onSuccess: (data) => {
      notifications.show({ message: t("Space archived successfully") });
      syncArchivedSpaceQueries(queryClient, data);

      emit({
        operation: "updateOne",
        spaceId: data.id,
        entity: ["space"],
        id: data.id,
        payload: data,
      });
    },
    onError: (error) => {
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}

export function useUnarchiveSpaceMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const emit = useQueryEmit();

  return useMutation<ISpace, Error, string>({
    mutationFn: (spaceId) => unarchiveSpace(spaceId),
    onSuccess: (data) => {
      notifications.show({ message: t("Space unarchived successfully") });
      syncArchivedSpaceQueries(queryClient, data);

      emit({
        operation: "updateOne",
        spaceId: data.id,
        entity: ["space"],
        id: data.id,
        payload: data,
      });
    },
    onError: (error) => {
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}

export function useDeleteSpaceMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  return useMutation({
    mutationFn: (data: Partial<ISpace>) => deleteSpace(data.id),
    onSuccess: (data, variables) => {
      notifications.show({ message: t("spaceAdmin.trash.moved") });

      if (variables.slug) {
        queryClient.removeQueries({
          queryKey: ["space", variables.slug],
          exact: true,
        });
      }

      // Remove space-specific queries
      if (variables.id) {
        queryClient.removeQueries({
          queryKey: ["space", variables.id],
          exact: true,
        });

        // Invalidate recent changes
        queryClient.invalidateQueries({
          queryKey: ["recent-changes"],
        });

        queryClient.invalidateQueries({
          queryKey: ["recent-changes", variables.id],
        });
      }

      // Update spaces list cache
      /* const spaces = queryClient.getQueryData(["spaces"]) as any;
      if (spaces) {
        spaces.items = spaces.items?.filter(
          (space: ISpace) => space.id !== variables.id,
        );
        queryClient.setQueryData(["spaces"], spaces);
      }*/

      // Invalidate all spaces queries to refresh lists
      queryClient.invalidateQueries({
        predicate: (item) => ["spaces"].includes(item.queryKey[0] as string),
      });
    },
    onError: (error) => {
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}

export function useSpaceTrashActionMutation(action: "restore" | "purge") {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  return useMutation({
    mutationFn: ({ id, deletedAt }: { id: string; deletedAt: string }) =>
      manageSpaceTrash(action, id, deletedAt),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["spaces"] }),
        queryClient.invalidateQueries({ queryKey: ["recent-changes"] }),
      ]);
      notifications.show({
        message: t(action === "restore" ? "spaceAdmin.trash.restored" : "spaceAdmin.trash.purged"),
      });
    },
    onError: (error) => {
      notifications.show({
        message: error["response"]?.data?.message ?? t("spaceAdmin.trash.actionFailed"),
        color: "red",
      });
      void queryClient.invalidateQueries({ queryKey: ["spaces", "administration"] });
    },
  });
}

export function useSpaceMembersQuery(
  spaceId: string,
  params?: QueryParams,
): UseQueryResult<IPagination<ISpaceMember>, Error> {
  return useQuery({
    queryKey: ["spaceMembers", spaceId, params],
    queryFn: () => getSpaceMembers(spaceId, params),
    enabled: !!spaceId,
    placeholderData: keepPreviousData,
  });
}

export function useAddSpaceMemberMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  return useMutation<void, Error, IAddSpaceMember>({
    mutationFn: (data) => addSpaceMember(data),
    onSuccess: (data, variables) => {
      notifications.show({ message: t("Members added successfully") });
      queryClient.invalidateQueries({
        queryKey: ["spaceMembers", variables.spaceId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["spaceMemberUsers", variables.spaceId],
      });
      void queryClient.invalidateQueries({ queryKey: ["spaces"] });
    },
    onError: (error) => {
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}

export function useRemoveSpaceMemberMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  return useMutation<void, Error, IRemoveSpaceMember>({
    mutationFn: (data) => removeSpaceMember(data),
    onSuccess: (data, variables) => {
      notifications.show({ message: t("Member removed successfully") });
      queryClient.invalidateQueries({
        queryKey: ["spaceMembers", variables.spaceId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["spaceMemberUsers", variables.spaceId],
      });
      void queryClient.invalidateQueries({ queryKey: ["spaces"] });
    },
    onError: (error) => {
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}

export function useChangeSpaceMemberRoleMutation() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  return useMutation<void, Error, IChangeSpaceMemberRole>({
    mutationFn: (data) => changeMemberRole(data),
    onSuccess: (data, variables) => {
      notifications.show({ message: t("Member role updated successfully") });
      // due to pagination levels, change in cache instead
      queryClient.refetchQueries({
        queryKey: ["spaceMembers", variables.spaceId],
      });
      void queryClient.invalidateQueries({ queryKey: ["spaces"] });
    },
    onError: (error) => {
      const errorMessage = error["response"]?.data?.message;
      notifications.show({ message: errorMessage, color: "red" });
    },
  });
}
