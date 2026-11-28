// Pure helpers for the system admin row editor: how each Postgres type is
// edited, parsed back, and compared, so that a save sends only the fields the
// operator actually changed. No React, no network.

export const FIELD_KINDS = Object.freeze({
  BOOLEAN: "boolean",
  INTEGER: "integer",
  NUMBER: "number",
  JSON: "json",
  ARRAY: "array",
  DATE: "date",
  TIMESTAMP: "timestamp",
  UUID: "uuid",
  TEXT: "text",
  OTHER: "other",
});

const TEXT_TYPES = /^(text|character varying|varchar|character|char|bpchar|citext|name)\b/i;

export function getFieldKind(type = "") {
  const t = String(type).trim().toLowerCase();
  if (t.endsWith("[]") || t === "array") return FIELD_KINDS.ARRAY;
  if (t === "boolean" || t === "bool") return FIELD_KINDS.BOOLEAN;
  if (/^(smallint|integer|int|int2|int4|int8|bigint|serial|bigserial)$/.test(t)) return FIELD_KINDS.INTEGER;
  if (/^(numeric|decimal|real|double precision|float4|float8)/.test(t)) return FIELD_KINDS.NUMBER;
  if (t === "json" || t === "jsonb") return FIELD_KINDS.JSON;
  if (t === "date") return FIELD_KINDS.DATE;
  if (t.startsWith("timestamp") || t.startsWith("time")) return FIELD_KINDS.TIMESTAMP;
  if (t === "uuid") return FIELD_KINDS.UUID;
  if (TEXT_TYPES.test(t)) return FIELD_KINDS.TEXT;
  return FIELD_KINDS.OTHER;
}

/** Whether a "contains" (ilike) filter works on this type. */
export function supportsContains(type) {
  return getFieldKind(type) === FIELD_KINDS.TEXT;
}

/** A stable string for comparing two values (objects compared by content). */
export function canonical(value) {
  if (value === undefined) return "undefined";
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => ({ ...acc, [key]: sortKeys(value[key]) }), {});
  }
  return value;
}

