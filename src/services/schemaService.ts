import schemaSql from "../../docs/SQL_structure.txt?raw";

const TABLE_REGEX = /CREATE\s+TABLE\s+([^\s(]+)\s*\(/gi;
const TABLE_BLOCK_REGEX = /CREATE\s+TABLE\s+([^\s(]+)\s*\(([\s\S]*?)\);/gi;
const SCHEMA_PREFIX = "public.";

type TableColumnsMap = Record<string, string[]>;
type TablePrimaryKeyMap = Record<string, string[]>;

type ForeignKeyRelation = {
  table: string;
  columns: string[];
  referencesTable: string;
  referencesColumns: string[];
  onDelete: string | null;
  constraint: string | null;
};

function normalizeTableName(rawName: string): string {
  const cleaned = rawName.replace(/\"/g, "");
  return cleaned.includes(".") ? cleaned : `${SCHEMA_PREFIX}${cleaned}`;
}

function parseSchemaTables(schema: string): { tables: string[]; columns: TableColumnsMap } {
  TABLE_REGEX.lastIndex = 0;
  TABLE_BLOCK_REGEX.lastIndex = 0;
  const seen = new Set<string>();
  const tables: string[] = [];
  const columns: TableColumnsMap = {};
  let match;

  while ((match = TABLE_REGEX.exec(schema)) !== null) {
    const normalized = normalizeTableName(match[1]);

    if (!seen.has(normalized)) {
      seen.add(normalized);
      tables.push(normalized);
    }
  }

  let blockMatch;
  while ((blockMatch = TABLE_BLOCK_REGEX.exec(schema)) !== null) {
    const normalized = normalizeTableName(blockMatch[1]);
    const body = blockMatch[2];
    const columnNames: string[] = [];

    body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .forEach((line) => {
        if (!line || line.startsWith("CONSTRAINT") || line.startsWith("--")) return;
        const normalizedLine = line.replace(/,$/, "");
        const columnMatch = /^"?(?<name>[A-Za-z0-9_\.]+)"?\s/.exec(normalizedLine);
        if (!columnMatch?.groups?.name) return;
        const columnName = columnMatch.groups.name;
        if (!columnNames.includes(columnName)) {
          columnNames.push(columnName);
        }
      });

    columns[normalized] = columnNames;
  }

  return { tables, columns };
}

const PARSED_SCHEMA = parseSchemaTables(schemaSql);
const SCHEMA_TABLES = PARSED_SCHEMA.tables;
const SCHEMA_COLUMNS = PARSED_SCHEMA.columns;

function parseSchemaPrimaryKeys(schema: string): TablePrimaryKeyMap {
  TABLE_BLOCK_REGEX.lastIndex = 0;
  const primaryKeys: TablePrimaryKeyMap = {};
  let blockMatch;

  while ((blockMatch = TABLE_BLOCK_REGEX.exec(schema)) !== null) {
    const tableName = normalizeTableName(blockMatch[1]);
    const body = blockMatch[2];
    const pkCols: string[] = [];

    const blockPkMatch = /PRIMARY KEY\s*\(([^)]+)\)/i.exec(body);
    if (blockPkMatch?.[1]) {
      blockPkMatch[1]
        .split(",")
        .map((entry) => entry.trim().replace(/\"/g, ""))
        .filter(Boolean)
        .forEach((col) => {
          if (!pkCols.includes(col)) pkCols.push(col);
        });
    } else {
      body
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/,$/, ""))
        .forEach((line) => {
          if (!/PRIMARY KEY/i.test(line)) return;
          if (/FOREIGN KEY/i.test(line)) return;
          const inlineMatch = /^"?(?<name>[A-Za-z0-9_\.]+)"?\s/.exec(line);
          if (inlineMatch?.groups?.name) {
            const colName = inlineMatch.groups.name;
            if (!pkCols.includes(colName)) pkCols.push(colName);
          }
        });
    }

    primaryKeys[tableName] = pkCols;
  }

  return primaryKeys;
}

const SCHEMA_PRIMARY_KEYS = parseSchemaPrimaryKeys(schemaSql);

function parseSchemaForeignKeys(schema: string): ForeignKeyRelation[] {
  TABLE_BLOCK_REGEX.lastIndex = 0;
  const relations: ForeignKeyRelation[] = [];
  let blockMatch;

  while ((blockMatch = TABLE_BLOCK_REGEX.exec(schema)) !== null) {
    const tableName = normalizeTableName(blockMatch[1]);
    const body = blockMatch[2];

    body
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/,$/, ""))
      .forEach((line) => {
        if (!line || !/FOREIGN KEY/i.test(line)) return;

        const fkMatch =
          /CONSTRAINT\s+"?(?<constraint>[^\s"]+)"?\s+FOREIGN KEY\s*\((?<cols>[^)]+)\)\s+REFERENCES\s+(?<refTable>[^\s(]+)\s*\((?<refCols>[^)]+)\)(?<rest>.*)/i.exec(
            line,
          );

        if (!fkMatch?.groups) return;

        const columns = fkMatch.groups.cols
          .split(",")
          .map((entry) => entry.trim().replace(/\"/g, ""))
          .filter(Boolean);
        const referencesColumns = fkMatch.groups.refCols
          .split(",")
          .map((entry) => entry.trim().replace(/\"/g, ""))
          .filter(Boolean);
        const referencesTable = normalizeTableName(fkMatch.groups.refTable);
        const rest = fkMatch.groups.rest ?? "";
        // Two-word actions (SET NULL, NO ACTION, SET DEFAULT) must be captured
        // whole: a single-word match read "SET NULL" as "SET", which the row
        // editor then treated as blocking the delete.
        const onDeleteMatch = /ON DELETE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION|RESTRICT)/i.exec(rest);

        relations.push({
          table: tableName,
          columns,
          referencesTable,
          referencesColumns,
          onDelete: onDeleteMatch ? onDeleteMatch[1].toUpperCase().replace(/\s+/g, " ") : null,
          constraint: fkMatch.groups.constraint || null,
        });
      });
  }

  return relations;
}

const SCHEMA_FOREIGN_KEYS = parseSchemaForeignKeys(schemaSql);

export function listSchemaTables(): string[] {
  return SCHEMA_TABLES;
}

// Columns the API roles are not allowed to read (column-level privileges), so
// the table browser must neither show nor request them. player.birthday:
// 20261108134000_hide_player_birthday.sql.
const UNREADABLE_COLUMNS: Record<string, string[]> = {
  "public.player": ["birthday"],
  // Delivery state of the notification outbox: not granted to anon or
  // authenticated (20261113130000_live_events_protection.sql,
  // 20261114120000_live_events_delivery_progress.sql), so `select *` fails.
  "public.live_events": [
    "attempts",
    "last_attempt_at",
    "last_error",
    "delivered_count",
    "delivered_endpoints",
  ],
};

export function listUnreadableColumns(tableName: string): string[] {
  return UNREADABLE_COLUMNS[tableName] ?? [];
}

export type ColumnDetail = {
  name: string;
  type: string;
  nullable: boolean;
  /** The database fills it when an insert leaves it out (DEFAULT or identity). */
  hasDefault: boolean;
  /** Computed by the database; can never be written. */
  generated: boolean;
};

const COLUMN_TYPE_END =
  /\s+(NOT NULL|NULL|DEFAULT|GENERATED|UNIQUE|CHECK|PRIMARY KEY|REFERENCES|COLLATE)\b/i;

function parseColumnDetails(schema: string): Record<string, ColumnDetail[]> {
  TABLE_BLOCK_REGEX.lastIndex = 0;
  const details: Record<string, ColumnDetail[]> = {};
  let blockMatch;

  while ((blockMatch = TABLE_BLOCK_REGEX.exec(schema)) !== null) {
    const tableName = normalizeTableName(blockMatch[1]);
    const list: ColumnDetail[] = [];
    blockMatch[2]
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/,$/, ""))
      .forEach((line) => {
        if (!line || line.startsWith("CONSTRAINT") || line.startsWith("--")) return;
        const match = /^"?(?<name>[A-Za-z0-9_.]+)"?\s+(?<rest>.+)$/.exec(line);
        if (!match?.groups) return;
        const { name, rest } = match.groups;
        if (list.some((col) => col.name === name)) return;
        const typeEnd = COLUMN_TYPE_END.exec(rest);
        const type = (typeEnd ? rest.slice(0, typeEnd.index) : rest).trim();
        const generatedAlways = /GENERATED ALWAYS AS\s*\(/i.test(rest) || /GENERATED ALWAYS AS IDENTITY/i.test(rest);
        list.push({
          name,
          type,
          nullable: !/NOT NULL/i.test(rest) && !/PRIMARY KEY/i.test(rest),
          hasDefault: /\bDEFAULT\b/i.test(rest) || /GENERATED BY DEFAULT AS IDENTITY/i.test(rest),
          generated: generatedAlways,
        });
      });
    details[tableName] = list;
  }

  return details;
}

