import { sql } from 'kysely';

// Keep a UUID filter to one bind parameter, including for large ACLs.
export function anyUuid(ids: readonly string[]) {
  return sql<string>`any(${ids}::uuid[])`;
}

// The caller owns the transaction across all statements.
export function* insertBatches<T>(rows: readonly T[]) {
  const size = 1_000;
  for (let offset = 0; offset < rows.length; offset += size) {
    yield rows.slice(offset, offset + size);
  }
}
