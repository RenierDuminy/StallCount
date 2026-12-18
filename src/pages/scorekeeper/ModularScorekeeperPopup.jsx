import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { MATCH_LOG_EVENT_CODES } from "../../services/matchLogService";
import { CALAHAN_ASSIST_VALUE, SCORE_NA_PLAYER_VALUE } from "./scorekeeperConstants";
import { formatClock, formatMatchLabel } from "./scorekeeperUtils";
import { resolveScorekeeperFormat } from "./scorekeeperFormats";
import { sortPlayersByName } from "../../utils/playerList";

const SIMPLE_EVENT_DELETE_ONLY_CODES = new Set([
  MATCH_LOG_EVENT_CODES.HALFTIME_START,
  MATCH_LOG_EVENT_CODES.HALFTIME_END,
  MATCH_LOG_EVENT_CODES.STOPPAGE_START,
  MATCH_LOG_EVENT_CODES.STOPPAGE_END,
]);

export function ResumeSessionSection({
  candidate,
  handled,
  busy,
  error,
  onResume,
  onDiscard,
  className = "",
}) {
  if (!candidate || handled) return null;

  return (
    <section
      className={`rounded-2xl border border-[#0f5132]/20 bg-white/80 p-3 text-left text-sm text-[#0f5132] ${className}`}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        Resume previous session
      </p>
      <p className="mt-2">
        Saved{" "}
        {candidate.updatedAt
          ? new Date(candidate.updatedAt).toLocaleString()
          : "recently"}.
      </p>
      {error && (
        <p className="mt-2 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </p>
      )}
      <div className="mt-3 rounded-2xl border border-[#0f5132]/20 bg-[#ecfdf3] p-3 text-xs">
        <p className="font-semibold uppercase tracking-wide text-[#0f5132]/70">
          Snapshot
        </p>
        <p>
          Score: {candidate?.score?.a ?? 0} - {candidate?.score?.b ?? 0}
        </p>
        <p>
          Game clock: {formatClock(candidate?.timer?.seconds ?? 0)}
          {candidate?.timer?.running ? " (running)" : ""}
        </p>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          onClick={onResume}
          disabled={busy}
          className="inline-flex w-full items-center justify-center rounded-full bg-[#0f5132] px-4 py-2 text-white transition hover:bg-[#0a3b24] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? "Loading..." : "Resume session"}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          disabled={busy}
          className="inline-flex w-full items-center justify-center rounded-full border border-[#0f5132]/40 px-4 py-2 font-semibold text-[#0f5132] transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
        >
          Start new
        </button>
      </div>
    </section>
  );
}

