import { useEffect, useMemo, useState } from "react";
import {
  countRowsByFilters,
  deleteRowStrict,
  fetchRowByKey,
  getBaseTableName,
  insertRowStrict,
  updateRowStrict,
} from "../../services/adminService";
import { listForeignKeysByReferencedTable, listUnreadableColumns } from "../../services/schemaService";
import { describeError } from "../../utils/errorMessages";
import { Input, Select, Textarea } from "../../components/ui/primitives";
import {
  FIELD_KINDS,
  buildFieldsForInsert,
  buildFieldsFromRow,
  buildInsertPayload,
  buildUpdateChanges,
  canonical,
  fieldsToJson,
  formatCell,
  getFieldKind,
  isFieldChanged,
  jsonToFields,
  rowIdentity,
} from "./sysAdminFields";

const ON_DELETE_EFFECT = {
  CASCADE: { label: "deleted with it", blocks: false },
  "SET NULL": { label: "unlinked (set to null)", blocks: false },
  SET_NULL: { label: "unlinked (set to null)", blocks: false },
  "SET DEFAULT": { label: "set to their default", blocks: false },
  SET_DEFAULT: { label: "set to their default", blocks: false },
};

function describeOnDelete(rule) {
  return ON_DELETE_EFFECT[String(rule || "").toUpperCase()] ?? { label: "block the delete", blocks: true };
}

const TIMESTAMP_PLACEHOLDER = "2026-11-28T14:00:00+02:00";

