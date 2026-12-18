// The countdown panel (timeouts, halftime break, time between points,
// stoppages) rebuilt from the match log, for a console that is not the
// primary's (TODO §25). The primary's countdown is started by its own taps;
// every other console sees only the log rows those taps write, so it replays
// them here with the same rules the primary's actions apply:
//
//   score / callahan   the time between points starts (not when the same
//                      score set off halftime: the break starts instead)
//   timeout_start      in the time between points: the timeout's allowance,
//                      added to it, or replacing it when timeouts are not
//                      stacked; otherwise the timeout length
//   timeout_end        the countdown ends; a live timeout's defence check
//                      follows, when the rules have one
//   halftime_start     the halftime break
//   halftime_end       the countdown ends
//   stoppage_start     the countdown freezes ("Game stoppage") and stays
//                      frozen, as on the primary, until the next entry
//
// A countdown started while another is running is added to it, as
// `startSecondaryTimer` does. Times are the rows' own times, so the result is
// as close to the primary's as their clocks allow (a score row carries the
// time its entry was opened, a few seconds before the primary saved it).
// Pure: no React, no network.
import { MATCH_LOG_EVENT_CODES } from "../../services/matchLogService";
import { SECONDARY_TIMER_KINDS } from "./secondaryTimerPhases";
import {
  DEFAULT_INTERPOINT_SECONDS,
  DEFAULT_SECONDARY_LABEL,
  DEFAULT_TIMEOUT_SECONDS,
} from "./scorekeeperConstants";

const CODES = MATCH_LOG_EVENT_CODES;
// A halftime_start this soon after a score, with nothing between, was set off
// by that score (the console logs them back to back).
const HALFTIME_AFTER_SCORE_MS = 30_000;

function timeOf(entry) {
  const value = Date.parse(entry?.timestamp ?? entry?.created_at ?? "");
  return Number.isFinite(value) ? value : null;
}

