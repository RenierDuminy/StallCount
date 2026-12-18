import { useMemo, useState } from "react";
import { Card, Panel } from "../../components/ui/primitives";
import { MATCH_LOG_EVENT_CODES } from "../../services/matchLogService";
import { sortPlayersByName, formatPlayerLabel } from "../../utils/playerList";

const LIGHT_INPUT_CLASS =
  "rounded-lg border border-[var(--sc-surface-light-border)] bg-white px-3 py-1.5 text-sm text-[var(--sc-surface-light-ink)] focus:border-[var(--sc-border-strong)] focus:outline-none";

const SCORING_CODES = new Set([MATCH_LOG_EVENT_CODES.SCORE, MATCH_LOG_EVENT_CODES.CALAHAN]);

const POSSESSION_CODES = new Set([MATCH_LOG_EVENT_CODES.TURNOVER, MATCH_LOG_EVENT_CODES.BLOCK]);

const REASON_MAX_LENGTH = 100;

// Grouped the way the scorekeeper console groups its own controls (score entry,
// possession, timing, breaks) rather than as one flat alphabetical list — a
// director reaching for "Timeout" scans one row instead of the whole vocabulary.
const EVENT_TYPE_GROUPS = [
  { label: "Score", codes: [MATCH_LOG_EVENT_CODES.SCORE, MATCH_LOG_EVENT_CODES.CALAHAN] },
  { label: "Possession", codes: [MATCH_LOG_EVENT_CODES.TURNOVER, MATCH_LOG_EVENT_CODES.BLOCK] },
  {
    label: "Timeout",
    codes: [MATCH_LOG_EVENT_CODES.TIMEOUT_START, MATCH_LOG_EVENT_CODES.TIMEOUT_END],
  },
  {
    label: "Halftime",
    codes: [MATCH_LOG_EVENT_CODES.HALFTIME_START, MATCH_LOG_EVENT_CODES.HALFTIME_END],
  },
  {
    label: "Stoppage",
    codes: [MATCH_LOG_EVENT_CODES.STOPPAGE_START, MATCH_LOG_EVENT_CODES.STOPPAGE_END],
  },
  {
    label: "Match",
    codes: [MATCH_LOG_EVENT_CODES.MATCH_START, MATCH_LOG_EVENT_CODES.MATCH_END],
  },
];

function formatDateTime(value) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "";
  return new Date(parsed).toLocaleString();
}

