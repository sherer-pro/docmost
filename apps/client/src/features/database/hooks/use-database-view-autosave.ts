import { useEffect, useRef, useState } from "react";
import type { IDatabaseView } from "../types/database.types";
import { getDatabaseViews } from "../services/database-service";

export function useDatabaseViewAutosave({
  view,
  draft,
  enabled,
  save,
  apply,
  manual = false,
  storageKey,
}: {
  view?: IDatabaseView;
  draft: { name: string; config: unknown };
  enabled: boolean;
  manual?: boolean;
  storageKey?: string;
  save: (payload: {
    viewId: string;
    payload: { name: string; config: unknown; expectedRevision?: number };
  }) => Promise<IDatabaseView>;
  apply: (view: IDatabaseView) => { name: string; config: unknown };
}) {
  const [status, setStatus] = useState<
    "idle" | "saving" | "saved" | "error" | "conflict"
  >("idle");
  const applied = useRef<{
    id: string;
    revision: number;
    signature: string;
  } | null>(null);
  const mounted = useRef(true);
  const activeViewId = useRef(view?.id);
  activeViewId.current = view?.id;
  const signature = JSON.stringify(draft);
  const inFlight = useRef(new Set<string>());
  const hydrating = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!view) {
      applied.current = null;
      setStatus("idle");
      return;
    }
    if (applied.current?.id !== view.id) {
      const initialized = apply(view);
      applied.current = {
        id: view.id,
        revision: view.revision ?? 1,
        signature: JSON.stringify(initialized),
      };
      setStatus(inFlight.current.has(view.id) ? "saving" : "idle");
      hydrating.current = true;
      if (manual && storageKey) {
        try {
          const local = JSON.parse(
            localStorage.getItem(`${storageKey}:${view.id}`) ?? "null",
          );
          if (local) {
            if (JSON.stringify(local.draft) === JSON.stringify(initialized))
              localStorage.removeItem(`${storageKey}:${view.id}`);
            else {
              apply({
                ...view,
                ...local.draft,
                type: local.draft.config?.kanban ? "kanban" : "table",
              });
              if (local.revision !== view.revision) setStatus("conflict");
            }
          }
        } catch {
          /* Unavailable or outdated local drafts do not prevent reading. */
        }
      }
    }
  }, [view?.id]);
  useEffect(() => {
    if (
      !view ||
      !applied.current ||
      inFlight.current.has(view.id) ||
      applied.current.id !== view.id ||
      applied.current.revision === view.revision
    )
      return;
    if (signature === applied.current.signature) {
      const initialized = apply(view);
      applied.current = {
        id: view.id,
        revision: view.revision ?? 1,
        signature: JSON.stringify(initialized),
      };
    } else setStatus("conflict");
  }, [view?.revision]);
  useEffect(() => {
    if (!manual || !storageKey || !view || applied.current?.id !== view.id)
      return;
    if (hydrating.current) {
      hydrating.current = false;
      return;
    }
    try {
      const local = JSON.parse(
        localStorage.getItem(`${storageKey}:${view.id}`) ?? "null",
      );
      if (signature === applied.current.signature) {
        if (!local || JSON.stringify(local.draft) === signature)
          localStorage.removeItem(`${storageKey}:${view.id}`);
      } else {
        localStorage.setItem(
          `${storageKey}:${view.id}`,
          JSON.stringify({
            revision: local?.revision ?? applied.current.revision,
            draft,
          }),
        );
      }
    } catch {
      /* Storage quotas must not discard the in-memory draft. */
    }
  }, [signature, view?.id, storageKey, manual]);
  const nameValid = Boolean(draft.name.trim());
  const persist = async (overwrite = false) => {
    if (
      !enabled ||
      !view ||
      activeViewId.current !== view.id ||
      applied.current?.id !== view.id ||
      !nameValid ||
      inFlight.current.has(view.id) ||
      (!overwrite && signature === applied.current.signature)
    )
      return;

    // Bind the write to this render, including while an overwrite reads its revision.
    const snapshot = structuredClone(draft);
    let expectedRevision = applied.current.revision;
    const isCurrent = () => mounted.current && activeViewId.current === view.id;
    inFlight.current.add(view.id);
    setStatus("saving");
    try {
      if (overwrite) {
        const remote = (await getDatabaseViews(view.databaseId)).find(
          (item) => item.id === view.id,
        );
        if (!isCurrent()) return;
        if (!remote) {
          setStatus("conflict");
          return;
        }
        expectedRevision = remote.revision ?? 1;
      }
      const updated = await save({
        viewId: view.id,
        payload: { ...snapshot, expectedRevision },
      });
      if (manual && storageKey) {
        try {
          const key = `${storageKey}:${view.id}`;
          const local = JSON.parse(localStorage.getItem(key) ?? "null");
          if (local && JSON.stringify(local.draft) === signature)
            localStorage.removeItem(key);
        } catch {
          /* Browser storage failure does not undo a successful server save. */
        }
      }
      if (!isCurrent()) return;
      applied.current = {
        id: updated.id,
        revision: updated.revision ?? 1,
        signature,
      };
      setStatus("saved");
    } catch (error) {
      if (isCurrent())
        setStatus(
          (error as any)?.response?.status === 409 ? "conflict" : "error",
        );
    } finally {
      inFlight.current.delete(view.id);
    }
  };
  useEffect(() => {
    if (manual || !enabled || !view || !["idle", "saved"].includes(status))
      return;
    const timer = setTimeout(() => void persist(), 500);
    return () => clearTimeout(timer);
  }, [view?.id, signature, enabled, status, manual]);
  return {
    nameValid,
    status:
      manual &&
      applied.current &&
      signature !== applied.current.signature &&
      ["idle", "saved"].includes(status)
        ? "dirty"
        : status,
    save: () => {
      if (status !== "conflict" && status !== "error") void persist();
    },
    retry: () => void persist(),
    reload: async () => {
      if (!view) return;
      try {
        const remote = (await getDatabaseViews(view.databaseId)).find(
          (item) => item.id === view.id,
        );
        if (!remote || !mounted.current || activeViewId.current !== view.id)
          return;
        if (storageKey) localStorage.removeItem(`${storageKey}:${view.id}`);
        const initialized = apply(remote);
        applied.current = {
          id: remote.id,
          revision: remote.revision ?? 1,
          signature: JSON.stringify(initialized),
        };
        setStatus("idle");
      } catch {
        if (mounted.current && activeViewId.current === view.id)
          setStatus("error");
      }
    },
    overwrite: () => persist(true),
  };
}
