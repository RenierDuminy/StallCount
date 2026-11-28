import { supabase } from "./supabaseClient";
import { hasUnreadableColumns, listTableColumns, pickRecencyColumn } from "./schemaService";
import { fromSupabaseError } from "../utils/errorMessages";

export type AuditLogEntry = {
  id: number;
  table_name: string;
  record_id: string | null;
  action: "INSERT" | "UPDATE" | "DELETE";
  change_data: Record<string, unknown> | null;
  created_at: string;
  actor: {
    id: string | null;
    full_name: string | null;
    email: string | null;
  } | null;
};

export type TableQueryOptions = {
  limit?: number;
  orderBy?: string | null;
  ascending?: boolean;
  filter?: { column: string; value: string };
};

export async function getRecentAuditLogs(limit = 20): Promise<AuditLogEntry[]> {
  const { data, error } = await supabase
    .from("audit_log")
    .select(
      `
        id,
        table_name,
        record_id,
        action,
        change_data,
        created_at,
        actor:profiles!audit_log_actor_id_fkey(id, full_name, email)
      `
    )
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    throw fromSupabaseError(error, "Failed to load audit log entries");
  }

  return (data ?? []) as AuditLogEntry[];
}

// "*" unless the table has columns the API roles may not read; asking for
// one of those fails the whole request, so list the readable ones instead.
function readableSelect(tableName: string): string {
  if (!hasUnreadableColumns(tableName)) return "*";
  const columns = listTableColumns(tableName);
  return columns.length ? columns.join(", ") : "*";
}

export function getBaseTableName(tableName: string): string {
  return tableName.includes(".") ? tableName.split(".")[1] : tableName;
}

export async function queryTableRows(
  tableName: string,
  options: TableQueryOptions = {},
): Promise<Record<string, unknown>[]> {
  const recencyColumn = options.orderBy ?? pickRecencyColumn(tableName);
  const columns = listTableColumns(tableName);
  const baseName = getBaseTableName(tableName);
  const limit = options.limit ?? 50;
  const shouldOrder = !!(recencyColumn && columns.includes(recencyColumn));

  const buildQuery = (withOrdering: boolean) => {
    let query = supabase.from(baseName).select(readableSelect(tableName)).limit(limit);

    if (
      withOrdering &&
      shouldOrder &&
      recencyColumn
    ) {
      query = query.order(recencyColumn, { ascending: options.ascending ?? false, nullsFirst: false });
    }

    if (options.filter?.column && options.filter.value !== undefined && options.filter.value !== "") {
      if (columns.includes(options.filter.column)) {
        query = query.ilike(options.filter.column, `%${options.filter.value}%`);
      }
    }

    return query;
  };

  let { data, error } = await buildQuery(true);

  if (error && shouldOrder) {
    // Retry without ordering if the chosen column is missing or blocked.
    ({ data, error } = await buildQuery(false));
  }

  if (error) {
    throw fromSupabaseError(error, `Failed to load rows from ${tableName}`);
  }

  return (data ?? []) as Record<string, unknown>[];
}

export async function getRecentTableRows(tableName: string, limit = 20): Promise<Record<string, unknown>[]> {
  return queryTableRows(tableName, { limit });
}

export async function insertTableRow(
  tableName: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase
    .from(getBaseTableName(tableName))
    .insert(payload)
    .select(readableSelect(tableName))
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, `Failed to insert row into ${tableName}`);
  }

  return (data as Record<string, unknown>) ?? null;
}

export async function updateTableRow(
  tableName: string,
  primaryKey: string,
  recordId: string | number,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (!primaryKey) {
    throw new Error("Primary key column is required to update a row.");
  }

  const { data, error } = await supabase
    .from(getBaseTableName(tableName))
    .update(payload)
    .eq(primaryKey, recordId)
    .select(readableSelect(tableName))
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, `Failed to update row in ${tableName}`);
  }

  return (data as Record<string, unknown>) ?? null;
}

export async function queryTableRowsExact(
  tableName: string,
  options: { column: string; value: string | number; limit?: number },
): Promise<{ rows: Record<string, unknown>[]; count: number | null }> {
  if (!options.column) {
    throw new Error("Column is required to query rows.");
  }
  const columns = listTableColumns(tableName);
  if (columns.length && !columns.includes(options.column)) {
    throw new Error(`Column "${options.column}" not found on ${tableName}.`);
  }

  const { data, error, count } = await supabase
    .from(getBaseTableName(tableName))
    .select(readableSelect(tableName), { count: "exact" })
    .eq(options.column, options.value)
    .limit(options.limit ?? 200);

  if (error) {
    throw fromSupabaseError(error, `Failed to load rows from ${tableName}`);
  }

  return { rows: (data ?? []) as Record<string, unknown>[], count };
}

