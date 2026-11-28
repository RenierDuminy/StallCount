// "A new version is available" offer, shown on every page except the scoring
// consoles, where appUpdater.js applies an update by itself (deferred while a
// match is live). Before 2026-11-28 every page reloaded on its own.
import { useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { applyWaitingUpdate, isUpdateAvailable, subscribeUpdateAvailable } from "../services/appUpdater";

const SCORING_PATH_PREFIXES = ["/scorekeeper", "/admin/scrimmage"];

export default function UpdateToast() {
  const available = useSyncExternalStore(subscribeUpdateAvailable, isUpdateAvailable, () => false);
  const { pathname } = useLocation();
  // "Later" hides it for this visit; the new version starts next time anyway.
  const [dismissed, setDismissed] = useState(false);

  if (!available || dismissed) return null;
  if (SCORING_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-border-strong bg-surface px-4 py-3 text-sm text-ink shadow-lg"
    >
      <span>A new version of StallCount is available.</span>
      <span className="flex shrink-0 items-center gap-2">
        <button type="button" className="text-ink-muted hover:text-ink" onClick={() => setDismissed(true)}>
          Later
        </button>
        <button type="button" className="sc-button" onClick={applyWaitingUpdate}>
          Refresh
        </button>
      </span>
    </div>
  );
}
