import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { userAtom } from "@/features/user/atoms/current-user-atom";
import { getSpaceHome, spaceHomeKey } from "../services/space-home-service";

export function useSpaceHome(spaceId?: string) {
  const user = useAtomValue(userAtom);
  return useQuery({
    queryKey: spaceHomeKey(spaceId, user?.id),
    queryFn: ({ signal }) => getSpaceHome(spaceId!, signal),
    enabled: !!spaceId && !!user?.id,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
}