export function ScorekeeperPopups({
  resume = {},
  setup = {},
  possession = {},
  possessionDelete = {},
  endMatch = {},
  time = {},
  score = {},
  simpleEvent = {},
}) {
  const { candidate, handled, busy, error, onResume, onDiscard } = resume;
  const {
    open: setupOpen,
    title: setupTitle = "Match setup",
    onClose: onSetupClose,
    onBack: onSetupBack,
    onSubmit: onSetupSubmit,
    onResetSettings: onSetupResetSettings,
    settingsSavedAt: setupSettingsSavedAt,
    events = [],
    eventsLoading,
    eventsError,
    selectedEventId,
    onSelectEvent,
    onSelectMatch,
    matches = [],
    matchesLoading,
    matchesError,
    selectedMatchId,
    onRefreshMatches,
    rules = {},
    setRules,
    setupForm = {},
    setSetupForm,
    teamAId,
    teamBId,
    displayTeamA: setupDisplayTeamA,
    displayTeamB: setupDisplayTeamB,
    isAbbaEnabled,
    initialising,
    selectedMatch,
    isStartMatchReady,
    error: setupError,
    // The scrimmage console: its own fields (teams, rosters) replace the event
    // and match pickers, and the submit button carries its own label.
    scrimmageFields = null,
    submitLabel = null,
    scoringNotice = null,
    showAdminLink = true,
  } = setup;
  // The format arrives as an explicit prop. The legacy popup inferred it by
  // testing whether the modal *title* contained "5v5", so renaming a title
  // silently changed which fields rendered.
  const setupFormat = resolveScorekeeperFormat(setup?.format);
  const advancedRuleFieldsEditable = setupFormat.flags.advancedRuleFieldsEditable;
  // Which cap targets this format offers, rendered from the flag rather than
  // hardcoded in the markup. Every mode listed there is implemented by the cap
  // logic — assertFormatShape fails the build otherwise.
  const capTargetModes = setupFormat.flags.capTargetModes;
  const CAP_TARGET_MODE_LABELS = {
    none: "None",
    addOneToHighest: "Highest + 1",
  };
  const renderCapTargetOptions = () =>
    capTargetModes.map((mode) => (
      <option key={mode} value={mode}>
        {CAP_TARGET_MODE_LABELS[mode] || mode}
      </option>
    ));
  // Casual hides the advanced rule fields to keep setup short. Named after the
  // flag, not the format, so a third format switching the same fields off does
  // not need a second boolean here. A hidden field still applies — it just keeps
  // whatever the event supplied.
  const hideAdvancedRuleFields = !advancedRuleFieldsEditable;
  const {
    open: possessionOpen,
    onClose: onPossessionClose,
    pendingTeam: pendingPossessionTeam,
    displayTeamA: possessionDisplayTeamA,
    displayTeamB: possessionDisplayTeamB,
    result: possessionResult,
    onResultChange: onPossessionResultChange,
    allowBlock: possessionAllowBlock = true,
    activeActorOptions = [],
    actorId: possessionActorId,
    onActorSelect: onPossessionActorSelect,
    editRef: possessionEditRef,
    onOpenDelete: onPossessionDeleteOpen,
  } = possession;
  const {
    open: possessionDeleteOpen,
    onClose: onPossessionDeleteClose,
    onDelete: onPossessionDelete,
  } = possessionDelete;
  const {
    open: endMatchOpen,
    busy: endMatchBusy,
    onClose: onEndMatchClose,
    onConfirm: onEndMatchConfirm,
    // Formats without spirit scoring return to the menu instead, so the prompt
    // must not promise a step that will not happen.
    spiritScores: endMatchSpiritScores = true,
    // Scrimmage: the match report first, then the confirmation.
    onOpenReport: onEndMatchOpenReport = null,
  } = endMatch;
  const {
    open: timeOpen,
    onClose: onTimeClose,
    stoppageActive,
    halftimeBreakActive,
    halftimeDisabled,
    halftimeTypeLabel,
    halftimeManualClosureRequired = false,
    onHalfTime,
    onForceEndHalftime,
    onTimeout,
    remainingTimeouts = { A: 0, B: 0 },
    displayTeamA: timeDisplayTeamA,
    displayTeamB: timeDisplayTeamB,
    displayTeamAShort,
    displayTeamBShort,
    halfRemainingLabel,
    onGameStoppage,
    timerRunning,
    onToggleTimer,
  } = time;
  const {
    state: scoreModalState,
    onClose: onScoreClose,
    onSubmit: onScoreSubmit,
    onDelete: onScoreDelete,
    isFormValid: isScoreFormValid,
    scorerAssistClash,
    form: scoreForm = {},
    setForm: setScoreForm,
    rosterOptions = [],
    displayTeamA: scoreDisplayTeamA,
    displayTeamB: scoreDisplayTeamB,
    isRuleB: scoreIsRuleB = false,
    genderLine: scoreGenderLine = null,
    setGenderLine: setScoreGenderLine,
  } = score;
  // Rule B: a new score cannot be logged until the point's gender line is set.
  const needsGenderLine =
    scoreIsRuleB && scoreModalState?.mode !== "edit" && !scoreGenderLine;
  const {
    state: simpleEventState,
    setState: setSimpleEventState,
    onClose: onSimpleEventClose,
    onSubmit: onSimpleEventSubmit,
    onDelete: onSimpleEventDelete,
    displayTeamA: simpleEventDisplayTeamA,
    displayTeamB: simpleEventDisplayTeamB,
  } = simpleEvent;

  const normalizedSimpleEventCode = `${simpleEventState?.eventCode || ""}`.toLowerCase();
  // Halftime/stoppage entries are always delete-only (their team is implied, so
  // there is nothing to edit). A format that switches simple-event editing off
  // makes every simple event delete-only.
  const isSimpleEventDeleteOnly =
    !setupFormat.flags.allowEditSimpleEvents ||
    SIMPLE_EVENT_DELETE_ONLY_CODES.has(normalizedSimpleEventCode);

  return (
    <Fragment>
      {setupOpen && (
        <ActionModal title={setupTitle} onClose={onSetupClose} alignTop scrollable wide>
          <form className="space-y-2" onSubmit={onSetupSubmit}>
            {scrimmageFields ? scrimmageFields : (
            <div className="space-y-1.5">
              <div>
                {/* Refresh here too: an event set live after the console opened
                    shows only after a fresh read, and the match Refresh below
                    needs an event chosen first. */}
                <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <span>Event</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (onRefreshMatches) {
                        void onRefreshMatches();
                      }
                    }}
                    className="text-xs font-semibold text-[#0f5132] transition hover:text-[#083b24]"
                    disabled={eventsLoading}
                  >
                    Refresh
                  </button>
                </div>
                {eventsLoading ? (
                  <div className="mt-1 rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-500">
                    Loading events...
                  </div>
                ) : eventsError ? (
                  <div className="mt-1 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">
                    {eventsError}
                  </div>
                ) : events.length === 0 ? (
                  <div className="mt-1 rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-500">
                    You are not linked to any live events. Ask a tournament director to assign you
                    to an event.
                  </div>
                ) : (
                  <select
                    value={selectedEventId || ""}
                    onChange={(event) => {
                      const value = event.target.value || null;
                      if (onSelectEvent) {
                        onSelectEvent(value);
                      }
                      if (onSelectMatch) {
                        onSelectMatch(null);
                      }
                    }}
                    className="mt-1 w-full rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <option value="">Select an event...</option>
                    {events.map((event) => (
                      <option key={event.id} value={event.id}>
                        {event.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <span>Match</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (onRefreshMatches) {
                        void onRefreshMatches();
                      }
                    }}
                    className="text-xs font-semibold text-[#0f5132] transition hover:text-[#083b24]"
                    disabled={!selectedEventId}
                  >
                    Refresh
                  </button>
                </div>
                {matchesLoading ? (
                  <div className="mt-1 rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-500">
                    Loading matches...
                  </div>
                ) : matchesError ? (
                  <div className="mt-1 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">
                    {matchesError}
                  </div>
                ) : (
                  <select
                    value={selectedMatchId || ""}
                    onChange={(event) => {
                      if (onSelectMatch) {
                        onSelectMatch(event.target.value || null);
                      }
                    }}
                    disabled={!selectedEventId || matches.length === 0}
                    className="mt-1 w-full rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <option value="">
                      {selectedEventId
                        ? matches.length > 0
                          ? "Select a match..."
                          : "No matches for this event"
                        : "Select an event first"}
                    </option>
                    {matches.map((match) => (
                      <option key={match.id} value={match.id}>
                        {formatMatchLabel(match)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            )}

            <div className="grid gap-x-2 gap-y-1.5 md:grid-cols-2">
              <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                <span className="shrink-0">Time cap (min)</span>
                <input
                  type="number"
                  min="1"
                  value={rules.matchDuration}
                  onChange={(event) => {
                    if (!setRules) return;
                    setRules((prev) => ({
                      ...prev,
                      matchDuration: Number(event.target.value) || 0,
                    }));
                  }}
                  className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </label>
              {!hideAdvancedRuleFields && (
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                  <span className="shrink-0">Time cap target</span>
                  <select
                    value={rules.gameTimeCapTargetMode || "none"}
                    onChange={(event) => {
                      if (!setRules) return;
                      setRules((prev) => ({
                        ...prev,
                        gameTimeCapTargetMode: event.target.value,
                      }));
                    }}
                    className="flex-1 min-w-[150px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {renderCapTargetOptions()}
                  </select>
                </label>
              )}
              {!hideAdvancedRuleFields && (
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                  <span className="shrink-0">Hard cap (min after time cap)</span>
                  <input
                    type="number"
                    min="0"
                    placeholder="None"
                    value={rules.gameHardCapAfterMinutes ?? ""}
                    onChange={(event) => {
                      if (!setRules) return;
                      const minutes = Number(event.target.value);
                      setRules((prev) => ({
                        ...prev,
                        gameHardCapAfterMinutes:
                          Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : null,
                      }));
                    }}
                    className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                  />
                </label>
              )}
              <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                <span className="shrink-0">Halftime cap (min)</span>
                <input
                  type="number"
                  min="0"
                  value={rules.halftimeMinutes}
                  onChange={(event) => {
                    if (!setRules) return;
                    setRules((prev) => ({
                      ...prev,
                      halftimeMinutes: Number(event.target.value) || 0,
                    }));
                  }}
                  className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </label>
              {!hideAdvancedRuleFields && (
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                  <span className="shrink-0">Halftime cap target</span>
                  <select
                    value={rules.halftimeCapTargetMode || "none"}
                    onChange={(event) => {
                      if (!setRules) return;
                      setRules((prev) => ({
                        ...prev,
                        halftimeCapTargetMode: event.target.value,
                      }));
                    }}
                    className="flex-1 min-w-[150px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {renderCapTargetOptions()}
                  </select>
                </label>
              )}
              <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                <span className="shrink-0">Halftime break (min)</span>
                <input
                  type="number"
                  min="0"
                  value={rules.halftimeBreakMinutes}
                  onChange={(event) => {
                    if (!setRules) return;
                    setRules((prev) => ({
                      ...prev,
                      halftimeBreakMinutes: Number(event.target.value) || 0,
                    }));
                  }}
                  className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </label>
              {/* Timeout duration stays visible in every format: how long a
                  timeout runs is a basic setting, not an advanced one. */}
              <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                <span className="shrink-0">Timeout duration (sec)</span>
                <input
                  type="number"
                  min="0"
                  value={rules.timeoutSeconds}
                  onChange={(event) => {
                    if (!setRules) return;
                    setRules((prev) => ({
                      ...prev,
                      timeoutSeconds: Number(event.target.value) || 0,
                    }));
                  }}
                  className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </label>
              {!hideAdvancedRuleFields && (
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                  <span className="shrink-0">Discussion duration (sec)</span>
                  <input
                    type="number"
                    min="0"
                    value={rules.discussionSeconds}
                    onChange={(event) => {
                      if (!setRules) return;
                      setRules((prev) => ({
                        ...prev,
                        discussionSeconds: Number(event.target.value) || 0,
                      }));
                    }}
                    className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                  />
                </label>
              )}
              <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                <span className="shrink-0">Timeouts total</span>
                <input
                  type="number"
                  min="0"
                  value={rules.timeoutsTotal}
                  onChange={(event) => {
                    if (!setRules) return;
                    setRules((prev) => ({
                      ...prev,
                      timeoutsTotal: Number(event.target.value) || 0,
                    }));
                  }}
                  className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </label>
              {!hideAdvancedRuleFields && (
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                  <span className="shrink-0">Timeouts per half</span>
                  <input
                    type="number"
                    min="0"
                    value={rules.timeoutsPerHalf}
                    onChange={(event) => {
                      if (!setRules) return;
                      setRules((prev) => ({
                        ...prev,
                        timeoutsPerHalf: Number(event.target.value) || 0,
                      }));
                    }}
                    className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-right text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                  />
                </label>
              )}
              <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                <span className="shrink-0">Pulling team</span>
                <select
                  value={setupForm.startingTeamId || ""}
                  onChange={(event) => {
                    if (!setSetupForm) return;
                    setSetupForm((prev) => ({
                      ...prev,
                      startingTeamId: event.target.value || "",
                    }));
                  }}
                  className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <option value="">Select team...</option>
                  {teamAId && <option value={teamAId}>{setupDisplayTeamA}</option>}
                  {teamBId && <option value={teamBId}>{setupDisplayTeamB}</option>}
                </select>
              </label>
              {isAbbaEnabled && (
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#0f5132]">
                  <span className="shrink-0">Opening gender line</span>
                  <select
                    value={setupForm.abbaPattern}
                    onChange={(event) => {
                      if (!setSetupForm) return;
                      setSetupForm((prev) => ({
                        ...prev,
                        abbaPattern: event.target.value,
                      }));
                    }}
                    className="flex-1 min-w-[110px] rounded-2xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-1.5 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none focus:ring-2 focus:ring-[#1c8f5a]/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <option value="">Select gender line...</option>
                    <option value="male">Male matching</option>
                    <option value="female">Female matching</option>
                    <option value="rule_b">Rule B (end zone decision)</option>
                  </select>
                </label>
              )}
            </div>
            <ResumeSessionSection
              candidate={candidate}
              handled={handled}
              busy={busy}
              error={error}
              onResume={async () => {
                const resumed = await onResume?.();
                if (resumed !== false) {
                  onSetupClose?.();
                }
              }}
              onDiscard={onDiscard}
            />
            {scoringNotice && (
              <p
                role="note"
                className="rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900"
              >
                {scoringNotice}
              </p>
            )}
            <button
              type="submit"
              disabled={initialising || !selectedMatch || !isStartMatchReady}
              className="w-full rounded-full bg-[#0f5132] px-5 py-1.5 text-sm font-semibold text-white transition hover:bg-[#0a3b24] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {initialising ? "Saving & initialising..." : submitLabel || "Save settings & initialise"}
            </button>
            {setupError && (
              <p className="rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {setupError}
              </p>
            )}
            {onSetupResetSettings && (
              <div className="space-y-1.5 rounded-2xl border border-[#0f5132]/20 bg-[#ecfdf3] p-2">
                <button
                  type="button"
                  onClick={onSetupResetSettings}
                  className="w-full rounded-full border border-[#0f5132]/30 px-5 py-1.5 text-sm font-semibold text-[#0f5132] transition hover:bg-white"
                >
                  Reset to event defaults
                </button>
                <p className="text-xs text-[#0f5132]/70">
                  {setupSettingsSavedAt
                    ? `Settings saved ${new Date(setupSettingsSavedAt).toLocaleTimeString()}. Stored on this device only.`
                    : "Initialising saves these settings on this device only — they won't follow you to another tablet."}
                </p>
              </div>
            )}
            {onSetupBack && (
              <button
                type="button"
                onClick={onSetupBack}
                className="block w-full rounded-full border border-[#0f5132]/30 px-5 py-1.5 text-center text-sm font-semibold text-[#0f5132] transition hover:bg-[#ecfdf3]"
              >
                Back to score keeper menu
              </button>
            )}
            {showAdminLink && (
              <Link
                to="/admin"
                className="block w-full rounded-full border border-[#0f5132]/30 px-5 py-1.5 text-center text-sm font-semibold text-[#0f5132] transition hover:bg-[#ecfdf3]"
              >
                Back to admin hub
              </Link>
            )}
          </form>
        </ActionModal>
      )}

      {possessionOpen && (
        <ActionModal
          title={
            pendingPossessionTeam === "A"
              ? `Possession to ${possessionDisplayTeamA}`
              : pendingPossessionTeam === "B"
                ? `Possession to ${possessionDisplayTeamB}`
                : "Possession change"
          }
          onClose={onPossessionClose}
          alignTop
          bounded
          tight
        >
          {/* Only the player list scrolls; the options and Delete stay put. */}
          <div className="flex min-h-0 flex-1 flex-col gap-3 text-[#0f5132]">
            <div
              className={`grid gap-2 text-sm font-semibold ${
                possessionAllowBlock ? "grid-cols-2" : "grid-cols-1"
              }`}
            >
              <label
                className={`flex cursor-pointer items-center justify-center rounded-2xl border px-3 py-3 min-h-[52px] text-center ${
                  possessionResult === "throwaway"
                    ? "border-[#0f5132] bg-[#0f5132] text-white"
                    : "border-[#0f5132]/30 bg-white text-[#0f5132]"
                }`}
              >
                <input
                  type="radio"
                  className="sr-only"
                  name="possession-outcome-modal"
                  value="throwaway"
                  checked={possessionResult === "throwaway"}
                  onChange={() => {
                    if (onPossessionResultChange) {
                      onPossessionResultChange("throwaway");
                    }
                  }}
                />
                <span>Incompletion</span>
              </label>
              {possessionAllowBlock && (
                <label
                  className={`flex cursor-pointer items-center justify-center rounded-2xl border px-3 py-3 min-h-[52px] text-center ${
                    possessionResult === "block"
                      ? "border-[#0f5132] bg-[#0f5132] text-white"
                      : "border-[#0f5132]/30 bg-white text-[#0f5132]"
                  }`}
                >
                  <input
                    type="radio"
                    className="sr-only"
                    name="possession-outcome-modal"
                    value="block"
                    checked={possessionResult === "block"}
                    onChange={() => {
                      if (onPossessionResultChange) {
                        onPossessionResultChange("block");
                      }
                    }}
                  />
                  <span>Block</span>
                </label>
              )}
            </div>
            {/* As in the score popup: a line under the options, no box round
                the list, alphabetical, number at the top centre, name centred. */}
            <div className="flex min-h-0 flex-1 flex-col gap-1 border-t border-[#0f5132]/30 pt-3">
              <p className="text-center text-sm font-semibold uppercase tracking-wide text-[#0f5132]/70">
                {(() => {
                  // The thrower's team loses the disc on an incompletion; the
                  // defender's team gains it on a block.
                  const actorTeam =
                    possessionResult === "block"
                      ? pendingPossessionTeam
                      : pendingPossessionTeam === "A"
                        ? "B"
                        : pendingPossessionTeam === "B"
                          ? "A"
                          : null;
                  const teamName =
                    actorTeam === "A" ? possessionDisplayTeamA : actorTeam === "B" ? possessionDisplayTeamB : null;
                  return teamName || "Player";
                })()}
              </p>
              <div className="grid min-h-0 grid-cols-3 gap-2 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    if (onPossessionActorSelect) {
                      onPossessionActorSelect("");
                    }
                  }}
                  className={`flex items-center justify-center rounded-xl border px-2 py-1.5 text-center text-sm font-semibold transition ${
                    possessionActorId === ""
                      ? "border-[#0f5132] bg-[#0f5132] text-white"
                      : "border-[#0f5132]/30 bg-white text-[#0f5132] hover:border-[#0f5132]/60"
                  }`}
                >
                  N/A
                </button>
                {!activeActorOptions.length && (
                  <div className="rounded-xl border border-dashed border-[#0f5132]/30 px-2 py-2 text-center text-xs font-semibold text-[#0f5132]/60">
                    No players
                  </div>
                )}
                {sortPlayersByName(activeActorOptions).map((player) => (
                  <button
                    key={player.id}
                    type="button"
                    onClick={() => {
                      if (onPossessionActorSelect) {
                        onPossessionActorSelect(player.id);
                      }
                    }}
                    className={`flex flex-col items-center rounded-xl border px-2 pb-1.5 pt-1 text-center text-sm font-semibold transition ${
                      possessionActorId === player.id
                        ? "border-[#0f5132] bg-[#0f5132] text-white"
                        : "border-[#0f5132]/30 bg-white text-[#0f5132] hover:border-[#0f5132]/60"
                    }`}
                  >
                    {player.jersey_number !== null && player.jersey_number !== undefined && `${player.jersey_number}`.trim() !== "" ? (
                      <>
                        <span className="text-xs font-extrabold leading-none">{player.jersey_number}</span>
                        <span className="mb-0.5 mt-1 h-px w-4/5 shrink-0 bg-current opacity-30" aria-hidden="true" />
                      </>
                    ) : null}
                    <span className="flex flex-1 items-center justify-center leading-tight">{player.name || "Player"}</span>
                  </button>
                ))}
              </div>
            </div>
            {!pendingPossessionTeam && (
              <div className="rounded-xl border border-[#0f5132]/30 bg-[#ecfdf3] px-3 py-2 text-xs font-semibold text-[#0f5132]">
                Select a team to continue.
              </div>
            )}
            {possessionEditRef !== null && (
              <div className="border-t border-[#0f5132]/30 pt-3">
              <button
                type="button"
                onClick={onPossessionDeleteOpen}
                className="w-full rounded-full bg-[#b91c1c] px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#991b1b]"
              >
                Delete possession event
              </button>
              </div>
            )}
          </div>
        </ActionModal>
      )}

      {possessionDeleteOpen && (
        <ActionModal title="Delete possession event?" onClose={onPossessionDeleteClose}>
          <div className="space-y-3 text-sm text-[#0f5132]">
            <p>This will remove the turnover/block event from the match log.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={onPossessionDeleteClose}
                className="inline-flex items-center justify-center rounded-full border border-[#0f5132]/40 px-4 py-2 font-semibold text-[#0f5132] transition hover:bg-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onPossessionDelete}
                className="inline-flex items-center justify-center rounded-full bg-[#b91c1c] px-4 py-2 font-semibold text-white transition hover:bg-[#991b1b]"
              >
                Delete
              </button>
            </div>
          </div>
        </ActionModal>
      )}

      {endMatchOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] px-4 py-3">
          <div className="w-full max-w-sm rounded-[16px] border-4 border-[#b91c1c] bg-[#fee2e2] p-4">
            <div className="mb-3 flex items-start justify-between">
              <h3 className="text-2xl font-semibold text-[#7f1d1d]">
                {onEndMatchOpenReport ? "End scrimmage?" : "End match?"}
              </h3>
              <button
                type="button"
                onClick={onEndMatchClose}
                disabled={endMatchBusy}
                aria-label="Close modal"
                className="text-2xl font-semibold text-[#7f1d1d] transition hover:text-[#5f1313] disabled:cursor-not-allowed disabled:opacity-40"
              >
                X
              </button>
            </div>
            {onEndMatchOpenReport ? (
              <div className="mt-4 grid gap-3">
                <button
                  type="button"
                  onClick={onEndMatchOpenReport}
                  disabled={endMatchBusy}
                  className="inline-flex items-center justify-center rounded-full bg-[#0f5132] px-4 py-2 font-semibold text-white transition hover:bg-[#0a3b24] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Match report
                </button>
                <button
                  type="button"
                  onClick={onEndMatchConfirm}
                  disabled={endMatchBusy}
                  className="inline-flex items-center justify-center rounded-full bg-[#b91c1c] px-4 py-2 font-semibold text-white transition hover:bg-[#991b1b] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {endMatchBusy ? "Ending..." : "Confirm end scrimmage"}
                </button>
              </div>
            ) : (
            <>
            <p className="text-sm text-[#7f1d1d]">
              End this match and clear local data?{" "}
              {endMatchSpiritScores
                ? "You can still enter spirit scores next."
                : "You will return to the score keeper menu."}
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <button
                type="button"
                onClick={onEndMatchClose}
                disabled={endMatchBusy}
                className="inline-flex items-center justify-center rounded-full border border-[#7f1d1d]/40 bg-white/70 px-4 py-2 font-semibold text-[#7f1d1d] transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onEndMatchConfirm}
                disabled={endMatchBusy}
                className="inline-flex items-center justify-center rounded-full bg-[#b91c1c] px-4 py-2 font-semibold text-white transition hover:bg-[#991b1b] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {endMatchBusy ? "Ending..." : "End match"}
              </button>
            </div>
            </>
            )}
          </div>
        </div>
      )}

      {timeOpen && (
        <ActionModal
          title="Time additions"
          onClose={() => {
            if (!stoppageActive && onTimeClose) {
              onTimeClose();
            }
          }}
          disableClose={stoppageActive}
        >
          <div className="space-y-2 text-center text-sm text-[#0f5132]">
            <button
              type="button"
              onClick={() => {
                if (halftimeBreakActive && onForceEndHalftime) {
                  onForceEndHalftime();
                } else if (onHalfTime) {
                  onHalfTime();
                }
              }}
              disabled={stoppageActive || (!halftimeBreakActive && halftimeDisabled)}
              className={`w-full rounded-full px-3 py-2 text-sm font-semibold transition ${
                stoppageActive || (!halftimeBreakActive && halftimeDisabled)
                  ? "bg-slate-300 text-slate-600"
                  : halftimeBreakActive
                    ? "bg-[#b91c1c] text-white hover:bg-[#991b1b]"
                  : "bg-[#0f5132] text-white hover:bg-[#0a3b24]"
              }`}
            >
              {halftimeBreakActive ? "Force end Halftime" : "Half Time"}
            </button>
            <p className="text-xs text-[#0f5132]/80">
              Trigger: {halftimeTypeLabel || "Unknown"}
            </p>
            {/* A manually-started break ends by itself when its time is up, like
                any other; this only says how it started. */}
            {halftimeBreakActive && halftimeManualClosureRequired && (
              <p
                role="status"
                className="rounded-2xl border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900"
              >
                Halftime was started manually. It ends when the time is up, or end it
                early with &ldquo;Force end Halftime&rdquo;.
              </p>
            )}

            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <p className="text-base font-semibold">{timeDisplayTeamA}</p>
                <button
                  type="button"
                  onClick={() => {
                    if (onTimeout) {
                      onTimeout("A");
                    }
                  }}
                  disabled={stoppageActive || halftimeBreakActive || remainingTimeouts.A === 0}
                  className="mt-1.5 w-full rounded-full bg-[#162e6a] px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-[#1e4fd7] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Timeout {displayTeamAShort || "A"}
                </button>
                <p className="mt-1 text-xs">
                  Remaining (total): {remainingTimeouts.A}
                  {remainingTimeouts.A > 0 && halfRemainingLabel && halfRemainingLabel("A") !== "N/A" && (
                    <>
                      <br />
                      Remaining (half): {halfRemainingLabel("A")}
                    </>
                  )}
                </p>
                {remainingTimeouts.A === 0 && (
                  <p className="mt-1 text-xs font-semibold text-[#991b1b]">
                    If called, +2 on the stall count
                  </p>
                )}
              </div>

              <div>
                <p className="text-base font-semibold">{timeDisplayTeamB}</p>
                <button
                  type="button"
                  onClick={() => {
                    if (onTimeout) {
                      onTimeout("B");
                    }
                  }}
                  disabled={stoppageActive || halftimeBreakActive || remainingTimeouts.B === 0}
                  className="mt-1.5 w-full rounded-full bg-[#162e6a] px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-[#1e4fd7] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Timeout {displayTeamBShort || "B"}
                </button>
                <p className="mt-1 text-xs">
                  Remaining (total): {remainingTimeouts.B}
                  {remainingTimeouts.B > 0 && halfRemainingLabel && halfRemainingLabel("B") !== "N/A" && (
                    <>
                      <br />
                      Remaining (half): {halfRemainingLabel("B")}
                    </>
                  )}
                </p>
                {remainingTimeouts.B === 0 && (
                  <p className="mt-1 text-xs font-semibold text-[#991b1b]">
                    If called, +2 on the stall count
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                if (stoppageActive) {
                  if (!timerRunning && onToggleTimer) {
                    onToggleTimer();
                  }
                  return;
                }
                if (onGameStoppage) {
                  onGameStoppage();
                }
              }}
              disabled={!stoppageActive && halftimeBreakActive}
              className="w-full rounded-full bg-[#b91c1c] px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#991b1b] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {stoppageActive ? "End stoppage" : "Game stoppage"}
            </button>

            {stoppageActive && (
              <div className="space-y-2 rounded-2xl border border-[#ef4444]/70 bg-[#fee2e2] p-3 text-left">
                <p className="text-base font-semibold text-[#991b1b]">Stoppage active</p>
                <p className="text-xs text-[#991b1b]/80">
                  Use the stoppage button above to end the stoppage and resume play.
                </p>
              </div>
            )}
          </div>
        </ActionModal>
      )}

      {scoreModalState?.open && (
        <ActionModal
          title={`${scoreModalState.mode === "edit" ? "Edit score" : "Add score"} for ${
            scoreModalState.team === "B" ? scoreDisplayTeamB : scoreDisplayTeamA
          }`}
          onClose={onScoreClose}
          fullHeight
          tight
        >
          <form className="flex min-h-0 flex-1 flex-col gap-2" onSubmit={onScoreSubmit}>
            {scoreIsRuleB && scoreModalState.mode !== "edit" && (
              <div className="flex items-center gap-2 text-base font-semibold text-[#0f5132]">
                <span>Gender line:</span>
                <div className="flex gap-1 rounded-full border-2 border-[#0f5132] p-0.5">
                {["M", "F"].map((line) => {
                  const selected = scoreGenderLine === line;
                  return (
                    <button
                      key={line}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setScoreGenderLine?.(line)}
                      className={`inline-flex h-10 w-10 items-center justify-center rounded-full text-lg font-extrabold transition ${
                        selected
                          ? "bg-[#0f5132] text-white"
                          : "bg-transparent text-[#0f5132] hover:bg-[#0f5132]/10"
                      }`}
                    >
                      {line}
                    </button>
                  );
                })}
                </div>
                {needsGenderLine && (
                  <span className="text-xs font-semibold text-rose-600">Required</span>
                )}
              </div>
            )}
            <ScorePlayerPicker
              form={scoreForm}
              setForm={setScoreForm}
              rosterOptions={rosterOptions}
              editing={scoreModalState.mode === "edit"}
            />
            <div className="space-y-1.5 border-t border-[#0f5132]/30 pt-2">
              {!isScoreFormValid && (
                <p className="text-xs font-semibold text-rose-600">
                  {scorerAssistClash
                    ? "Scorer and assist must be different players."
                    : "Choose both a scorer and an assist to log this score."}
                </p>
              )}
              {scoreModalState.mode === "edit" ? (
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (onScoreDelete) {
                        onScoreDelete(scoreModalState.logRef);
                      }
                    }}
                    className="w-full rounded-full bg-[#b91c1c] px-3 py-3 text-sm font-semibold text-white transition hover:bg-[#991b1b]"
                  >
                    Delete
                  </button>
                  <button
                    type="submit"
                    disabled={!isScoreFormValid}
                    className={`w-full rounded-full px-3 py-3 text-sm font-semibold text-white transition ${
                      isScoreFormValid ? "bg-[#0f5132] hover:bg-[#0a3b24]" : "bg-slate-400 opacity-70"
                    }`}
                  >
                    Update score
                  </button>
                </div>
              ) : (
                <button
                  type="submit"
                  disabled={!isScoreFormValid || needsGenderLine}
                  className={`w-full rounded-full px-3 py-1.5 text-sm font-semibold text-white transition ${
                    isScoreFormValid && !needsGenderLine
                      ? "bg-[#0f5132] hover:bg-[#0a3b24]"
                      : "bg-slate-400 opacity-70"
                  }`}
                >
                  {needsGenderLine ? "Select the gender line (M or F) to add score" : "Add score"}
                </button>
              )}
            </div>
          </form>
        </ActionModal>
      )}

      {simpleEventState?.open && (
        <ActionModal title="Edit event" onClose={onSimpleEventClose}>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              if (isSimpleEventDeleteOnly) {
                event.preventDefault();
                return;
              }
              if (onSimpleEventSubmit) {
                onSimpleEventSubmit(event);
              }
            }}
          >
            <p className="text-sm font-semibold text-[#0f5132]">
              {simpleEventState.eventLabel}
            </p>
            {!isSimpleEventDeleteOnly && (
              <label className="block text-base font-semibold text-[#0f5132]">
                Team
                <select
                  value={simpleEventState.teamKey}
                  onChange={(event) => {
                    if (!setSimpleEventState) return;
                    setSimpleEventState((prev) => ({ ...prev, teamKey: event.target.value }));
                  }}
                  className="mt-2 w-full rounded-full border border-[#0f5132]/40 bg-[#d4f4e2] px-4 py-2 text-sm text-[#0f5132] focus:border-[#0f5132] focus:outline-none"
                >
                  <option value="">Unassigned</option>
                  <option value="A">{simpleEventDisplayTeamA}</option>
                  <option value="B">{simpleEventDisplayTeamB}</option>
                </select>
              </label>
            )}
            <div className="space-y-1.5">
              {!isSimpleEventDeleteOnly && (
                <button
                  type="submit"
                  className="w-full rounded-full bg-[#0f5132] px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-[#0a3b24]"
                >
                  Save changes
                </button>
              )}
              {simpleEventState.logRef !== null && (
                <button
                  type="button"
                  onClick={onSimpleEventDelete}
                  className="w-full rounded-full bg-[#b91c1c] px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-[#991b1b]"
                >
                  Delete
                </button>
              )}
            </div>
          </form>
        </ActionModal>
      )}
    </Fragment>
  );
}

