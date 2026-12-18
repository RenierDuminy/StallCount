// The lines that say who is scoring this match (see `part` below), and
// the takeover dialog (TODO §25; state from useMatchScoringRole). Nothing
// shows for a scorekeeper alone on their match, or when the database has no
// scorekeeper rules yet.
//
// Each bar names the other scorekeeper once, through scorekeeperName
// (displayProfileName, as the tournament director's crew list does: a name if
// the profile has one, never an email).
import { useState } from "react";
import { SCORING_ROLES, scorekeeperName } from "./useMatchScoringRole";

function formatClockTime(value) {
  const time = value ? new Date(value) : null;
  if (!time || Number.isNaN(time.getTime())) return null;
  return time.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function formatLastSeen(value, now) {
  const seen = Date.parse(value);
  if (!Number.isFinite(seen)) return "has not opened the console";
  const minutes = Math.floor((now - seen) / 60000);
  if (minutes < 1) return "on the console now";
  if (minutes < 60) return `last seen ${minutes} min ago`;
  return `last seen at ${formatClockTime(value)}`;
}

function joinNames(entries) {
  const names = entries.map(scorekeeperName);
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// The takeover dialog's list: the primary first, then you (when you are not
// the primary), then everyone else alphabetically by the name shown.
function orderScorekeepers(entries = []) {
  const rank = (entry) => (entry.isPrimary ? 0 : entry.isYou ? 1 : 2);
  return [...entries].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      scorekeeperName(a).localeCompare(scorekeeperName(b), "en-GB", { sensitivity: "base" }),
  );
}

/**
 * `part` picks which line this instance draws, so the view can place them
 * apart: "others" is the primary's "Also on this match" line (under the
 * header); "notPrimary" is the secondary's or staff's "You are not the primary
 * scorekeeper" bar with its takeover dialog (between the score and the log).
 */
export default function ScorekeeperRoleBar({ scoring, part }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  if (!scoring?.supported || !scoring.role) return null;

  const { role, primaryName, primarySince, othersPresent, handover } = scoring;
  const since = formatClockTime(primarySince);
  const handoverAt = handover ? formatClockTime(handover.at) : null;

  const openDialog = () => {
    setOpenedAt(Date.now());
    setDialogOpen(true);
    void scoring.refreshScorekeepers?.();
  };

  const confirmTakeOver = async () => {
    const ok = await scoring.takeOver();
    if (ok) setDialogOpen(false);
  };

  const notPrimary = role === SCORING_ROLES.SECONDARY || role === SCORING_ROLES.STAFF;
  if (notPrimary !== (part === "notPrimary")) return null;

  let bar = null;
  if (role === SCORING_ROLES.SECONDARY) {
    bar = (
      <div
        role="status"
        className="flow-root rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
      >
        {/* Floated first, so the text runs beside it and on underneath. */}
        <button
          type="button"
          onClick={openDialog}
          aria-label="Take over scoring"
          className="float-right mb-1 ml-2 w-min rounded-xl bg-[#0f5132] px-3 py-1 text-center text-sm leading-tight font-semibold text-white transition hover:bg-[#0a3b24]"
        >
          Take over
        </button>
        <p className="font-semibold">
          {handover
            ? `${handover.byName} took over scoring${handoverAt ? ` at ${handoverAt}` : ""}. `
            : `You are not the primary scorekeeper (${primaryName} is${since ? `, since ${since}` : ""}). `}
          You can correct entries, but not add or delete them.
        </p>
      </div>
    );
  } else if (role === SCORING_ROLES.STAFF) {
    bar = (
      <div
        role="status"
        className="flow-root rounded-2xl bg-red-700 px-3 py-2 text-sm text-white"
      >
        <button
          type="button"
          onClick={openDialog}
          aria-label="Take over scoring"
          className="float-right mb-1 ml-2 w-min rounded-xl bg-white px-3 py-1 text-center text-sm leading-tight font-semibold text-red-800 transition hover:bg-red-50"
        >
          Take over
        </button>
        <p className="font-semibold">
          You are not the primary scorekeeper ({primaryName} is). As tournament staff you can still log
          and correct entries.
        </p>
      </div>
    );
  } else if (othersPresent.length > 0) {
    bar = (
      <p role="status" className="rounded-2xl bg-red-700 px-3 py-2 text-sm font-semibold text-white">
        Also on this match: {joinNames(othersPresent)}. You are the primary scorekeeper: only you add
        entries.
      </p>
    );
  }

  return (
    <>
      {bar}
      {dialogOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-2 py-3 backdrop-blur-[2px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="take-over-title"
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-y-auto rounded-[16px] bg-white p-4"
          >
            {/* Only the list of scorekeepers shrinks: when the popup would be
                taller than the screen, the list scrolls and the rest stays. */}
            <div className="mb-2 flex shrink-0 items-start justify-between">
              <h3 id="take-over-title" className="text-2xl font-semibold text-[#0f5132]">
                Take over scoring?
              </h3>
              <button
                type="button"
                onClick={() => setDialogOpen(false)}
                aria-label="Close"
                disabled={scoring.takingOver}
                className="text-2xl font-semibold text-[#0f5132] transition hover:text-[#083b24] disabled:cursor-not-allowed disabled:opacity-40"
              >
                X
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-3 text-sm text-slate-800">
              <p className="shrink-0">
                You become the primary scorekeeper: from now on only you add and delete entries,
                and {primaryName} can only correct them.
              </p>
              {/* Rows straight on the popup, full width, with only a rule
                  between them: large enough to read outdoors. */}
              <ul className="min-h-20 divide-y divide-slate-200 overflow-y-auto border-y border-slate-200">
                {orderScorekeepers(scoring.scorekeepers).map((entry) => (
                  <li key={entry.userId} className="flex items-center gap-3 py-3">
                    <span
                      className={`w-20 shrink-0 rounded-full px-2 py-0.5 text-center text-xs font-semibold ${
                        entry.isPrimary ? "bg-[#0f5132] text-white" : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {entry.isPrimary ? "Primary" : "Additional"}
                    </span>
                    <div className="min-w-0">
                      <p className="wrap-break-word text-base font-semibold leading-tight text-slate-900">
                        {scorekeeperName(entry)}
                        {entry.isYou ? " (you)" : ""}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-600">
                        {entry.isYou ? "on the console now" : formatLastSeen(entry.lastSeenAt, openedAt)} ·{" "}
                        {entry.entries} {entry.entries === 1 ? "entry" : "entries"}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="shrink-0 rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 font-semibold text-amber-900">
                Agree it with {primaryName} first if you can. Entries still waiting on their phone
                (no signal) are added when it reconnects, unless the match has been closed out by
                then. Check the log for doubles.
              </p>
              {scoring.takeOverError && (
                <p className="shrink-0 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                  {scoring.takeOverError}
                </p>
              )}
              <div className="grid shrink-0 grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDialogOpen(false)}
                  disabled={scoring.takingOver}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmTakeOver}
                  disabled={scoring.takingOver}
                  className="rounded-full bg-[#0f5132] px-4 py-2 font-semibold text-white transition hover:bg-[#0a3b24] disabled:opacity-60"
                >
                  {scoring.takingOver ? "Taking over..." : "Take over"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
