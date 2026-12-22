import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getErrorLog, subscribeToErrorLog } from "../components/ErrorBoundary";
import SeasonReportPanel from "../components/SeasonReportPanel";
import { SectionShell } from "../components/ui/primitives";
import usePersistentState from "../hooks/usePersistentState";
import { getEventsList } from "../services/leagueService";
import { describeError } from "../utils/errorMessages";
import ApiClientsPanel from "./sysAdmin/ApiClientsPanel";
import PlayerMergePanel from "./sysAdmin/PlayerMergePanel";
import AccessControlPanel from "./sysAdmin/AccessControlPanel";
import CustomScriptsPanel from "./sysAdmin/CustomScriptsPanel";
import DataBrowser from "./sysAdmin/DataBrowser";
import DiagnosticsPanel from "./sysAdmin/DiagnosticsPanel";

const TABS = [
  { key: "data", label: "Data" },
  { key: "diagnostics", label: "Diagnostics" },
  { key: "season-report", label: "Season report" },
  { key: "api-keys", label: "API keys" },
  { key: "player-merge", label: "Player de-duplication" },
  { key: "access", label: "Access control" },
  { key: "scripts", label: "Custom scripts" },
];
const TAB_KEYS = new Set(TABS.map((tab) => tab.key));

function SeasonReportTab() {
  const [events, setEvents] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    getEventsList(500)
      .then((rows) => {
        if (active) setEvents(rows ?? []);
      })
      .catch((err) => {
        if (active) setError(describeError(err, { action: "Load events", technical: true }));
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-4">
      {error ? <div className="sc-alert is-error">{error}</div> : null}
      <SeasonReportPanel events={events} />
    </div>
  );
}

/**
 * Direct read and write access to every table, for admins only (the route
 * requires admin_override). The last line of defence: everything else in the
 * app should be fixed with its own tool first.
 */
export default function SysAdminPage() {
  const [storedTab, setTab] = usePersistentState("stallcount:sysadmin:tab", "data");
  const tab = TAB_KEYS.has(storedTab) ? storedTab : "data";
  const [errorCount, setErrorCount] = useState(() => getErrorLog().length);

  // The site's error banner stays hidden on this page, so the tab says when
  // errors have been caught.
  useEffect(() => subscribeToErrorLog((log) => setErrorCount(log.length)), []);

  return (
    <div className="sc-theme-light min-h-screen pb-16 text-ink">
      <div className="sc-theme-band">
        <SectionShell as="header" className="w-full max-w-none space-y-3 py-4 sm:py-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-h2 font-semibold text-ink">System admin</h1>
              <p className="max-w-3xl text-sm text-ink-muted">
                Read and change any table in the database directly. Changes take effect at once and skip the
                app&apos;s own checks, so use this only when no other tool can make the fix.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link to="/admin" className="sc-button text-sm">
                Admin tools
              </Link>
              {/* Dev server only: these pages are not in the production build. */}
              {import.meta.env.DEV ? (
                <>
                  <Link to="/admin/system/notification-preview" className="sc-button text-sm">
                    Notification preview
                  </Link>
                  <Link to="/admin/system/scorekeeper-preview" className="sc-button text-sm">
                    Scorekeeper preview
                  </Link>
                </>
              ) : null}
            </div>
          </div>
        </SectionShell>
      </div>

      <SectionShell as="main" className="w-full max-w-none space-y-5 py-4 sm:py-5">
        <div className="flex gap-5 overflow-x-auto border-b border-border" role="tablist" aria-label="System admin">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => setTab(item.key)}
              className={`-mb-px shrink-0 border-b-2 py-2 text-sm font-semibold ${
                tab === item.key ? "border-[var(--sc-light-primary)] text-ink" : "border-transparent text-ink-muted"
              }`}
            >
              {item.label}
              {item.key === "diagnostics" && errorCount > 0 ? (
                <span className="ml-1.5 rounded-full bg-red-700 px-1.5 py-0.5 text-xs font-semibold text-white">
                  {errorCount}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        {tab === "data" ? <DataBrowser /> : null}
        {tab === "diagnostics" ? <DiagnosticsPanel /> : null}
        {tab === "season-report" ? <SeasonReportTab /> : null}
        {tab === "api-keys" ? <ApiClientsPanel /> : null}
        {tab === "player-merge" ? <PlayerMergePanel /> : null}
        {tab === "access" ? <AccessControlPanel /> : null}
        {tab === "scripts" ? <CustomScriptsPanel /> : null}
      </SectionShell>
    </div>
  );
}
