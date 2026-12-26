import { useStore } from "jotai";
import { userAtom } from "@/features/user/atoms/current-user-atom";
import { PageEditMode } from "@/features/user/types/user.types";
import { buildPageEditModeByPageId } from "@/features/user/utils/page-edit-mode";

// The server records this preference during creation. Mirror it before navigating
// so the first render uses the same mode as a subsequent page load.
export function useCreatedPageEditMode() {
  const store = useStore();
  return (pageId: string) => {
    const user = store.get(userAtom);
    if (!user) return;
    const preferences = user.settings?.preferences;
    store.set(userAtom, {
      ...user,
      settings: {
        ...user.settings,
        preferences: {
          ...preferences,
          pageEditModeByPageId: buildPageEditModeByPageId(
            preferences?.pageEditModeByPageId,
            pageId,
            PageEditMode.Edit,
          ),
        },
      },
    });
  };
}