export function formatValueForEdit(column, value) {
  if (value === null || value === undefined) return "";
  const kind = getFieldKind(column.type);
  if (kind === FIELD_KINDS.JSON || kind === FIELD_KINDS.ARRAY || typeof value === "object") {
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

/** Field state for an existing value. */
export function fieldFromValue(column, value) {
  if (value === null || value === undefined) return { mode: "null", text: "" };
  return { mode: "value", text: formatValueForEdit(column, value) };
}

/** Field state for a new row: leave defaults to the database. */
export function fieldForInsert(column) {
  if (column.generated || column.hasDefault) return { mode: "default", text: "" };
  if (column.nullable) return { mode: "null", text: "" };
  return { mode: "value", text: "" };
}

export function buildFieldsFromRow(columns, row) {
  return columns.reduce((acc, column) => ({ ...acc, [column.name]: fieldFromValue(column, row?.[column.name]) }), {});
}

export function buildFieldsForInsert(columns) {
  return columns.reduce((acc, column) => ({ ...acc, [column.name]: fieldForInsert(column) }), {});
}

/**
 * Parse one field. Returns { omit: true } to leave the column out, or
 * { value } / { error }.
 */
export function parseField(column, field, { isInsert = false } = {}) {
  if (!field || field.mode === "default") return { omit: true };
  if (field.mode === "null") {
    return column.nullable ? { value: null } : { error: "cannot be empty (NOT NULL)" };
  }
  const raw = field.text ?? "";
  const trimmed = raw.trim();
  const kind = getFieldKind(column.type);
  const blank = column.nullable ? "cannot be blank; tick Null instead" : "is required";

  switch (kind) {
    case FIELD_KINDS.BOOLEAN:
      if (trimmed === "true") return { value: true };
      if (trimmed === "false") return { value: false };
      return { error: "choose true or false" };
    case FIELD_KINDS.INTEGER: {
      if (!/^-?\d+$/.test(trimmed)) return { error: "must be a whole number" };
      const parsed = Number(trimmed);
      // Beyond 2^53 a JS number loses digits; Postgres casts the string exactly.
      return { value: Number.isSafeInteger(parsed) ? parsed : trimmed };
    }
    case FIELD_KINDS.NUMBER: {
      if (trimmed === "" || Number.isNaN(Number(trimmed))) return { error: "must be a number" };
      return { value: Number(trimmed) };
    }
    case FIELD_KINDS.JSON:
    case FIELD_KINDS.ARRAY: {
      if (trimmed === "") return { error: "must be valid JSON" };
      try {
        const parsed = JSON.parse(trimmed);
        if (kind === FIELD_KINDS.ARRAY && !Array.isArray(parsed)) {
          return { error: 'must be a JSON array, e.g. ["a", "b"]' };
        }
        return { value: parsed };
      } catch {
        return { error: "is not valid JSON" };
      }
    }
    case FIELD_KINDS.UUID:
    case FIELD_KINDS.DATE:
    case FIELD_KINDS.TIMESTAMP:
      if (trimmed === "") return { error: blank };
      return { value: trimmed };
    default:
      // A new row's required text must be given; an empty string is almost
      // never what was meant there. Otherwise text keeps its exact content.
      if (isInsert && !column.nullable && raw === "") return { error: "is required" };
      return { value: raw };
  }
}

/** The insert payload: every column not left to its default. */
export function buildInsertPayload(columns, fields) {
  const payload = {};
  const errors = {};
  columns.forEach((column) => {
    if (column.generated) return;
    const result = parseField(column, fields[column.name], { isInsert: true });
    if (result.error) errors[column.name] = result.error;
    else if (!result.omit) payload[column.name] = result.value;
  });
  return { payload, errors };
}

/** Only the columns whose value differs from the row as it was loaded. */
export function buildUpdateChanges(columns, fields, original) {
  const changes = {};
  const errors = {};
  columns.forEach((column) => {
    if (column.generated) return;
    const field = fields[column.name];
    if (!field || field.mode === "default") return;
    const result = parseField(column, field);
    if (result.error) {
      errors[column.name] = result.error;
      return;
    }
    const before = original?.[column.name] ?? null;
    if (canonical(result.value) !== canonical(before)) {
      changes[column.name] = result.value;
    }
  });
  return { changes, errors };
}

/** Whether the field differs from the loaded row (for highlighting). */
export function isFieldChanged(column, field, original) {
  if (!original || column.generated) return false;
  const result = parseField(column, field);
  if (result.omit) return false;
  if (result.error) return true;
  return canonical(result.value) !== canonical(original[column.name] ?? null);
}

/**
 * The fields as one JSON object for the raw editor. Edit mode lists every
 * column; insert mode leaves out the columns left to their default.
 */
export function fieldsToJson(columns, fields) {
  const object = {};
  columns.forEach((column) => {
    if (column.generated) return;
    const field = fields[column.name];
    if (!field || field.mode === "default") return;
    const result = parseField(column, field);
    object[column.name] = result.error ? field.text : result.omit ? undefined : result.value;
  });
  return JSON.stringify(object, null, 2);
}

/**
 * Apply raw JSON back onto the fields. A column missing from the JSON keeps
 * its loaded value (edit) or its default (insert). Unknown keys are refused.
 */
export function jsonToFields(columns, text, { original = null } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(text || "{}");
  } catch (err) {
    return { error: `The JSON is not valid: ${err instanceof Error ? err.message : "parse error"}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "The JSON must be a single object of column: value pairs." };
  }
  const known = new Set(columns.map((column) => column.name));
  const unknown = Object.keys(parsed).filter((key) => !known.has(key));
  if (unknown.length) {
    return { error: `Unknown column${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}.` };
  }
  const fields = {};
  columns.forEach((column) => {
    if (Object.prototype.hasOwnProperty.call(parsed, column.name) && !column.generated) {
      fields[column.name] = fieldFromValue(column, parsed[column.name]);
    } else if (original) {
      fields[column.name] = fieldFromValue(column, original[column.name]);
    } else {
      fields[column.name] = fieldForInsert(column);
    }
  });
  return { fields };
}

export function formatCell(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** A string that identifies a row by its primary key. */
export function rowIdentity(row, keyColumns) {
  if (!row || !keyColumns.length) return "";
  return keyColumns.map((column) => formatCell(row[column])).join(" · ");
}

const SUMMARY_CANDIDATES = [
  "name",
  "full_name",
  "title",
  "label",
  "key",
  "code",
  "table_name",
  "event_type",
  "line",
  "job_key",
];

/** The column that best names a row on a phone list. */
export function pickSummaryColumn(columnNames, keyColumns) {
  return SUMMARY_CANDIDATES.find((name) => columnNames.includes(name) && !keyColumns.includes(name)) || null;
}
