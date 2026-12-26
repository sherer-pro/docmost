import type { PageAiRole } from "@docmost/api-contract";

export interface IDatabaseRowCustomFields {
  status?: string | null;
  assigneeId?: string | null;
  stakeholderIds?: string[];
  aiRole: PageAiRole;
}

/**
 * Short page info related to a database row.
 */
export interface IDatabaseRowPage {
  id: string;
  slugId?: string;
  title: string | null;
  icon?: string | null;
  parentPageId?: string | null;
  position?: string | null;
  /**
   * Custom page document fields.
   *
   * Source: page.settings on the backend (similar to the page API),
   * while assignee/stakeholders may be omitted from the response
   * if corresponding fields are disabled in space settings.
   */
  customFields?: IDatabaseRowCustomFields;
}

/**
 * Value of a specific cell (pageId + propertyId pair).
 */
export interface IDatabaseCellValue {
  revision?: number;
  id: string;
  pageId: string;
  propertyId: string;
  value: unknown;
}

/**
 * Extended row model for the table view.
 *
 * The backend may return only base row fields,
 * so some fields are optional and are carefully
 * handled on the client.
 */
export interface IDatabaseRowWithCells {
  viewPosition?: string;
  pagePosition?: string;
  canWrite?: boolean;
  id: string;
  pageId: string;
  page?: IDatabaseRowPage;
  pageTitle?: string;
  cells?: IDatabaseCellValue[];
}

/**
 * Single filter state in the UI.
 */
export interface IDatabaseFilterCondition {
  propertyId: string;
  operator: "contains" | "equals" | "not_equals";
  value: string;
}

/**
 * Single-field sorting state.
 */
export interface IDatabaseSortState {
  propertyId: string;
  direction: "asc" | "desc";
}

export type IDatabaseRowsSortField = "position" | "title";

export type IDatabaseRowsSortDirection = "asc" | "desc";

export interface IDatabaseRowsQueryParams {
  neighborOf?: string;
  neighborDirection?: "previous" | "next";
  viewId?: string;
  viewState?: string;
  groupKey?: string;
  limit?: number;
  /**
   * Opaque keyset cursor from backend pagination.
   *
   * During transition, backend also accepts legacy position cursor.
   */
  cursor?: string | null;
  /**
   * Built-in row sorting (position/title). Ignored when sortPropertyId is set.
   */
  sortField?: IDatabaseRowsSortField;
  sortDirection?: IDatabaseRowsSortDirection;
  /**
   * Property-based sorting mode for table columns.
   */
  sortPropertyId?: string;
  filters?: string;
}

export interface IDatabaseRowsPage {
  items: IDatabaseRowWithCells[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface IDatabaseRowContext {
  database: {
    keyPropertyIds?: string[] | null;
    id: string;
    name: string;
  };
  row: {
    pageId: string;
    databaseId: string;
  };
  properties: Array<{
    id: string;
    name: string;
    type: string;
    position?: number;
  }>;
  cells: IDatabaseCellValue[];
}