export async function queryTableRowsByFilters(
  tableName: string,
  filters: { column: string; value: string | number }[],
  options: { limit?: number } = {},
): Promise<{ rows: Record<string, unknown>[]; count: number | null }> {
  const columns = listTableColumns(tableName);
  const validFilters = (filters || []).filter((filter) => filter.column);
  if (!validFilters.length) {
    throw new Error("At least one filter is required to query rows.");
  }
  validFilters.forEach((filter) => {
    if (columns.length && !columns.includes(filter.column)) {
      throw new Error(`Column "${filter.column}" not found on ${tableName}.`);
    }
  });

  let query = supabase
    .from(getBaseTableName(tableName))
    .select(readableSelect(tableName), { count: "exact" })
    .limit(options.limit ?? 200);

  validFilters.forEach((filter) => {
    query = query.eq(filter.column, filter.value);
  });

  const { data, error, count } = await query;
  if (error) {
    throw fromSupabaseError(error, `Failed to load rows from ${tableName}`);
  }

  return { rows: (data ?? []) as Record<string, unknown>[], count };
}

export async function deleteTableRow(
  tableName: string,
  primaryKey: string,
  recordId: string | number,
): Promise<Record<string, unknown> | null> {
  if (!primaryKey) {
    throw new Error("Primary key column is required to delete a row.");
  }

  const { data, error } = await supabase
    .from(getBaseTableName(tableName))
    .delete()
    .eq(primaryKey, recordId)
    .select(readableSelect(tableName))
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, `Failed to delete row from ${tableName}`);
  }

  return (data as Record<string, unknown>) ?? null;
}

export async function deleteTableRowByFilters(
  tableName: string,
  filters: { column: string; value: string | number }[],
): Promise<Record<string, unknown>[]> {
  const columns = listTableColumns(tableName);
  const validFilters = (filters || []).filter((filter) => filter.column);
  if (!validFilters.length) {
    throw new Error("At least one filter is required to delete rows.");
  }
  validFilters.forEach((filter) => {
    if (columns.length && !columns.includes(filter.column)) {
      throw new Error(`Column "${filter.column}" not found on ${tableName}.`);
    }
  });

  let query = supabase.from(getBaseTableName(tableName)).delete();
  validFilters.forEach((filter) => {
    query = query.eq(filter.column, filter.value);
  });

  const { data, error } = await query.select(readableSelect(tableName));
  if (error) {
    throw fromSupabaseError(error, `Failed to delete rows from ${tableName}`);
  }

  return (data ?? []) as Record<string, unknown>[];
}

export async function updateTableRowByFilters(
  tableName: string,
  filters: { column: string; value: string | number }[],
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const columns = listTableColumns(tableName);
  const validFilters = (filters || []).filter((filter) => filter.column);
  if (!validFilters.length) {
    throw new Error("At least one key column is required to update a row.");
  }
  validFilters.forEach((filter) => {
    if (columns.length && !columns.includes(filter.column)) {
      throw new Error(`Column "${filter.column}" not found on ${tableName}.`);
    }
  });

  let query = supabase.from(getBaseTableName(tableName)).update(payload);
  validFilters.forEach((filter) => {
    query = query.eq(filter.column, filter.value);
  });

  const { data, error } = await query.select(readableSelect(tableName)).maybeSingle();
  if (error) {
    throw fromSupabaseError(error, `Failed to update row in ${tableName}`);
  }

  return (data as Record<string, unknown>) ?? null;
}

// ---- System admin (/admin/system) -------------------------------------------
// Strict reads and writes for the direct table editor. Each write must touch
// exactly one row, found by its full primary key. An RLS-refused UPDATE or
// DELETE returns success with zero rows, so every write selects its rows back
// and treats anything other than one row as a failure.

export type KeyFilter = { column: string; value: unknown };

export type BrowseFilter = {
  column: string;
  op: "contains" | "eq" | "is_null" | "not_null";
  value?: string;
};

