import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browseTableRows, getBaseTableName } from "../../services/adminService";
import {
  listColumnDetails,
  listPrimaryKeyColumns,
  listSchemaTables,
  listUnreadableColumns,
  pickRecencyColumn,
} from "../../services/schemaService";
import usePersistentState from "../../hooks/usePersistentState";
import useMediaQuery from "../../hooks/useMediaQuery";
import { describeError } from "../../utils/errorMessages";
import { Field, Input, Select } from "../../components/ui/primitives";
import RowEditor from "./RowEditor";
import { formatCell, pickSummaryColumn, rowIdentity, supportsContains } from "./sysAdminFields";

const PAGE_SIZES = [25, 50, 100, 200];
const FILTER_DEBOUNCE_MS = 350;
const DESKTOP_QUERY = "(min-width: 1280px)";
const TABLE_VIEW_QUERY = "(min-width: 640px)";

const FILTER_OPS = [
  { value: "contains", label: "contains" },
  { value: "eq", label: "equals" },
  { value: "is_null", label: "is null" },
  { value: "not_null", label: "is not null" },
];

function defaultFilterOp(detail) {
  return detail && supportsContains(detail.type) ? "contains" : "eq";
}

function initialSortFor(table) {
  return { column: pickRecencyColumn(table) || "", ascending: false };
}

/** The editor as a sheet over the page: full screen on a phone, a drawer on a tablet. */
function EditorSheet({ onDismiss, children }) {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [onDismiss]);

  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Row editor">
      <button
        type="button"
        aria-label="Close the editor"
        className="hidden flex-1 bg-black/40 sm:block"
        onClick={onDismiss}
      />
      <div className="flex h-full w-full flex-col shadow-2xl sm:max-w-xl sm:border-l sm:border-border">{children}</div>
    </div>
  );
}