// <input type="datetime-local"> wants "YYYY-MM-DDTHH:mm:ss" in local time, not
// the UTC ISO string the log stores — converting through UTC fields here would
// silently shift the picker by the viewer's offset every time it opened.
function toDateTimeLocalValue(iso) {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const date = new Date(parsed);
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function fromDateTimeLocalValue(value) {
  if (!value) return null;
  // new Date parses this form as local time, matching what the input displayed.
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

// Renders a millisecond gap as seconds to one decimal place, dropping the
// decimal when it's a whole number so "2s" doesn't read as "2.0s".
function formatGapSeconds(ms) {
  const seconds = Math.abs(ms) / 1000;
  const rounded = Math.round(seconds * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}s`;
}

/**
 * Add/edit form for a single match log entry.
 *
 * Scorer and assist options are drawn from the two rosters plus any player
 * already referenced by this match's logs ("strays"). Without the strays a
 * player who has since left the roster would render as an empty selection and
 * be silently cleared the moment the form was saved.
 */
export default function MatchCorrectionEditor({
  state,
  match,
  rosters,
  eventDefinitions,
  // Who logged the entry (set by the database; shown, never editable).
  loggedBy = null,
  saving,
  onCancel,
  onSubmit,
}) {
  const isEdit = state.mode === "edit";
  const log = state.log ?? null;

  const [eventCode, setEventCode] = useState(
    log?.eventCode || MATCH_LOG_EVENT_CODES.SCORE,
  );
  const [teamId, setTeamId] = useState(log?.teamId ?? match?.team_a?.id ?? "");
  const [scorerId, setScorerId] = useState(log?.scorerId ?? "");
  const [assistId, setAssistId] = useState(log?.assistId ?? "");
  const [reason, setReason] = useState("");
  const [createdAt, setCreatedAt] = useState(state.createdAt ?? null);
  const [timeError, setTimeError] = useState("");

  const teamAId = match?.team_a?.id ?? null;
  const teamBId = match?.team_b?.id ?? null;

  // Adding a turnover or block: the team follows possession at the insert
  // point (`state.possessionTeamId`, the side holding the disc). A turnover is
  // logged on the team that had the disc, a block on the defending side. The
  // team can still be changed by hand.
  const handleEventCodeChange = (code) => {
    setEventCode(code);
    if (isEdit || !state.possessionTeamId) return;
    let nextTeamId = null;
    if (code === MATCH_LOG_EVENT_CODES.TURNOVER) {
      nextTeamId = state.possessionTeamId;
    } else if (code === MATCH_LOG_EVENT_CODES.BLOCK) {
      nextTeamId = state.possessionTeamId === teamAId ? teamBId ?? "" : teamAId ?? "";
    }
    if (nextTeamId !== null && nextTeamId !== teamId) {
      setTeamId(nextTeamId);
      // As when the team is changed by hand: the old side's players no longer fit.
      setScorerId("");
      setAssistId("");
    }
  };

  // Bounds come from this entry's neighbours in the timeline (see openInsertEditor /
  // openEditEditor in the panel) — there is no point-number column, so created_at is
  // the only thing that fixes an entry's position, and letting the picker drift past
  // a neighbour would silently reorder the log.
  // Editing is not bounded: the entry may move anywhere in the log, and
  // `placement` says where the chosen time puts it (`state.otherLogs`, every
  // other entry). Inserting stays bounded to its slot (minTime / maxTime).
  const otherTimes = useMemo(
    () =>
      (state.otherLogs ?? [])
        .map((entry) => ({ entry, at: Date.parse(entry.timestamp) }))
        .filter((item) => Number.isFinite(item.at))
        .sort((a, b) => a.at - b.at),
    [state.otherLogs],
  );
  const placement = useMemo(() => {
    if (!state.otherLogs) return null;
    const ms = Date.parse(createdAt);
    if (!Number.isFinite(ms)) return null;
    let previous = null;
    let next = null;
    otherTimes.forEach((item) => {
      if (item.at < ms) previous = item;
      else if (item.at > ms && !next) next = item;
    });
    return {
      previous,
      next,
      clash: otherTimes.some((item) => item.at === ms),
      moved:
        (previous?.entry.id ?? null) !== (state.originalPreviousId ?? null) ||
        (next?.entry.id ?? null) !== (state.originalNextId ?? null),
    };
  }, [createdAt, otherTimes, state.otherLogs, state.originalPreviousId, state.originalNextId]);
  const minBoundMs = placement
    ? placement.previous?.at ?? null
    : Number.isFinite(Date.parse(state.minTime)) ? Date.parse(state.minTime) : null;
  const maxBoundMs = placement
    ? placement.next?.at ?? null
    : Number.isFinite(Date.parse(state.maxTime)) ? Date.parse(state.maxTime) : null;

  const knownCodes = useMemo(
    () => new Set((eventDefinitions ?? []).map((definition) => definition.code)),
    [eventDefinitions],
  );

  const playerOptions = useMemo(() => {
    const base = teamId === teamBId ? rosters.teamB : teamId === teamAId ? rosters.teamA : [];
    const merged = new Map();
    [...base, ...(rosters.strays ?? [])].forEach((player) => {
      if (player?.id) merged.set(player.id, player);
    });
    return sortPlayersByName(Array.from(merged.values()));
  }, [rosters, teamId, teamAId, teamBId]);

  const isScoring = SCORING_CODES.has(eventCode);
  const isCallahan = eventCode === MATCH_LOG_EVENT_CODES.CALAHAN;
  // Turnovers and blocks name one player (actor_id), as the console logs them:
  // the thrower for a turnover, the defender for a block, from the entry's team.
  const isPossession = POSSESSION_CODES.has(eventCode);
  const actorId = isScoring || isPossession ? scorerId || null : null;

  const handleTimeChange = (value) => {
    const iso = fromDateTimeLocalValue(value);
    if (!iso) {
      setCreatedAt(null);
      setTimeError("Enter a valid date and time.");
      return;
    }
    const ms = Date.parse(iso);
    if (state.otherLogs) {
      // Free move: only an exact clash with another entry is refused (two
      // entries at one time would have no order).
      const clash = otherTimes.some((item) => item.at === ms);
      setTimeError(clash ? "Another entry has this exact time. Choose a different second." : "");
    } else if (minBoundMs != null && ms <= minBoundMs) {
      setTimeError(`Must be after ${formatDateTime(state.minTime)}.`);
    } else if (maxBoundMs != null && ms >= maxBoundMs) {
      setTimeError(`Must be before ${formatDateTime(state.maxTime)}.`);
    } else {
      setTimeError("");
    }
    setCreatedAt(iso);
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (timeError || !createdAt) return;

    if (isEdit) {
      // Pass keys explicitly so the service's hasOwnProperty guards clear a value
      // when it is blanked, rather than leaving the old one in place.
      const updates = {
        eventTypeCode: eventCode,
        teamId: teamId || null,
        actorId,
        secondaryActorId: isScoring && !isCallahan ? assistId || null : null,
        createdAt: createdAt !== log?.timestamp ? createdAt : undefined,
      };
      onSubmit({ mode: "edit", logId: log.id, updates, before: log, reason });
      return;
    }

    onSubmit({
      mode: "insert",
      input: {
        matchId: match.id,
        eventTypeCode: eventCode,
        teamId: teamId || null,
        actorId,
        secondaryActorId: isScoring && !isCallahan ? assistId || null : null,
        createdAt,
      },
      reason,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <Card
        variant="light"
        className="max-h-[90vh] w-full max-w-xl space-y-3 overflow-y-auto p-4"
      >
        <div>
          <h3 className="text-base font-semibold text-[var(--sc-surface-light-ink)]">
            {isEdit ? "Edit log entry" : "Add log entry"}
          </h3>
          <p className="mt-1 text-xs text-[var(--sc-surface-light-ink)]/70">
            {isEdit
              ? `Recorded at ${formatDateTime(log?.timestamp)}${loggedBy ? ` · Logged by ${loggedBy}` : ""}`
              : `Will be inserted ${state.anchorLabel}`}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
              Event type
            </p>
            {/* Pill grid, matching the tap-target style of the scorekeeper console's
                own event controls instead of a plain text dropdown. Two columns from
                sm up, where there's room to show more groups without scrolling. */}
            <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
              {EVENT_TYPE_GROUPS.map((group) => {
                const availableCodes = group.codes.filter((code) => knownCodes.has(code));
                if (!availableCodes.length) return null;
                return (
                  <div
                    key={group.label}
                    className="rounded-lg border border-[var(--sc-surface-light-border)] p-2"
                  >
                    <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/50">
                      {group.label}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {availableCodes.map((code) => (
                        <button
                          key={code}
                          type="button"
                          onClick={() => handleEventCodeChange(code)}
                          aria-pressed={eventCode === code}
                          className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                            eventCode === code
                              ? "border-light-primary bg-light-primary text-white"
                              : "border-[var(--sc-surface-light-border)] bg-white text-[var(--sc-surface-light-ink)] hover:border-light-primary/60"
                          }`}
                        >
                          {code}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
              Team
            </p>
            <select
              value={teamId}
              onChange={(event) => {
                setTeamId(event.target.value);
                // The roster changes with the team, so a player from the old side
                // would no longer be a valid choice.
                setScorerId("");
                setAssistId("");
              }}
              className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
            >
              <option value="">Unassigned</option>
              {teamAId ? <option value={teamAId}>{match.team_a?.name || "Team A"}</option> : null}
              {teamBId ? <option value={teamBId}>{match.team_b?.name || "Team B"}</option> : null}
            </select>
          </div>

          {isScoring ? (
            <>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
                  Scorer
                </p>
                <select
                  value={scorerId}
                  onChange={(event) => setScorerId(event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  <option value="">No scorer recorded</option>
                  {playerOptions.map((player) => (
                    <option key={player.id} value={player.id}>
                      {formatPlayerLabel(player)}
                    </option>
                  ))}
                </select>
              </div>

              {!isCallahan ? (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
                    Assist
                  </p>
                  <select
                    value={assistId}
                    onChange={(event) => setAssistId(event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                  >
                    <option value="">No assist recorded</option>
                    {playerOptions
                      .filter((player) => player.id !== scorerId)
                      .map((player) => (
                        <option key={player.id} value={player.id}>
                          {formatPlayerLabel(player)}
                        </option>
                      ))}
                  </select>
                </div>
              ) : (
                <Panel
                  variant="light"
                  className="border border-sky-200 bg-sky-50 p-2 text-xs text-sky-800"
                >
                  A Callahan is caught in the opposing end zone off a turnover, so it carries no
                  assist.
                </Panel>
              )}
            </>
          ) : null}

          {isPossession ? (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
                Player
              </p>
              <select
                value={scorerId}
                onChange={(event) => setScorerId(event.target.value)}
                className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
              >
                <option value="">No player recorded</option>
                {playerOptions.map((player) => (
                  <option key={player.id} value={player.id}>
                    {formatPlayerLabel(player)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
              Time
            </p>
            <input
              type="datetime-local"
              step="1"
              value={toDateTimeLocalValue(createdAt)}
              min={state.minTime ? toDateTimeLocalValue(state.minTime) : undefined}
              max={state.maxTime ? toDateTimeLocalValue(state.maxTime) : undefined}
              onChange={(event) => handleTimeChange(event.target.value)}
              className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
            />
            <p className="mt-1 text-xs text-[var(--sc-surface-light-ink)]/60">
              {(() => {
                const createdAtMs = Number.isFinite(Date.parse(createdAt)) ? Date.parse(createdAt) : null;
                const afterPrevious =
                  createdAtMs != null && minBoundMs != null
                    ? `${formatGapSeconds(createdAtMs - minBoundMs)} after previous`
                    : null;
                const beforeNext =
                  createdAtMs != null && maxBoundMs != null
                    ? `${formatGapSeconds(maxBoundMs - createdAtMs)} before next event`
                    : null;
                if (afterPrevious && beforeNext) return `${afterPrevious} and ${beforeNext}.`;
                if (afterPrevious) return `${afterPrevious}.`;
                if (beforeNext) return `${beforeNext}.`;
                return "Position in the log is set entirely by this timestamp.";
              })()}
            </p>
            {placement?.moved && !timeError ? (
              <p className="mt-1 text-xs font-semibold text-[var(--sc-surface-light-ink)]">
                {placement.previous
                  ? `Moves this entry after ${placement.previous.entry.eventDescription} (${formatDateTime(placement.previous.entry.timestamp)}).`
                  : `Moves this entry to the start of the log.`}
              </p>
            ) : null}
            {timeError ? <p className="mt-1 text-xs font-semibold text-rose-600">{timeError}</p> : null}
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
              Reason <span className="normal-case font-normal opacity-70">(optional)</span>
            </p>
            <input
              type="text"
              value={reason}
              onChange={(event) => setReason(event.target.value.slice(0, REASON_MAX_LENGTH))}
              maxLength={REASON_MAX_LENGTH}
              placeholder="Why this entry is being changed"
              className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
            />
            <p className="mt-1 flex justify-between text-xs text-[var(--sc-surface-light-ink)]/60">
              <span>Stored in the audit log. Match logs keep no edit history of their own.</span>
              <span className="shrink-0 pl-2 tabular-nums">
                {reason.length}/{REASON_MAX_LENGTH}
              </span>
            </p>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className="sc-button" onClick={onCancel} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="sc-button" disabled={saving || !!timeError || !createdAt}>
              {saving ? "Saving..." : isEdit ? "Save changes" : "Add entry"}
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}
