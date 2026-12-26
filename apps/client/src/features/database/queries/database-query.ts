import { useMutation, useQuery, UseQueryResult } from "@tanstack/react-query";
import {
  createDatabase,
  getDatabase,
  getDatabases,
} from "@/features/database/services";
import { IDatabase } from "@/features/database/types/database.types";
import { ICreateDatabasePayload } from "@/features/database/types/database.types";
import { IUpdateDatabasePayload } from "@/features/database/types/database.types";
import {
  convertDatabaseToPage,
  updateDatabase,
} from "@/features/database/services/database-service";
import { queryClient } from "@/lib/query-client";
import { DATABASE_QUERY_KEYS } from "@/features/page/queries/query-keys";
import {
  invalidateDatabaseEntity,
  invalidateDatabaseRowContext,
  invalidatePageEntity,
  invalidateSidebarTree,
} from "@/features/page/queries/cache-invalidation";
import { getDefaultStore } from "jotai";
import { treeDataAtom } from "@/features/page/tree/atoms/tree-data-atom";
import { updateDatabaseTreeNodeMeta } from "@/features/page/tree/utils";

const jotaiStore = getDefaultStore();

function syncDatabaseTreeNode(updatedDatabase: IDatabase) {
  const currentTreeData = jotaiStore.get(treeDataAtom);

  if (currentTreeData.length === 0) {
    return;
  }

  const nextTreeData = updateDatabaseTreeNodeMeta(currentTreeData, {
    id: updatedDatabase.id,
    pageId: updatedDatabase.pageId,
    pageSlugId: updatedDatabase.pageSlugId,
    name: updatedDatabase.name,
    icon: updatedDatabase.icon,
  });

  if (nextTreeData !== currentTreeData) {
    jotaiStore.set(treeDataAtom, nextTreeData);
  }
}

/**
 * Returns the list of databases for the selected space.
 *
 * This hook is used in the Space sidebar to render a dedicated
 * Databases section without interfering with the page tree.
 */
export function useGetDatabasesBySpaceQuery(
  spaceId?: string,
): UseQueryResult<IDatabase[], Error> {
  return useQuery({
    queryKey: DATABASE_QUERY_KEYS.bySpace(spaceId),
    queryFn: () => getDatabases(spaceId as string),
    enabled: Boolean(spaceId),
  });
}

/**
 * Returns a single database by id.
 *
 * This hook is used by the /s/:spaceSlug/db/:databaseSlug route page
 * to load metadata for the selected database.
 */
export function useGetDatabaseQuery(
  databaseId?: string,
): UseQueryResult<IDatabase, Error> {
  return useQuery({
    queryKey: DATABASE_QUERY_KEYS.byId(databaseId),
    queryFn: () => getDatabase(databaseId as string),
    enabled: Boolean(databaseId),
  });
}

export function useCreateDatabaseMutation(spaceId?: string) {
  return useMutation({
    mutationFn: (payload: ICreateDatabasePayload) => createDatabase(payload),
    onSuccess: (database) => {
      const resolvedSpaceId = database.spaceId ?? spaceId;

      invalidateDatabaseEntity(
        { spaceId: resolvedSpaceId },
        { client: queryClient },
      );
      invalidateSidebarTree(
        { spaceId: resolvedSpaceId },
        { client: queryClient },
      );
    },
  });
}

/**
 * Updates database metadata and synchronizes cache.
 *
 * After a successful PATCH, the following queries are invalidated:
 * - detailed record of the current database;
 * - database list for the current space.
 */
export function useUpdateDatabaseMutation(
  spaceId?: string,
  databaseId?: string,
) {
  return useMutation({
    scope: { id: `database-metadata:${databaseId}` },
    mutationFn: (payload: IUpdateDatabasePayload) =>
      updateDatabase(databaseId as string, payload),
    onSuccess: (updatedDatabase, payload) => {
      if (payload.keyPropertyIds !== undefined)
        void invalidateDatabaseRowContext(
          { databaseId },
          { client: queryClient },
        );
      syncDatabaseTreeNode(updatedDatabase);

      if (databaseId) {
        queryClient.setQueryData<IDatabase>(
          DATABASE_QUERY_KEYS.byId(databaseId),
          (previous) =>
            ({
              ...(previous ?? {}),
              ...updatedDatabase,
            }) as IDatabase,
        );
      }

      invalidatePageEntity(
        {
          pageId: updatedDatabase.pageId ?? undefined,
          pageSlugId: updatedDatabase.pageSlugId ?? undefined,
        },
        { client: queryClient },
      );
      invalidateDatabaseEntity(
        { databaseId, spaceId },
        { client: queryClient },
      );
      invalidateSidebarTree({ spaceId }, { client: queryClient });
    },
  });
}

/**
 * Converts the database to a page and synchronously updates the tree/detail cache.
 */
export function useConvertDatabaseToPageMutation(
  spaceId?: string,
  databaseId?: string,
) {
  return useMutation({
    mutationFn: () => convertDatabaseToPage(databaseId as string),
    onSuccess: (page) => {
      invalidateDatabaseEntity(
        { databaseId, spaceId },
        { client: queryClient },
      );
      invalidateSidebarTree({ spaceId }, { client: queryClient });
      invalidateDatabaseRowContext({ databaseId }, { client: queryClient });
      invalidatePageEntity(
        { pageId: page?.id, pageSlugId: page?.slugId },
        { client: queryClient },
      );
    },
  });
}
