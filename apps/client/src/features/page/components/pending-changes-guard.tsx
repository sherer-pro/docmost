import { useEffect } from "react";
import { useBlocker } from "react-router-dom";
import { useTranslation } from "react-i18next";

export function PendingChangesGuard({
  isPending,
}: {
  isPending: () => boolean;
}) {
  const { t } = useTranslation();
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!isPending()) return false;
    // A confirmed rename replaces only the readable prefix of the same slug.
    const documentKey = (path: string) =>
      path.replace(/(\/(?:p|db)\/)[^/]*-([^-\/]+)$/, "$1$2");
    return (
      documentKey(currentLocation.pathname) !==
        documentKey(nextLocation.pathname) ||
      currentLocation.search !== nextLocation.search
    );
  });

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm(t("spaceAdmin.leaveTitle"))) blocker.proceed();
    else blocker.reset();
  }, [blocker, t]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  return null;
}