function FieldControl({ column, field, onChange, changed, error, isInsert, isKey }) {
  const kind = getFieldKind(column.type);
  const inputId = `sysadmin-field-${column.name}`;
  const inactive = field.mode !== "value";
  const canNull = column.nullable && !column.generated;
  const canDefault = isInsert && column.hasDefault && !column.generated;

  const setMode = (mode) => onChange({ ...field, mode });
  const setText = (text) => onChange({ mode: "value", text });

  let control;
  if (column.generated) {
    control = (
      <p className="rounded-md border border-dashed border-border px-3 py-2 font-mono text-xs text-ink-muted break-all">
        {isInsert ? "Set by the database" : field.mode === "null" ? "NULL" : field.text || "(empty)"}
      </p>
    );
  } else if (kind === FIELD_KINDS.BOOLEAN) {
    control = (
      <Select
        id={inputId}
        value={inactive ? "" : field.text}
        onChange={(event) => setText(event.target.value)}
        className="is-compact"
      >
        <option value="">{field.mode === "null" ? "NULL" : field.mode === "default" ? "Default" : "Choose..."}</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </Select>
    );
  } else {
    const multiline =
      kind === FIELD_KINDS.JSON ||
      kind === FIELD_KINDS.ARRAY ||
      ((kind === FIELD_KINDS.TEXT || kind === FIELD_KINDS.OTHER) &&
        (field.text.includes("\n") || field.text.length > 60));
    const placeholder =
      field.mode === "null"
        ? "NULL"
        : field.mode === "default"
          ? "Default"
          : kind === FIELD_KINDS.TIMESTAMP
            ? TIMESTAMP_PLACEHOLDER
            : kind === FIELD_KINDS.ARRAY
              ? '["value"]'
              : "";
    const shared = {
      id: inputId,
      value: inactive ? "" : field.text,
      placeholder,
      spellCheck: false,
      onChange: (event) => setText(event.target.value),
      onFocus: () => {
        // Typing into a null or default field gives it a value.
        if (inactive) onChange({ mode: "value", text: field.text });
      },
    };
    control = multiline ? (
      <Textarea
        {...shared}
        rows={Math.min(14, Math.max(3, field.text.split("\n").length + 1))}
        className="is-compact font-mono text-xs"
      />
    ) : (
      <Input
        {...shared}
        type={kind === FIELD_KINDS.DATE && !inactive ? "date" : "text"}
        inputMode={kind === FIELD_KINDS.INTEGER || kind === FIELD_KINDS.NUMBER ? "decimal" : undefined}
        className={`is-compact ${kind === FIELD_KINDS.UUID || kind === FIELD_KINDS.TIMESTAMP ? "font-mono text-xs" : ""}`}
      />
    );
  }

  return (
    <div
      className={`space-y-1.5 border-l-2 py-1 pl-3 ${
        error ? "border-red-600" : changed ? "border-[var(--sc-light-success)]" : "border-transparent"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <label htmlFor={inputId} className="min-w-0 break-all">
          <span className="font-mono text-sm font-semibold text-ink">{column.name}</span>
          <span className="ml-2 text-xs text-ink-muted">
            {column.type || "unknown type"}
            {isKey ? " · key" : ""}
            {column.generated ? " · generated" : ""}
            {!column.nullable && !column.generated && !column.hasDefault ? " · required" : ""}
          </span>
        </label>
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          {changed && !error ? <span className="font-semibold text-[var(--sc-light-success)]">Changed</span> : null}
          {canDefault ? (
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={field.mode === "default"}
                onChange={(event) => setMode(event.target.checked ? "default" : "value")}
              />
              Default
            </label>
          ) : null}
          {canNull ? (
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={field.mode === "null"}
                onChange={(event) => setMode(event.target.checked ? "null" : "value")}
              />
              Null
            </label>
          ) : null}
        </div>
      </div>
      {control}
      {error ? <p className="text-xs font-semibold text-red-700">{column.name} {error}.</p> : null}
    </div>
  );
}

/**
 * Edits one row (or a new one) of one table. Remount it (via `key`) to edit a
 * different row: all state here belongs to the row it was opened with.
 */
export default function RowEditor({
  tableName,
  columns,
  keyColumns,
  row,
  onSaved,
  onDeleted,
  onClose,
  onDirtyChange,
  onOpenReference,
}) {
  const isInsert = !row;
  const [original, setOriginal] = useState(row);
  const [fields, setFields] = useState(() =>
    isInsert ? buildFieldsForInsert(columns) : buildFieldsFromRow(columns, row),
  );
  const [view, setView] = useState("fields");
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflictRow, setConflictRow] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [references, setReferences] = useState(null);
  const [referencesError, setReferencesError] = useState("");
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // A new row only counts as unsaved once something has been typed into it.
  const [touched, setTouched] = useState(false);

  const baseName = getBaseTableName(tableName);
  const hiddenColumns = listUnreadableColumns(tableName);
  const keyFilters = useMemo(
    () => keyColumns.map((column) => ({ column, value: original?.[column] })),
    [keyColumns, original],
  );

  // The field values as they would be saved, in whichever view is open.
  const effectiveFields = useMemo(() => {
    if (view !== "json") return { fields };
    const applied = jsonToFields(columns, jsonText, { original: isInsert ? null : original });
    return applied.error ? { fields, jsonError: applied.error } : { fields: applied.fields };
  }, [columns, fields, isInsert, jsonText, original, view]);

  const evaluation = useMemo(() => {
    if (isInsert) {
      const { payload, errors } = buildInsertPayload(columns, effectiveFields.fields);
      return { payload, errors, changeCount: Object.keys(payload).length };
    }
    const { changes, errors } = buildUpdateChanges(columns, effectiveFields.fields, original);
    return { payload: changes, errors, changeCount: Object.keys(changes).length };
  }, [columns, effectiveFields.fields, isInsert, original]);

  const errorCount = Object.keys(evaluation.errors).length;
  const dirty = isInsert ? touched : evaluation.changeCount > 0 || errorCount > 0;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const switchView = (next) => {
    if (next === view) return;
    if (next === "json") {
      setJsonText(fieldsToJson(columns, fields));
      setJsonError("");
      setView("json");
      return;
    }
    const applied = jsonToFields(columns, jsonText, { original: isInsert ? null : original });
    if (applied.error) {
      setJsonError(applied.error);
      return;
    }
    setFields(applied.fields);
    setJsonError("");
    setView("fields");
  };

  const updateField = (name, next) => {
    setFields((prev) => ({ ...prev, [name]: next }));
    setTouched(true);
    setMessage("");
  };

  const revert = () => {
    setFields(isInsert ? buildFieldsForInsert(columns) : buildFieldsFromRow(columns, original));
    setJsonText("");
    setJsonError("");
    setView("fields");
    setError("");
    setMessage("");
    setConflictRow(null);
    setTouched(false);
  };

  const loadCurrent = (current) => {
    setOriginal(current);
    setFields(buildFieldsFromRow(columns, current));
    setView("fields");
    setConflictRow(null);
    setError("");
    setMessage("Loaded the current values from the database.");
    onSaved?.(current, { replaced: true });
  };

  const handleSave = async () => {
    setError("");
    setMessage("");
    setConflictRow(null);
    if (effectiveFields.jsonError) {
      setJsonError(effectiveFields.jsonError);
      return;
    }
    if (errorCount) {
      setError(`Fix ${errorCount} field${errorCount > 1 ? "s" : ""} before saving.`);
      return;
    }
    setSaving(true);
    try {
      if (isInsert) {
        const saved = await insertRowStrict(tableName, evaluation.payload);
        onSaved?.(saved, { inserted: true });
        return;
      }
      if (!evaluation.changeCount) {
        setMessage("Nothing has changed.");
        return;
      }
      // Refuse to overwrite a value someone else changed after this row was
      // opened: compare the columns being saved with what is there now.
      const current = await fetchRowByKey(tableName, keyFilters);
      if (!current) {
        setError("This row no longer exists in the database. Nothing was saved.");
        return;
      }
      const conflicts = Object.keys(evaluation.payload).filter(
        (name) => canonical(current[name] ?? null) !== canonical(original[name] ?? null),
      );
      if (conflicts.length) {
        setConflictRow(current);
        setError(
          `Changed in the database since you opened this row: ${conflicts.join(", ")}. Nothing was saved.`,
        );
        return;
      }
      const saved = await updateRowStrict(tableName, keyFilters, evaluation.payload);
      const count = evaluation.changeCount;
      setOriginal(saved);
      setFields(buildFieldsFromRow(columns, saved));
      setView("fields");
      setMessage(`Saved ${count} field${count > 1 ? "s" : ""}.`);
      onSaved?.(saved, { updated: true });
    } catch (err) {
      setError(describeError(err, { action: isInsert ? `Insert into ${baseName}` : `Save ${baseName}`, technical: true }));
    } finally {
      setSaving(false);
    }
  };

  const openDelete = async () => {
    setDeleteOpen(true);
    setDeleteConfirmed(false);
    setReferences(null);
    setReferencesError("");
    try {
      const refs = listForeignKeysByReferencedTable(tableName);
      const results = await Promise.all(
        refs.map(async (ref) => {
          const filters = ref.columns.map((column, index) => ({
            column,
            value: original?.[ref.referencesColumns[index]],
          }));
          if (filters.some((f) => f.value === null || f.value === undefined)) {
            return { ref, filters, count: 0 };
          }
          const count = await countRowsByFilters(ref.table, filters);
          return { ref, filters, count };
        }),
      );
      setReferences(results.filter((item) => item.count > 0));
    } catch (err) {
      setReferencesError(describeError(err, { action: "Count the rows that refer to this one", technical: true }));
    }
  };

  const blocking = (references ?? []).filter((item) => describeOnDelete(item.ref.onDelete).blocks);
  const deleteBlockReason = referencesError
    ? "The related rows could not be counted, so the delete is unavailable."
    : references === null
      ? "Counting related rows..."
      : blocking.length
        ? "Rows in other tables still refer to this one, and the database will refuse the delete until they are changed or removed."
        : "";

  const handleDelete = async () => {
    setError("");
    setDeleting(true);
    try {
      await deleteRowStrict(tableName, keyFilters);
      onDeleted?.();
    } catch (err) {
      setError(describeError(err, { action: `Delete from ${baseName}`, technical: true }));
      setDeleting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-lead font-semibold text-ink">{isInsert ? "New row" : "Edit row"}</h2>
          <p className="break-all text-xs text-ink-muted">
            <span className="font-mono">{baseName}</span>
            {!isInsert ? <span className="font-mono"> · {rowIdentity(original, keyColumns)}</span> : null}
          </p>
        </div>
        <button type="button" onClick={onClose} className="sc-button shrink-0 px-3 py-1.5 text-sm">
          Close
        </button>
      </div>

      <div className="flex gap-4 border-b border-border px-4" role="tablist" aria-label="Editor view">
        {[
          ["fields", "Fields"],
          ["json", "JSON"],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            onClick={() => switchView(key)}
            className={`-mb-px border-b-2 py-2 text-sm font-semibold ${
              view === key ? "border-[var(--sc-light-primary)] text-ink" : "border-transparent text-ink-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {view === "fields" ? (
          columns.map((column) => (
            <FieldControl
              key={column.name}
              column={column}
              field={fields[column.name] ?? { mode: "null", text: "" }}
              onChange={(next) => updateField(column.name, next)}
              changed={!isInsert && isFieldChanged(column, fields[column.name], original)}
              error={evaluation.errors[column.name]}
              isInsert={isInsert}
              isKey={keyColumns.includes(column.name)}
            />
          ))
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-ink-muted">
              {isInsert
                ? "One object of column: value pairs. Leave a column out to use its default."
                : "Edit the values. A column left out keeps its current value; generated columns are ignored."}
            </p>
            <Textarea
              value={jsonText}
              onChange={(event) => {
                setJsonText(event.target.value);
                setTouched(true);
                setJsonError("");
              }}
              rows={18}
              spellCheck={false}
              className="font-mono text-xs"
              aria-label="Row as JSON"
            />
            {jsonError ? <p className="text-xs font-semibold text-red-700">{jsonError}</p> : null}
          </div>
        )}

        {hiddenColumns.length ? (
          <p className="text-xs text-ink-muted">
            Not readable through the API, so not shown: {hiddenColumns.join(", ")}.
          </p>
        ) : null}

        {!isInsert ? (
          <section className="space-y-3 border-t border-border pt-4">
            {!deleteOpen ? (
              <button type="button" onClick={openDelete} className="sc-button is-danger text-sm">
                Delete row...
              </button>
            ) : (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-ink">Delete this row</h3>
                {referencesError ? <div className="sc-alert is-error">{referencesError}</div> : null}
                {references === null && !referencesError ? (
                  <p className="text-xs text-ink-muted">Counting rows in other tables that refer to this one...</p>
                ) : null}
                {references && references.length === 0 ? (
                  <p className="text-xs text-ink-muted">No rows in other tables refer to this one.</p>
                ) : null}
                {references && references.length > 0 ? (
                  <ul className="divide-y divide-[var(--sc-divider)] rounded-md border border-border text-xs">
                    {references.map((item) => {
                      const effect = describeOnDelete(item.ref.onDelete);
                      const single = item.filters.length === 1;
                      return (
                        <li
                          key={`${item.ref.table}:${item.ref.columns.join(",")}`}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                        >
                          <span className="min-w-0">
                            <span className="font-semibold text-ink">
                              {item.count} row{item.count > 1 ? "s" : ""}
                            </span>{" "}
                            in <span className="font-mono">{getBaseTableName(item.ref.table)}</span> (
                            <span className="font-mono">{item.ref.columns.join(", ")}</span>) will be{" "}
                            <span className={effect.blocks ? "font-semibold text-red-700" : "text-ink"}>
                              {effect.blocks ? "left in place and block the delete" : effect.label}
                            </span>
                          </span>
                          {single && onOpenReference ? (
                            <button
                              type="button"
                              className="font-semibold text-[var(--sc-light-primary)] underline"
                              onClick={() =>
                                onOpenReference(item.ref.table, item.filters[0].column, formatCell(item.filters[0].value))
                              }
                            >
                              Show rows
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                <p className="text-xs text-ink-muted">
                  Only rows that refer to this one directly are counted; a cascade can continue further.
                </p>
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={deleteConfirmed}
                    onChange={(event) => setDeleteConfirmed(event.target.checked)}
                  />
                  I understand this permanently deletes this row, and anything listed above as deleted with it.
                </label>
                {deleteBlockReason ? <p className="text-xs font-semibold text-red-700">{deleteBlockReason}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={!deleteConfirmed || Boolean(deleteBlockReason) || deleting}
                    className="sc-button is-danger text-sm"
                  >
                    {deleting ? "Deleting..." : "Delete permanently"}
                  </button>
                  <button type="button" onClick={() => setDeleteOpen(false)} className="sc-button text-sm">
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        ) : null}
      </div>

      <div className="space-y-2 border-t border-border bg-[var(--sc-light-tint)] px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {error ? (
          <div className="sc-alert is-error space-y-2">
            <p>{error}</p>
            {conflictRow ? (
              <button type="button" onClick={() => loadCurrent(conflictRow)} className="sc-button text-sm">
                Load current values
              </button>
            ) : null}
          </div>
        ) : null}
        {message ? <div className="sc-alert is-success">{message}</div> : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-ink-muted">
            {isInsert
              ? `${evaluation.changeCount} column${evaluation.changeCount === 1 ? "" : "s"} set; the rest use their defaults`
              : evaluation.changeCount
                ? `${evaluation.changeCount} unsaved change${evaluation.changeCount > 1 ? "s" : ""}`
                : "No changes"}
            {errorCount ? ` · ${errorCount} to fix` : ""}
          </p>
          <div className="flex gap-2">
            {!isInsert ? (
              <button
                type="button"
                onClick={revert}
                disabled={saving || (!evaluation.changeCount && !errorCount)}
                className="sc-button text-sm"
              >
                Revert
              </button>
            ) : null}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || (!isInsert && !evaluation.changeCount && !errorCount)}
              className="sc-button is-primary text-sm"
            >
              {saving ? "Saving..." : isInsert ? "Insert row" : "Save changes"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