export default function DataBrowser() {
  const tables = useMemo(() => listSchemaTables(), []);
  const [storedTable, setStoredTable] = usePersistentState("stallcount:sysadmin:table", tables[0] || "");
  const table = tables.includes(storedTable) ? storedTable : tables[0] || "";
  const [storedPageSize, setPageSize] = usePersistentState("stallcount:sysadmin:page-size", 50);
  const pageSize = PAGE_SIZES.includes(Number(storedPageSize)) ? Number(storedPageSize) : 50;

  const [sort, setSort] = useState(() => initialSortFor(table));
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOp, setFilterOp] = useState("contains");
  const [filterText, setFilterText] = useState("");
  const [appliedFilterText, setAppliedFilterText] = useState("");
  const [page, setPage] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [showControls, setShowControls] = useState(false);

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");

  // null: closed; { mode: "insert" } or { mode: "edit", row }.
  const [editor, setEditor] = useState(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const dirtyRef = useRef(false);
  const requestRef = useRef(0);

  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const isTableView = useMediaQuery(TABLE_VIEW_QUERY);

  const columnDetails = useMemo(() => listColumnDetails(table), [table]);
  const keyColumns = useMemo(() => listPrimaryKeyColumns(table), [table]);
  const hiddenColumns = useMemo(() => listUnreadableColumns(table), [table]);
  const schemaColumnNames = useMemo(() => columnDetails.map((col) => col.name), [columnDetails]);
  // Columns the snapshot does not know yet still show, from the rows themselves.
  const gridColumns = useMemo(() => {
    const extra = [];
    rows.forEach((row) =>
      Object.keys(row).forEach((key) => {
        if (!schemaColumnNames.includes(key) && !extra.includes(key) && !hiddenColumns.includes(key)) extra.push(key);
      }),
    );
    return [...schemaColumnNames, ...extra];
  }, [hiddenColumns, rows, schemaColumnNames]);
  const summaryColumn = useMemo(() => pickSummaryColumn(schemaColumnNames, keyColumns), [keyColumns, schemaColumnNames]);
  const filterDetail = columnDetails.find((col) => col.name === filterColumn) || null;
  const filterNeedsValue = filterOp === "contains" || filterOp === "eq";

  // Typing waits for a pause, so a filter is one request, not one per key.
  useEffect(() => {
    if (filterText === appliedFilterText) return undefined;
    const timer = setTimeout(() => {
      setAppliedFilterText(filterText);
      setPage(0);
    }, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [appliedFilterText, filterText]);

  const appliedFilter = useMemo(() => {
    if (!filterColumn) return null;
    if (filterNeedsValue && !appliedFilterText) return null;
    return { column: filterColumn, op: filterOp, value: appliedFilterText };
  }, [appliedFilterText, filterColumn, filterNeedsValue, filterOp]);

  useEffect(() => {
    if (!table) return undefined;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    setLoadError("");
    browseTableRows(table, {
      offset: page * pageSize,
      limit: pageSize,
      orderBy: sort.column || null,
      ascending: sort.ascending,
      tieBreakers: keyColumns,
      filter: appliedFilter,
    })
      .then(({ rows: nextRows, count }) => {
        // Only the latest request may draw: a slow earlier one must not land
        // over the rows for the table or filter now on screen.
        if (requestRef.current !== requestId) return;
        setRows(nextRows);
        setTotal(count);
      })
      .catch((err) => {
        if (requestRef.current !== requestId) return;
        setRows([]);
        setTotal(null);
        setLoadError(describeError(err, { action: `Load ${getBaseTableName(table)}`, technical: true }));
      })
      .finally(() => {
        if (requestRef.current === requestId) setLoading(false);
      });
    return undefined;
  }, [appliedFilter, keyColumns, page, pageSize, reloadToken, sort, table]);

  const confirmDiscard = useCallback(() => {
    if (!dirtyRef.current) return true;
    return window.confirm("Discard the unsaved changes in the editor?");
  }, []);

  const setDirty = useCallback((value) => {
    dirtyRef.current = Boolean(value);
  }, []);

  const closeEditor = useCallback(() => {
    if (!confirmDiscard()) return;
    dirtyRef.current = false;
    setEditor(null);
  }, [confirmDiscard]);

  const openTable = useCallback(
    (nextTable, filter = null) => {
      if (!confirmDiscard()) return false;
      dirtyRef.current = false;
      const details = listColumnDetails(nextTable);
      setStoredTable(nextTable);
      setSort(initialSortFor(nextTable));
      setFilterColumn(filter?.column || "");
      setFilterOp(filter?.op || defaultFilterOp(details.find((col) => col.name === filter?.column)));
      setFilterText(filter?.value ?? "");
      setAppliedFilterText(filter?.value ?? "");
      setPage(0);
      setRows([]);
      setTotal(null);
      setEditor(null);
      setNotice("");
      setShowControls(Boolean(filter));
      return true;
    },
    [confirmDiscard, setStoredTable],
  );

  const selectRow = (row) => {
    if (editor?.mode === "edit" && rowIdentity(editor.row, keyColumns) === rowIdentity(row, keyColumns)) return;
    if (!confirmDiscard()) return;
    dirtyRef.current = false;
    setNotice("");
    setEditor({ mode: "edit", row });
    setEditorVersion((v) => v + 1);
  };

  const startInsert = () => {
    if (!confirmDiscard()) return;
    dirtyRef.current = false;
    setNotice("");
    setEditor({ mode: "insert" });
    setEditorVersion((v) => v + 1);
  };

  const handleSaved = (saved, info = {}) => {
    if (info.inserted) {
      dirtyRef.current = false;
      setEditor({ mode: "edit", row: saved });
      setEditorVersion((v) => v + 1);
      setNotice("Row inserted.");
      setReloadToken((v) => v + 1);
      return;
    }
    // Keep the grid in step without a reload, and keep the editor's row
    // current so selecting it again does not reopen stale values.
    const id = rowIdentity(saved, keyColumns);
    setRows((prev) => prev.map((row) => (rowIdentity(row, keyColumns) === id ? saved : row)));
    setEditor((prev) => (prev?.mode === "edit" ? { ...prev, row: saved } : prev));
  };

  const handleDeleted = () => {
    dirtyRef.current = false;
    setEditor(null);
    setNotice("Row deleted.");
    setReloadToken((v) => v + 1);
  };

  const handleOpenReference = (refTable, column, value) => {
    openTable(refTable, { column, op: "eq", value });
  };

  const changeFilterColumn = (column) => {
    setFilterColumn(column);
    const detail = columnDetails.find((col) => col.name === column);
    setFilterOp((op) => (op === "contains" && detail && !supportsContains(detail.type) ? "eq" : op || defaultFilterOp(detail)));
    setPage(0);
  };

  const clearFilter = () => {
    setFilterColumn("");
    setFilterText("");
    setAppliedFilterText("");
    setFilterOp("contains");
    setPage(0);
  };

  const firstRow = total === 0 ? 0 : page * pageSize + 1;
  const lastRow = page * pageSize + rows.length;
  const hasNext = total !== null ? lastRow < total : rows.length === pageSize;
  const selectedIdentity = editor?.mode === "edit" ? rowIdentity(editor.row, keyColumns) : "";

  const editorElement = editor ? (
    <RowEditor
      key={`${table}:${editor.mode}:${editorVersion}`}
      tableName={table}
      columns={columnDetails}
      keyColumns={keyColumns}
      row={editor.mode === "edit" ? editor.row : null}
      onSaved={handleSaved}
      onDeleted={handleDeleted}
      onClose={closeEditor}
      onDirtyChange={setDirty}
      onOpenReference={handleOpenReference}
    />
  ) : null;

  const filterControls = (
    <>
      <Field label="Filter column" htmlFor="sysadmin-filter-column">
        <Select
          id="sysadmin-filter-column"
          value={filterColumn}
          onChange={(event) => changeFilterColumn(event.target.value)}
          className="is-compact"
        >
          <option value="">No filter</option>
          {schemaColumnNames.map((col) => (
            <option key={col} value={col}>
              {col}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Condition" htmlFor="sysadmin-filter-op">
        <Select
          id="sysadmin-filter-op"
          value={filterOp}
          onChange={(event) => {
            setFilterOp(event.target.value);
            setPage(0);
          }}
          disabled={!filterColumn}
          className="is-compact"
        >
          {FILTER_OPS.filter((op) => op.value !== "contains" || !filterDetail || supportsContains(filterDetail.type)).map(
            (op) => (
              <option key={op.value} value={op.value}>
                {op.label}
              </option>
            ),
          )}
        </Select>
      </Field>
      <Field label="Value" htmlFor="sysadmin-filter-value">
        <Input
          id="sysadmin-filter-value"
          value={filterText}
          onChange={(event) => setFilterText(event.target.value)}
          placeholder={filterColumn ? (filterNeedsValue ? "Value" : "No value needed") : "Choose a column first"}
          disabled={!filterColumn || !filterNeedsValue}
          spellCheck={false}
          className="is-compact"
        />
      </Field>
      <Field label="Sort by" htmlFor="sysadmin-sort">
        <Select
          id="sysadmin-sort"
          value={sort.column}
          onChange={(event) => {
            setSort((prev) => ({ ...prev, column: event.target.value }));
            setPage(0);
          }}
          className="is-compact"
        >
          <option value="">Primary key</option>
          {schemaColumnNames.map((col) => (
            <option key={col} value={col}>
              {col}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Direction" htmlFor="sysadmin-sort-direction">
        <Select
          id="sysadmin-sort-direction"
          value={sort.ascending ? "asc" : "desc"}
          onChange={(event) => {
            setSort((prev) => ({ ...prev, ascending: event.target.value === "asc" }));
            setPage(0);
          }}
          disabled={!sort.column}
          className="is-compact"
        >
          <option value="desc">Newest / highest first</option>
          <option value="asc">Oldest / lowest first</option>
        </Select>
      </Field>
      <Field label="Rows per page" htmlFor="sysadmin-page-size">
        <Select
          id="sysadmin-page-size"
          value={pageSize}
          onChange={(event) => {
            setPageSize(Number(event.target.value));
            setPage(0);
          }}
          className="is-compact"
        >
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </Select>
      </Field>
    </>
  );

  const results = loadError ? (
    <div className="sc-alert is-error space-y-2">
      <p>{loadError}</p>
      <button type="button" onClick={() => setReloadToken((v) => v + 1)} className="sc-button text-sm">
        Try again
      </button>
    </div>
  ) : rows.length === 0 ? (
    <p className="py-6 text-sm text-ink-muted">{loading ? "Loading rows..." : appliedFilter ? "No rows match the filter." : "This table is empty."}</p>
  ) : isTableView ? (
    <div className={`max-h-[70vh] overflow-auto rounded-md border border-border bg-white ${loading ? "opacity-60" : ""}`}>
      <table className="min-w-full text-left text-xs">
        <thead className="sticky top-0 z-10">
          <tr>
            {gridColumns.map((col) => (
              <th key={col} scope="col" className="whitespace-nowrap px-3 py-2 font-mono font-semibold">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--sc-divider)]">
          {rows.map((row, index) => {
            const id = rowIdentity(row, keyColumns);
            const active = Boolean(selectedIdentity) && id === selectedIdentity;
            return (
              <tr
                key={id || index}
                tabIndex={0}
                aria-selected={active}
                onClick={() => selectRow(row)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    selectRow(row);
                  }
                }}
                className={`cursor-pointer transition-colors focus:outline-2 focus:outline-[var(--sc-light-primary)] ${
                  active ? "bg-light-selected" : "sc-theme-row"
                }`}
              >
                {gridColumns.map((col) => {
                  const value = row[col];
                  return (
                    <td
                      key={col}
                      className={`max-w-[16rem] truncate whitespace-nowrap px-3 py-2 align-top ${
                        value === null || value === undefined ? "text-ink-muted" : "text-ink"
                      } ${keyColumns.includes(col) ? "font-mono" : ""}`}
                      title={formatCell(value)}
                    >
                      {formatCell(value)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  ) : (
    <ul className={`divide-y divide-[var(--sc-divider)] rounded-md border border-border bg-white ${loading ? "opacity-60" : ""}`}>
      {rows.map((row, index) => {
        const id = rowIdentity(row, keyColumns);
        const title = summaryColumn ? formatCell(row[summaryColumn]) : id;
        const sortValue = sort.column && sort.column !== summaryColumn ? row[sort.column] : undefined;
        return (
          <li key={id || index}>
            <button
              type="button"
              onClick={() => selectRow(row)}
              className="block w-full space-y-0.5 px-3 py-3 text-left sc-theme-row"
            >
              <span className="block truncate text-sm font-semibold text-ink">{title}</span>
              {summaryColumn ? <span className="block truncate font-mono text-xs text-ink-muted">{id}</span> : null}
              {sortValue !== undefined ? (
                <span className="block truncate text-xs text-ink-muted">
                  {sort.column}: {formatCell(sortValue)}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className={isDesktop ? "grid items-start gap-6 grid-cols-[minmax(0,1fr)_32rem]" : ""}>
      <section className="min-w-0 space-y-4">
        <div className="space-y-3 sc-theme-rule pb-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Table" htmlFor="sysadmin-table" className="min-w-0 flex-1 sm:max-w-xs">
              <Select
                id="sysadmin-table"
                value={table}
                onChange={(event) => openTable(event.target.value)}
                className="is-compact"
              >
                {tables.length === 0 ? <option value="">No tables found</option> : null}
                {tables.map((name) => (
                  <option key={name} value={name}>
                    {getBaseTableName(name)}
                  </option>
                ))}
              </Select>
            </Field>
            <button
              type="button"
              onClick={() => setShowControls((prev) => !prev)}
              className="sc-button text-sm sm:hidden"
              aria-expanded={showControls}
            >
              {showControls ? "Hide filter and sort" : appliedFilter ? "Filter on" : "Filter and sort"}
            </button>
          </div>
          <div className={`${showControls ? "grid" : "hidden"} gap-3 sm:grid sm:grid-cols-3 lg:grid-cols-6 xl:grid-cols-3 2xl:grid-cols-6`}>
            {filterControls}
          </div>
          {appliedFilter ? (
            <p className="text-xs text-ink-muted">
              Showing rows where <span className="font-mono">{appliedFilter.column}</span>{" "}
              {FILTER_OPS.find((op) => op.value === appliedFilter.op)?.label}
              {filterNeedsValue ? <> "<span className="font-mono">{appliedFilter.value}</span>"</> : null}.{" "}
              <button type="button" onClick={clearFilter} className="font-semibold text-[var(--sc-light-primary)] underline">
                Clear filter
              </button>
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted" aria-live="polite">
            {loading && rows.length === 0
              ? "Loading..."
              : total === null
                ? `${rows.length} rows`
                : `Rows ${firstRow.toLocaleString("en-GB")}–${lastRow.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0 || loading}
              className="sc-button text-sm"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => setPage((p) => p + 1)}
              disabled={!hasNext || loading}
              className="sc-button text-sm"
            >
              Next
            </button>
            <button type="button" onClick={() => setReloadToken((v) => v + 1)} disabled={loading} className="sc-button text-sm">
              {loading ? "Loading..." : "Refresh"}
            </button>
            <button type="button" onClick={startInsert} disabled={!table} className="sc-button is-primary text-sm">
              New row
            </button>
          </div>
        </div>

        {notice ? <div className="sc-alert is-success">{notice}</div> : null}
        {results}
      </section>

      {isDesktop ? (
        <aside className="sticky top-4 flex h-[calc(100vh-2rem)] min-h-[28rem] flex-col overflow-hidden rounded-md border border-border bg-white">
          {editorElement ?? (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-ink-muted">
              Select a row to view and edit it, or add a new row.
            </div>
          )}
        </aside>
      ) : editorElement ? (
        <EditorSheet onDismiss={closeEditor}>{editorElement}</EditorSheet>
      ) : null}
    </div>
  );
}
