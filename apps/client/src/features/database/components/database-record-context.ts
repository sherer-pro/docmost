import { createContext, type ComponentType } from "react";
import type { DatabaseViewState } from "@docmost/api-contract";

export type RecordScope = {
  databaseId: string;
  viewState: DatabaseViewState;
  viewId?: string;
  groupKey?: string;
  adjacent?: (string | undefined)[];
};

export type RecordDrawerProps = {
  pageId: string | null;
  scope: RecordScope;
  spaceSlug: string;
  isEditable: boolean;
  embedded?: boolean;
  onNavigate: (pageId: string, direction: -1 | 1) => void;
  onClose: () => void;
};

// The editor can embed a table, and a record can contain another editor.
// Bind the implementation at the layout boundary to keep both modules independent.
export const DatabaseRecordContext =
  createContext<ComponentType<RecordDrawerProps> | null>(null);
