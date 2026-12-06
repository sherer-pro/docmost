import api from "@/lib/api-client";

export interface SpacePageLink {
  id: string;
  slugId: string;
  title: string | null;
}

export const spaceHomeKey = (spaceId?: string, userId?: string) =>
  ["space-home", spaceId, userId] as const;

export async function getSpaceHome(spaceId: string, signal?: AbortSignal) {
  const { data } = await api.get<{ page: SpacePageLink | null }>(
    `/spaces/${spaceId}/home`,
    { signal },
  );
  return data;
}

export async function getSpaceHomeCandidates(
  spaceId: string,
  query: string,
  signal: AbortSignal,
) {
  const { data } = await api.get<SpacePageLink[]>(
    `/spaces/${spaceId}/home/candidates`,
    { params: { query }, signal },
  );
  return data;
}

export async function setSpaceHome(spaceId: string, pageId: string | null) {
  const { data } = await api.patch<{ page: SpacePageLink | null }>(
    `/spaces/${spaceId}/home`,
    { pageId },
  );
  return data;
}