const SCHEMA_COLUMN_DETAILS = parseColumnDetails(schemaSql);

/** Readable columns with their type, nullability, default and generated flags. */
export function listColumnDetails(tableName: string): ColumnDetail[] {
  const hidden = UNREADABLE_COLUMNS[tableName] ?? [];
  return (SCHEMA_COLUMN_DETAILS[tableName] ?? []).filter((col) => !hidden.includes(col.name));
}

export function hasUnreadableColumns(tableName: string): boolean {
  return Boolean(UNREADABLE_COLUMNS[tableName]?.length);
}

export function listTableColumns(tableName: string): string[] {
  const hidden = UNREADABLE_COLUMNS[tableName];
  const columns = SCHEMA_COLUMNS[tableName] ?? [];
  return hidden ? columns.filter((column) => !hidden.includes(column)) : columns;
}

export function listPrimaryKeyColumns(tableName: string): string[] {
  const normalized = normalizeTableName(tableName);
  return SCHEMA_PRIMARY_KEYS[normalized] ?? SCHEMA_PRIMARY_KEYS[tableName] ?? [];
}

export function listForeignKeys(): ForeignKeyRelation[] {
  return SCHEMA_FOREIGN_KEYS;
}

export function listForeignKeysByReferencedTable(tableName: string): ForeignKeyRelation[] {
  const normalized = normalizeTableName(tableName);
  return SCHEMA_FOREIGN_KEYS.filter((relation) => relation.referencesTable === normalized);
}

const RECENCY_CANDIDATES = [
  "created_at",
  "delivered_at",
  "submitted_at",
  "start_time",
  "start_date",
  "end_date",
  "updated_at",
  "id",
];

export function pickRecencyColumn(tableName: string): string | null {
  const columns = listTableColumns(tableName);
  for (const candidate of RECENCY_CANDIDATES) {
    if (columns.includes(candidate)) {
      return candidate;
    }
  }

  const fallback = columns.find((name) => name.endsWith("_at") || name.endsWith("_date"));
  return fallback ?? null;
}

export const SCHEMA_SOURCE_FILE = "SQL_structure.txt";
