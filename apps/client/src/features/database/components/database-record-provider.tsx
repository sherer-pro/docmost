import { lazy, type PropsWithChildren } from "react";
import { DatabaseRecordContext } from "./database-record-context";

const DatabaseRecordDrawer = lazy(() =>
  import("./database-record-drawer").then((module) => ({
    default: module.DatabaseRecordDrawer,
  })),
);

export function DatabaseRecordProvider({ children }: PropsWithChildren) {
  return (
    <DatabaseRecordContext.Provider value={DatabaseRecordDrawer}>
      {children}
    </DatabaseRecordContext.Provider>
  );
}
