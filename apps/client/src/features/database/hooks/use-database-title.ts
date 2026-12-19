import { useCallback, useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "@mantine/hooks";
import { useUpdateDatabaseMutation } from "../queries/database-query";
import type { IDatabase } from "../types/database.types";

type Status = "idle" | "dirty" | "saving" | "saved" | "error";

// The owner is keyed by database ID. React Query also serializes metadata
// writes from the tree and from subsequent mounts of this database.
export function useDatabaseTitle(
  database: IDatabase | undefined,
  onSaved: (database: IDatabase) => void,
) {
  const name = database?.name ?? "";
  const { mutateAsync } = useUpdateDatabaseMutation(
    database?.spaceId,
    database?.id,
  );
  const [draft, setDraft] = useState<string>();
  const [status, setStatus] = useState<Status>("idle");
  const latest = useRef<string | undefined>(undefined);
  const sending = useRef(false);
  const mounted = useRef(true);
  const confirmed = useRef<string | undefined>(name);
  const saved = useRef(onSaved);
  saved.current = onSaved;

  useEffect(() => {
    if (latest.current === undefined && !sending.current)
      confirmed.current = name;
  }, [name]);

  const flush = useCallback(async () => {
    if (
      !mounted.current ||
      !database?.id ||
      sending.current ||
      latest.current === undefined
    )
      return;
    sending.current = true;
    try {
      while (mounted.current && latest.current !== undefined) {
        const next = latest.current.trim();
        if (!next) {
          setStatus("error");
          return;
        }
        if (next === confirmed.current?.trim()) {
          latest.current = undefined;
          setDraft(undefined);
          setStatus("idle");
          return;
        }
        setStatus("saving");
        try {
          const updated = await mutateAsync({ name: next });
          confirmed.current = updated.name;
          if (latest.current.trim() !== next) continue;
          latest.current = undefined;
          if (mounted.current) {
            setDraft(undefined);
            setStatus("saved");
            saved.current(updated);
          }
        } catch {
          // A lost response can mean the server applied the write. Even
          // reverting to the old value must then send a new request.
          confirmed.current = undefined;
          if (latest.current?.trim() !== next) continue;
          if (mounted.current) setStatus("error");
          return;
        }
      }
    } finally {
      sending.current = false;
    }
  }, [database?.id, mutateAsync]);
  const schedule = useDebouncedCallback(flush, 500);
  const save = useCallback(() => {
    schedule.cancel();
    void flush();
  }, [flush, schedule]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      schedule.cancel();
    };
  }, [schedule]);

  const change = useCallback(
    (value: string) => {
      latest.current = value;
      setDraft(value);
      setStatus("dirty");
      if (!sending.current) schedule();
    },
    [schedule],
  );

  return {
    isPending: () => latest.current !== undefined,
    value: draft ?? name,
    pending: draft !== undefined,
    status,
    change,
    save,
  };
}