export type BrowseOptions = {
  offset?: number;
  limit?: number;
  orderBy?: string | null;
  ascending?: boolean;
  /** Extra order columns (ascending), so pages stay stable. */
  tieBreakers?: string[];
  filter?: BrowseFilter | null;
};

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function assertKeyFilters(tableName: string, filters: KeyFilter[]) {
  if (!filters.length) {
    throw new Error(`No primary key is known for ${tableName}, so rows cannot be written here.`);
  }
  const missing = filters.filter((f) => f.value === null || f.value === undefined || f.value === "");
  if (missing.length) {
    throw new Error(`The row has no value for key column ${missing.map((f) => f.column).join(", ")}.`);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyKeyFilters(query: any, filters: KeyFilter[]) {
  let next = query;
  filters.forEach((f) => {
    next = next.eq(f.column, f.value);
  });
  return next;
}

export async function browseTableRows(
  tableName: string,
  options: BrowseOptions = {},
): Promise<{ rows: Record<string, unknown>[]; count: number | null }> {
  const columns = listTableColumns(tableName);
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.max(1, options.limit ?? 50);

  let query = supabase
    .from(getBaseTableName(tableName))
    .select(readableSelect(tableName), { count: "exact" })
    .range(offset, offset + limit - 1);

  const filter = options.filter;
  if (filter?.column && columns.includes(filter.column)) {
    if (filter.op === "is_null") query = query.is(filter.column, null);
    else if (filter.op === "not_null") query = query.not(filter.column, "is", null);
    else if (filter.value !== undefined && filter.value !== "") {
      query =
        filter.op === "contains"
          ? query.ilike(filter.column, `%${escapeLikePattern(filter.value)}%`)
          : query.eq(filter.column, filter.value);
    }
  }

  const orderColumns = [
    ...(options.orderBy && columns.includes(options.orderBy) ? [options.orderBy] : []),
  ];
  if (orderColumns.length) {
    query = query.order(orderColumns[0], { ascending: options.ascending ?? false, nullsFirst: false });
  }
  (options.tieBreakers ?? [])
    .filter((col) => columns.includes(col) && !orderColumns.includes(col))
    .forEach((col) => {
      query = query.order(col, { ascending: true });
    });

  const { data, error, count } = await query;
  if (error) {
    throw fromSupabaseError(error, `Failed to load rows from ${tableName}`);
  }
  return { rows: (data ?? []) as unknown as Record<string, unknown>[], count: count ?? null };
}

export async function countRowsByFilters(tableName: string, filters: KeyFilter[]): Promise<number> {
  if (!filters.length) return 0;
  const query = applyKeyFilters(
    supabase
      .from(getBaseTableName(tableName))
      .select(readableSelect(tableName), { count: "exact", head: true }),
    filters,
  );
  const { error, count } = await query;
  if (error) {
    throw fromSupabaseError(error, `Failed to count rows in ${tableName}`);
  }
  return count ?? 0;
}

/** The current row for a full primary key, or null when it no longer exists. */
export async function fetchRowByKey(
  tableName: string,
  keyFilters: KeyFilter[],
): Promise<Record<string, unknown> | null> {
  assertKeyFilters(tableName, keyFilters);
  const { data, error } = await applyKeyFilters(
    supabase.from(getBaseTableName(tableName)).select(readableSelect(tableName)),
    keyFilters,
  ).limit(2);
  if (error) {
    throw fromSupabaseError(error, `Failed to load the row from ${tableName}`);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  if (rows.length > 1) {
    throw new Error(`More than one row in ${tableName} matches that key.`);
  }
  return rows[0] ?? null;
}

export async function insertRowStrict(
  tableName: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from(getBaseTableName(tableName))
    .insert(payload)
    .select(readableSelect(tableName));
  if (error) {
    throw fromSupabaseError(error, `Failed to insert a row into ${tableName}`);
  }
  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  if (rows.length !== 1) {
    throw new Error(
      `The insert into ${tableName} returned ${rows.length} rows instead of 1. ` +
        "It may have been saved but cannot be read back; check the table before trying again.",
    );
  }
  return rows[0];
}

export async function updateRowStrict(
  tableName: string,
  keyFilters: KeyFilter[],
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  assertKeyFilters(tableName, keyFilters);
  if (!Object.keys(payload).length) {
    throw new Error("Nothing has changed.");
  }
  const matching = await countRowsByFilters(tableName, keyFilters);
  if (matching !== 1) {
    throw new Error(
      matching === 0
        ? "The row no longer exists. Nothing was changed."
        : `The key matches ${matching} rows. Nothing was changed.`,
    );
  }
  const { data, error } = await applyKeyFilters(
    supabase.from(getBaseTableName(tableName)).update(payload),
    keyFilters,
  ).select(readableSelect(tableName));
  if (error) {
    throw fromSupabaseError(error, `Failed to update the row in ${tableName}`);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  if (rows.length !== 1) {
    throw new Error(
      rows.length === 0
        ? "The database refused the update (no row was changed). Row-level security may not allow it."
        : `The update changed ${rows.length} rows instead of 1.`,
    );
  }
  return rows[0];
}

export async function deleteRowStrict(
  tableName: string,
  keyFilters: KeyFilter[],
): Promise<Record<string, unknown>> {
  assertKeyFilters(tableName, keyFilters);
  const matching = await countRowsByFilters(tableName, keyFilters);
  if (matching !== 1) {
    throw new Error(
      matching === 0
        ? "The row no longer exists."
        : `The key matches ${matching} rows. Nothing was deleted.`,
    );
  }
  const { data, error } = await applyKeyFilters(
    supabase.from(getBaseTableName(tableName)).delete(),
    keyFilters,
  ).select(readableSelect(tableName));
  if (error) {
    throw fromSupabaseError(error, `Failed to delete the row from ${tableName}`);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  if (rows.length !== 1) {
    throw new Error(
      rows.length === 0
        ? "The database refused the delete (no row was removed). Row-level security may not allow it."
        : `The delete removed ${rows.length} rows instead of 1.`,
    );
  }
  return rows[0];
}