// The score popup's player picking, laid out like the turnover / block popup:
// two boxes, Assist (left) and Score (right), with one team list below. The
// Assist box is active first; choosing the assist moves on to the scorer and
// keeps the assist (when editing, it stays put). Tap a box to change that
// pick. Players are listed alphabetically. Chosen players carry a
// corner sticker, A or S, so the two are told apart without colour.
const SCORE_SLOTS = [
  { key: "assistId", label: "Assist", sticker: "A" },
  { key: "scorerId", label: "Score", sticker: "S" },
];

function ScorePlayerPicker({ form = {}, setForm, rosterOptions = [], editing = false }) {
  const [activeSlot, setActiveSlot] = useState("assistId");
  // A new score opens with both picks on N/A by default. Until a pick is made
  // its sticker sits inside the N/A card (outlined) and the box above stays
  // blank, so a default is not mistaken for a choice. An edited score's picks
  // were made already.
  const [chosen, setChosen] = useState(() => ({ assistId: editing, scorerId: editing }));
  const isDefault = (slotKey) => !chosen[slotKey] && form[slotKey] === SCORE_NA_PLAYER_VALUE;

  // The chosen pick, laid out like its card in the list below: number at the
  // top centre, a thin rule, the name centred, all at the cards' text size.
  const describe = (value) => {
    if (!value) return null;
    if (value === SCORE_NA_PLAYER_VALUE) return "N/A";
    if (value === CALAHAN_ASSIST_VALUE) return "Callahan";
    const player = rosterOptions.find((option) => option.id === value);
    if (!player) return null;
    const number = player.jersey_number;
    const hasNumber = number !== null && number !== undefined && `${number}`.trim() !== "";
    return (
      <span className="flex w-full flex-col items-center text-center">
        {hasNumber ? (
          <>
            <span className="text-xs font-extrabold leading-none">{number}</span>
            <span className="mb-0.5 mt-1 h-px w-4/5 shrink-0 bg-current opacity-30" aria-hidden="true" />
          </>
        ) : null}
        <span className="leading-tight">{player.name || "Player"}</span>
      </span>
    );
  };

  const choose = (value) => {
    if (!setForm) return;
    setForm((prev) => ({ ...prev, [activeSlot]: value }));
    setChosen((prev) => ({ ...prev, [activeSlot]: true }));
    // A new score moves on to the scorer. Editing stays on the box being
    // changed, so a stray tap cannot also change the other pick.
    if (!editing && activeSlot === "assistId") setActiveSlot("scorerId");
  };

  const stickersFor = (value) =>
    SCORE_SLOTS.filter((slot) => form[slot.key] === value && !isDefault(slot.key)).map((slot) => slot.sticker);
  const defaultStickersFor = (value) =>
    value === SCORE_NA_PLAYER_VALUE
      ? SCORE_SLOTS.filter((slot) => isDefault(slot.key)).map((slot) => slot.sticker)
      : [];

  const options = [
    { value: SCORE_NA_PLAYER_VALUE, label: "N/A" },
    ...sortPlayersByName(rosterOptions).map((player) => ({
      value: player.id,
      number: player.jersey_number ?? null,
      label: player.name || "Player",
    })),
    // A Callahan has no assist, so it is offered only while picking the assist.
    ...(activeSlot === "assistId" ? [{ value: CALAHAN_ASSIST_VALUE, label: "CALLAHAN!!" }] : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 text-[#0f5132]">
      {/* Assist on the left, Score on the right, with a curved arrow between
          them: the assist is thrown to the scorer. The middle column is the
          gap, 36px (the usual 8px, made 24px, then 50% wider). */}
      <div className="grid grid-cols-[1fr_2.25rem_1fr] text-sm font-semibold">
        {SCORE_SLOTS.map((slot, slotIndex) => {
          const active = activeSlot === slot.key;
          return (
            <Fragment key={slot.key}>
              {slotIndex === 1 ? (
                <div className="flex flex-col space-y-1" aria-hidden="true">
                  {/* Same height as the labels, so the arrow centres on the boxes. */}
                  <p className="invisible text-xs font-semibold uppercase tracking-wide">.</p>
                  <div className="flex flex-1 items-center justify-center">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 12h16" />
                      <path d="M13 5l7 7-7 7" />
                    </svg>
                  </div>
                </div>
              ) : null}
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#0f5132]">{slot.label}</p>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveSlot(slot.key)}
                  className={`flex w-full items-center justify-center rounded-2xl border px-3 py-3 min-h-[52px] text-center ${
                    active
                      ? "border-[#0f5132] bg-[#0f5132] text-white"
                      : "border-[#0f5132]/30 bg-white text-[#0f5132]"
                  }`}
                >
                  {(isDefault(slot.key) ? null : describe(form[slot.key])) ?? (
                    // Blank: the box being filled invites a pick from the list;
                    // the other says nothing has been chosen for it yet.
                    <span className={`font-normal ${active ? "text-white/80" : "text-[#0f5132]/60"}`}>
                      {active ? "Choose below" : "Not chosen"}
                    </span>
                  )}
                </button>
              </div>
            </Fragment>
          );
        })}
      </div>
      {/* No side padding, so the cards use the popup's full width, as in the
          possession popup. Stickers in the left column overhang only the top,
          since the list's edge would clip them if they overhung the side. */}
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-[#0f5132]/30 pt-3">
        <div className="grid grid-cols-3 gap-2">
          {options.map((option, optionIndex) => {
            const stickers = stickersFor(option.value);
            const defaultStickers = defaultStickersFor(option.value);
            const selected = stickers.length > 0;
            // Stickers overhang the top-left corner. In the left column they are
            // shifted right to the card's edge (overhanging only the top), so
            // they do not spill past the popup.
            const leftColumn = optionIndex % 3 === 0;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => choose(option.value)}
                aria-pressed={form[activeSlot] === option.value}
                className={`relative flex flex-col items-center rounded-xl border px-2 pb-1.5 pt-1 text-center text-sm font-semibold transition ${
                  selected
                    ? "border-[#0f5132] bg-[#0f5132] text-white"
                    : "border-[#0f5132]/30 bg-white text-[#0f5132] hover:border-[#0f5132]/60"
                }`}
              >
                {selected ? (
                  <span
                    className={`absolute flex gap-0.5 ${leftColumn ? "left-0 -top-2" : "-left-2 -top-2"}`}
                    aria-hidden="true"
                  >
                    {stickers.map((sticker) => (
                      <span
                        key={sticker}
                        className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 border-white bg-[#0f5132] text-[0.8125rem] font-extrabold leading-none text-white"
                      >
                        {sticker}
                      </span>
                    ))}
                  </span>
                ) : null}
                {/* The number at the top centre, the name centred in the
                    rest of the card. */}
                {option.number !== null && option.number !== undefined && `${option.number}`.trim() !== "" ? (
                  <>
                    <span className="text-xs font-extrabold leading-none">{option.number}</span>
                    {/* A thin rule between number and name, inset from the sides. */}
                    <span className="mb-0.5 mt-1 h-px w-4/5 shrink-0 bg-current opacity-30" aria-hidden="true" />
                  </>
                ) : null}
                <span className="flex flex-1 items-center justify-center leading-tight">{option.label}</span>
                {defaultStickers.length ? (
                  <span className="mt-1 flex justify-center gap-0.5" aria-label="Default">
                    {defaultStickers.map((sticker) => (
                      <span
                        key={sticker}
                        className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 text-[0.8125rem] font-extrabold leading-none ${
                          selected ? "border-white text-white" : "border-[#0f5132] text-[#0f5132]"
                        }`}
                      >
                        {sticker}
                      </span>
                    ))}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ActionModal({
  title,
  onClose,
  children,
  disableClose = false,
  alignTop = false,
  scrollable = false,
  wide = false,
  fullHeight = false,
  // Capped at 85vh like `scrollable`, but the popup itself does not scroll:
  // the content lays out as a column and scrolls its own list.
  bounded = false,
  // Half the usual white padding inside the popup (6px instead of 12px), for
  // the score and possession popups, which need every pixel for the players.
  tight = false,
}) {
  const handleClose = () => {
    if (!disableClose && onClose) {
      onClose();
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-black/50 backdrop-blur-[2px] px-4 py-3 ${
        fullHeight ? "items-stretch" : alignTop ? "items-start" : "items-center"
      }`}
    >
      <div
        className={`w-full ${wide ? "max-w-xl" : "max-w-sm"} rounded-[16px] bg-white ${tight ? "p-1.5" : "p-3"} ${
          scrollable ? "max-h-[85vh] overflow-y-auto" : ""
        } ${fullHeight ? "flex max-h-full flex-col" : ""} ${bounded ? "flex max-h-[85vh] flex-col" : ""}`}
      >
        <div className="mb-2 flex items-start justify-between">
          <h3 className="text-2xl font-semibold text-[#0f5132]">{title}</h3>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close modal"
            disabled={disableClose}
            className="text-2xl font-semibold text-[#0f5132] transition hover:text-[#083b24] disabled:cursor-not-allowed disabled:opacity-40"
          >
            X
          </button>
        </div>
        {fullHeight || bounded ? <div className="flex min-h-0 flex-1 flex-col">{children}</div> : children}
      </div>
    </div>
  );
}
