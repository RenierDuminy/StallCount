import { useCallback, useEffect, useState } from "react";
import { getErrorLog, clearErrorLog, subscribeToErrorLog } from "../../components/ErrorBoundary";
import { BUILD_SHA, BUILD_TIME, checkBuildFreshness } from "../../services/buildInfo";

const SOURCE_LABELS = {
  render: "Render crash",
  "window.onerror": "Uncaught error",
  unhandledrejection: "Promise rejection",
};

function formatTimestamp(iso) {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso || "";
  return parsed.toLocaleTimeString("en-GB", { hour12: false });
}

// "Which build is this browser running, and is it the deployed one?" A stale
// service worker serving old code looks identical to a bad deploy from the UI.
function BuildIdentity() {
  const [freshness, setFreshness] = useState(null);
  const [checking, setChecking] = useState(false);

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      setFreshness(await checkBuildFreshness());
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    runCheck();
  }, [runCheck]);

  const stale = freshness?.stale === true;

  return (
    <section className="space-y-3">
      <div className="sc-theme-rule pb-2">
        <h2 className="text-h2 font-semibold text-ink">Build</h2>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-ink-muted">This browser runs</dt>
        <dd className="font-mono text-ink">{BUILD_SHA}</dd>
        <dt className="text-ink-muted">Built</dt>
        <dd className="text-ink">{formatTimestamp(BUILD_TIME)}</dd>
        <dt className="text-ink-muted">Deployed build</dt>
        <dd className="text-ink">
          {checking
            ? "Checking..."
            : stale
              ? <span className="font-semibold text-red-700">Stale: the server has {freshness.deployed}. Reload to update.</span>
              : freshness
                ? <span className="font-semibold text-[var(--sc-light-success)]">Up to date</span>
                : "Unknown (offline?)"}
        </dd>
      </dl>
      <button type="button" onClick={runCheck} className="sc-button text-sm" disabled={checking}>
        Check again
      </button>
    </section>
  );
}

function ErrorLogEntry({ entry }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetail = Boolean(entry.stack || entry.errorStack);

  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-red-800">
            {entry.name}
            {entry.count > 1 ? <span className="ml-2 text-xs font-semibold text-red-700">×{entry.count}</span> : null}
          </p>
          <p className="text-xs text-ink-muted">
            {SOURCE_LABELS[entry.source] ?? entry.source}
            {entry.route ? ` · ${entry.route}` : ""}
          </p>
        </div>
        <span className="shrink-0 text-xs text-ink-muted">{formatTimestamp(entry.timestamp)}</span>
      </div>
      <p className="break-words text-sm text-ink">{entry.message}</p>
      {hasDetail ? (
        <>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="text-xs font-semibold text-[var(--sc-light-primary)] underline"
          >
            {expanded ? "Hide details" : "Show details"}
          </button>
          {expanded ? (
            <div className="space-y-2">
              {entry.stack ? (
                <div>
                  <p className="text-xs font-semibold text-ink-muted">Component stack</p>
                  <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--sc-light-tint)] p-2 text-xs text-ink">
                    {entry.stack.trim()}
                  </pre>
                </div>
              ) : null}
              {entry.errorStack ? (
                <div>
                  <p className="text-xs font-semibold text-ink-muted">Error stack</p>
                  <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--sc-light-tint)] p-2 text-xs text-ink">
                    {entry.errorStack.trim()}
                  </pre>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

function ErrorLog() {
  const [log, setLog] = useState(() => [...getErrorLog()]);
  const [copied, setCopied] = useState(false);

  // The log mutates in place, so without a subscription the panel would only
  // ever show errors that happened before it mounted.
  useEffect(() => subscribeToErrorLog(setLog), []);

  const handleClear = () => {
    clearErrorLog();
    setCopied(false);
  };

  // Errors reset on reload, so there has to be a way to get them off the device
  // before that happens, e.g. into a bug report from a phone in the field.
  const handleCopy = async () => {
    const report = [
      `StallCount error report`,
      `Build: ${BUILD_SHA} (built ${BUILD_TIME})`,
      `User agent: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
      `Captured: ${log.length} error(s)`,
      "",
      ...log.map((entry, i) =>
        [
          `#${i + 1} [${SOURCE_LABELS[entry.source] ?? entry.source}] ${entry.name}` +
            (entry.count > 1 ? ` (x${entry.count})` : ""),
          `  when:  ${entry.timestamp}`,
          `  route: ${entry.route || "unknown"}`,
          `  error: ${entry.message}`,
          entry.errorStack ? `  stack:\n${entry.errorStack.trim()}` : "",
          entry.stack ? `  component stack:\n${entry.stack.trim()}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      ),
    ].join("\n");

    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard is blocked outside secure contexts; fall back to the console
      // so the report is still retrievable.
      console.info(report);
      window.alert("Clipboard unavailable. Report written to the browser console.");
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3 sc-theme-rule pb-2">
        <div className="space-y-1">
          <h2 className="text-h2 font-semibold text-ink">Errors this session</h2>
          <p className="text-sm text-ink-muted">
            Render crashes, uncaught errors and promise rejections in this browser. Cleared on a full reload.
          </p>
        </div>
        {log.length ? (
          <div className="flex gap-2">
            <button type="button" onClick={handleCopy} className="sc-button text-sm">
              {copied ? "Copied" : "Copy report"}
            </button>
            <button type="button" onClick={handleClear} className="sc-button text-sm">
              Clear
            </button>
          </div>
        ) : null}
      </div>
      {log.length === 0 ? (
        <p className="text-sm text-ink-muted">No errors recorded.</p>
      ) : (
        <ul className="divide-y divide-[var(--sc-divider)]">
          {log.map((entry) => (
            <ErrorLogEntry key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  );
}

export default function DiagnosticsPanel() {
  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <ErrorLog />
      <BuildIdentity />
    </div>
  );
}