function wholeSeconds(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/** The durations and labels the primary's actions use (modularScoreKeeperActions.js). */
export function secondaryTimerSettings(rules = {}) {
  const timeoutSeconds = wholeSeconds(rules.timeoutSeconds) || DEFAULT_TIMEOUT_SECONDS;
  const defenceCheckMax = wholeSeconds(rules.inPointDefenceCheckMaxSeconds);
  const offenceSetSeconds = wholeSeconds(rules.inPointOffenceSetSeconds);
  const withinSeconds = wholeSeconds(rules.inPointDefenceCheckWithinSecondsAfterOffenceSet);
  const followUpSeconds = defenceCheckMax || offenceSetSeconds;
  const detailParts = [];
  if (offenceSetSeconds > 0) detailParts.push(`offence set ${offenceSetSeconds}s`);
  if (withinSeconds > 0) detailParts.push(`check within ${withinSeconds}s`);
  return {
    interPointSeconds:
      wholeSeconds(rules.interPointSeconds) ||
      wholeSeconds(rules.interPointTimeoutAddsSeconds) ||
      wholeSeconds(rules.timeoutSeconds) ||
      DEFAULT_INTERPOINT_SECONDS,
    timeoutSeconds,
    interPointTimeoutAddsSeconds: wholeSeconds(rules.interPointTimeoutAddsSeconds) || timeoutSeconds,
    timeoutsStacked: Boolean(rules.interPointAreTimeoutsStacked),
    halftimeBreakSeconds: Math.max(1, Math.round((Number(rules.halftimeBreakMinutes) || 0) * 60)) || 60,
    followUp:
      followUpSeconds > 0
        ? {
            seconds: followUpSeconds,
            label: `Defence check${detailParts.length ? ` (${detailParts.join(" · ")})` : ""}`,
            kind: SECONDARY_TIMER_KINDS.LIVE_TIMEOUT,
          }
        : null,
  };
}

function remainingAt(timer, ms) {
  if (!timer) return 0;
  if (!timer.running) return timer.frozenSeconds;
  return timer.totalSeconds - (ms - timer.startMs) / 1000;
}

function runningAt(timer, ms) {
  return Boolean(timer?.running) && remainingAt(timer, ms) > 0;
}

/**
 * The countdown at `nowMs`, from the console's merged log (entries with
 * `eventCode`, `timestamp`, `team`). `teamNames` gives the timeout label
 * ("<team> timeout"). Returns `{ kind, label, totalSeconds, remainingSeconds,
 * running, key }`; `key` changes only when the countdown was started, changed
 * or stopped by an entry, so a caller can apply it once per change.
 */
export function deriveSecondaryTimer(logs, rules, { nowMs = Date.now(), teamNames = {} } = {}) {
  const settings = secondaryTimerSettings(rules);
  const rows = (Array.isArray(logs) ? logs : [])
    .map((entry, index) => ({ entry, index, ms: timeOf(entry) }))
    .filter((row) => row.ms !== null && row.ms <= nowMs + 5_000)
    .sort((a, b) => a.ms - b.ms || a.index - b.index);

  let timer = null;
  let key = "idle";

  const start = (seconds, label, kind, at, { replace = false, followUp = null } = {}) => {
    if (!seconds) return;
    if (!replace && runningAt(timer, at)) {
      timer = { ...timer, label, kind, totalSeconds: timer.totalSeconds + seconds, followUp };
    } else {
      timer = { kind, label, totalSeconds: seconds, startMs: at, running: true, frozenSeconds: 0, followUp };
    }
  };
  const stop = () => {
    timer = timer ? { ...timer, running: false, frozenSeconds: 0, followUp: null } : null;
  };

  rows.forEach(({ entry, ms }, position) => {
    const code = entry.eventCode;
    if (code === CODES.SCORE || code === CODES.CALAHAN) {
      const next = rows[position + 1];
      const setsOffHalftime =
        next?.entry?.eventCode === CODES.HALFTIME_START && next.ms - ms <= HALFTIME_AFTER_SCORE_MS;
      if (!setsOffHalftime) {
        start(settings.interPointSeconds, "Inter point", SECONDARY_TIMER_KINDS.INTER_POINT, ms);
      }
    } else if (code === CODES.TIMEOUT_START) {
      const teamName = (entry.team === "A" ? teamNames.A : entry.team === "B" ? teamNames.B : "") || "";
      const inInterPoint = runningAt(timer, ms) && timer.kind === SECONDARY_TIMER_KINDS.INTER_POINT;
      if (inInterPoint) {
        start(
          settings.interPointTimeoutAddsSeconds,
          settings.timeoutsStacked ? "Inter point timeout" : "Pre-pull timeout",
          SECONDARY_TIMER_KINDS.PRE_PULL_TIMEOUT,
          ms,
          { replace: !settings.timeoutsStacked }
        );
      } else {
        start(settings.timeoutSeconds, `${teamName} timeout`.trim(), SECONDARY_TIMER_KINDS.LIVE_TIMEOUT, ms, {
          followUp: settings.followUp,
        });
      }
    } else if (code === CODES.TIMEOUT_END) {
      const followUp = timer?.followUp || null;
      stop();
      if (followUp) {
        timer = null;
        start(followUp.seconds, followUp.label, followUp.kind, ms);
      }
    } else if (code === CODES.HALFTIME_START) {
      start(settings.halftimeBreakSeconds, "Half time", SECONDARY_TIMER_KINDS.HALFTIME, ms);
    } else if (code === CODES.HALFTIME_END) {
      stop();
    } else if (code === CODES.STOPPAGE_START) {
      const frozen = Math.max(0, Math.round(remainingAt(timer, ms)));
      timer = {
        kind: SECONDARY_TIMER_KINDS.STOPPAGE,
        label: "Game stoppage",
        totalSeconds: timer?.totalSeconds ?? 0,
        startMs: ms,
        running: false,
        frozenSeconds: runningAt(timer, ms) ? frozen : 0,
        followUp: null,
      };
    } else {
      return;
    }
    key = `${ms}:${code}:${timer ? `${timer.kind}|${timer.totalSeconds}|${timer.running}|${timer.frozenSeconds}` : "idle"}`;
  });

  if (!timer) {
    return {
      kind: null,
      label: DEFAULT_SECONDARY_LABEL,
      totalSeconds: 0,
      remainingSeconds: 0,
      running: false,
      key,
    };
  }
  const remaining = remainingAt(timer, nowMs);
  const running = timer.running && remaining > 0;
  return {
    kind: timer.kind,
    label: timer.label,
    totalSeconds: timer.totalSeconds,
    remainingSeconds: running ? Math.max(1, Math.ceil(remaining)) : Math.max(0, Math.round(timer.running ? 0 : remaining)),
    running,
    key,
  };
}
