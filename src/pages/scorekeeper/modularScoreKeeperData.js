import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../context/AuthContext";
import { OPEN_MATCH_STATUSES, toDisplayStatusWord } from "../../constants/statusCodes";
import {
  MATCH_LOG_EVENT_CODES,
  createMatchLogOptimisticId,
} from "../../services/matchLogService";
import { SUPABASE_SCOREKEEPER_BACKEND } from "./scorekeeperBackend";
import {
  loadScorekeeperSession,
  saveScorekeeperSession,
  clearScorekeeperSession,
} from "../../services/scorekeeperSessionStore";
import {
  clearMatchRules,
  loadMatchRules,
  pruneStoredMatchRules,
  saveMatchRules,
} from "../../services/matchRulesStore";
import {
  describeError,
  describeQueuedWrite,
  isNotPrimaryScorekeeperError,
  scoringRefusalReason,
} from "../../utils/errorMessages";
import { createQueueId } from "../../services/offlineQueue";
import {
  deriveShortName,
  formatClock,
  formatMatchTime,
  sortRoster,
  toDateTimeLocal,
} from "./scorekeeperUtils";
import {
  DEFAULT_DURATION,
  HALFTIME_SCORE_THRESHOLD,
  DEFAULT_SETUP_FORM,
  DEFAULT_TIMEOUT_USAGE,
  DEFAULT_TIMER_LABEL,
  DEFAULT_SECONDARY_LABEL,
  DEFAULT_TIMEOUT_SECONDS,
  DEFAULT_INTERPOINT_SECONDS,
  DEFAULT_DISCUSSION_SECONDS,
  SESSION_SAVE_DEBOUNCE_MS,
  TIMER_TICK_INTERVAL_MS,
} from "./scorekeeperConstants";
import {
  DEFAULT_SCOREKEEPER_FORMAT,
  SCOREKEEPER_FORMATS,
  resolveScorekeeperFormat,
} from "./scorekeeperFormats";
import {
  PHASE_TONES,
  SECONDARY_TIMER_KINDS,
  getFlashRateMs,
  getSecondaryTimerTone,
} from "./secondaryTimerPhases";
import { deriveGameClockFromLogs } from "./gameClock";
import { applyLogRowChange, replayLogRowChanges } from "./matchLogLiveMerge";
import { SCORING_ROLES, useMatchScoringRole } from "./useMatchScoringRole";
import { deriveSecondaryTimer } from "./secondaryTimerFromLog";
import { CAP_PHASES, deriveMatchCaps } from "./matchCaps";
import {
  countTimeouts,
  derivePossession,
  findRedundantLocalHalftimeEnds,
} from "./matchLogReplay";

// End codes that may occur more than once per match, mapped to the start they close.
// Anything not listed here keeps the strict once-per-match guard in
// `hasLoggedOrPendingMatchEvent`.
const REPEATABLE_SECONDARY_EVENT_STARTS = {
  [MATCH_LOG_EVENT_CODES.TIMEOUT_END]: MATCH_LOG_EVENT_CODES.TIMEOUT_START,
  [MATCH_LOG_EVENT_CODES.STOPPAGE_END]: MATCH_LOG_EVENT_CODES.STOPPAGE_START,
};

const DEFAULT_ABBA_LINES = ["none", "M1", "M2", "F1", "F2"];
const DB_WRITES_DISABLED = false;
const DEFAULT_ABBA_PATTERN_WHEN_ENABLED = "male";
// Timer label per cap phase (matchCaps.js). A cap always acts at the next
// score, so while one is pending the label says to finish the point.
const CAP_TIMER_LABELS = {
  [CAP_PHASES.TIME_CAP_PENDING]: "Time cap: finish this point",
  [CAP_PHASES.OVERTIME]: "Overtime",
  [CAP_PHASES.HARD_CAP_PENDING]: "Hard cap: finish this point",
  [CAP_PHASES.UNIVERSE_POINT]: "Universe point",
  [CAP_PHASES.DECIDED]: "Match decided",
};
// Statuses a match can be in and still be opened in the console. Lowercased
// because callers compare a lowercased value — note the DB stores the
// capitalised "Initialized", so the raw code would not have matched here.
const SETUP_MATCH_STATUSES = new Set(
  OPEN_MATCH_STATUSES.map((code) => code.toLowerCase()),
);

const OPTIMISTIC_PREFIX = "local-";

function isSetupMatchStatus(match) {
  const normalizedStatus = String(match?.status || "").trim().toLowerCase();
  return SETUP_MATCH_STATUSES.has(normalizedStatus);
}

const DEFAULT_EVENT_RULES = {
  format: "wfdfChampionship",
  division: "mixed",
  clock: {
    isRunningGameClockEnabled: true,
  },
  game: {
    pointTarget: 15,
    timeCapMinutes: 100,
    timeCapTargetMode: "addOneToHighest",
    // Minutes of game time after the time cap; null = no hard cap.
    hardCap: { minutesAfterTimeCap: null },
  },
  half: {
    halftimePointTarget: 8,
    halftimeBreakMinutes: 7,
    halftimeCapMinutes: 55,
    halftimeCapTargetMode: "addOneToHighest",
  },
  timeouts: {
    perTeamPerGame: 2,
    durationSeconds: 75,
  },
  interPoint: {
    offenceOnGoalLineBySeconds: 45,
    offenceReadyBySeconds: 60,
    defencePullBySeconds: 75,
    pullAllowedLaterIfOffenceReadyLate: true,
    defencePullWithinSecondsAfterOffenceReady: 15,
    prePullTimeoutAddsSeconds: 75,
    areTimeoutsStackedBeforePull: true,
    mixedRatioAnnouncementDeadlineSeconds: 15,
  },
  discInPlay: {
    pivotCentralZoneMaxSeconds: 10,
    pivotEndZoneMaxSeconds: 20,
    postPullDiscToRestRetrievalMaxSeconds: 20,
    oobTurnoverDiscToRestRetrievalMaxSeconds: 20,
  },
  discussions: {
    captainInterventionSeconds: 15,
    autoContestSeconds: 45,
    restartPlayMaxSeconds: 60,
  },
  inPointTimeout: {
    offenceSetSeconds: 75,
    defenceCheckMaxSeconds: 90,
    defenceCheckWithinSecondsAfterOffenceSet: 15,
  },
  mixedRatio: {
    isEnabled: true,
    ratioRule: "A",
    ratioRuleA: {
      chooser: "secondDiscFlipWinner",
      pattern: "AA-BB repeating in 2-point blocks",
      halftimeAffectsPattern: false,
    },
    prescribedPullRule: {
      isEnabled: true,
      fourFemaleMeansFemalePull: true,
      fourMaleMeansMalePull: true,
    },
  },
};

function coerceRuleNumber(value, fallback) {
  const numeric = Number(value);
  const safeFallback = Number.isFinite(fallback) ? fallback : 0;
  if (!Number.isFinite(numeric)) {
    return Math.max(0, Math.round(safeFallback));
  }
  return Math.max(0, Math.round(numeric));
}

function coerceOptionalNumber(value) {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.max(0, Math.round(numeric));
}

function normalizeAbbaPattern(input) {
  if (typeof input !== "string") return null;
  const candidate = input.trim().toLowerCase();
  if (candidate === "male" || candidate === "m") return "male";
  if (candidate === "female" || candidate === "f") return "female";
  if (candidate === "rule_b" || candidate === "b") return "rule_b";
  if (candidate === "none") return "none";
  return null;
}

function normalizeDivision(input) {
  if (typeof input !== "string") return null;
  const candidate = input.trim().toLowerCase();
  if (!candidate) return null;
  if (candidate === "mixed" || candidate === "open" || candidate === "women") return candidate;
  if (candidate === "men" || candidate === "mens" || candidate === "male") return "open";
  if (candidate === "woman" || candidate === "womens" || candidate === "female") return "women";
  return candidate;
}

// "addTwoToHighest" is not a WFDF rule. Events saved with it are read as the
// official +1 cap so they still cap correctly, rather than silently losing the
// cap and becoming unendable.
function normalizeCapTargetMode(input) {
  if (typeof input !== "string") return "none";
  const candidate = input.trim().toLowerCase();
  if (
    candidate === "addonetohighest" ||
    candidate === "add_one_to_highest" ||
    candidate === "addtwotohighest" ||
    candidate === "add_two_to_highest"
  ) {
    return "addOneToHighest";
  }
  return "none";
}

function normalizeHalftimeTriggerType(input) {
  if (input === "manual" || input === "pointCap" || input === "timeCap") {
    return input;
  }
  return "unknown";
}

const getGameTimeCapMinutes = (rules) =>
  rules?.game?.timeCapMinutes ?? rules?.game?.hardCapMinutes;
const getGameTimeCapTargetMode = (rules) =>
  rules?.game?.timeCapTargetMode ?? rules?.game?.hardCapTargetMode;
const getHalfPointTarget = (rules) =>
  rules?.half?.halftimePointTarget ?? rules?.half?.pointTarget;
const getHalfBreakMinutes = (rules) =>
  rules?.half?.halftimeBreakMinutes ?? rules?.half?.breakMinutes;
const getHalfCapMinutes = (rules) =>
  rules?.half?.halftimeCapMinutes ?? rules?.half?.timeCapMinutes;
const getHalfCapTargetMode = (rules) =>
  rules?.half?.halftimeCapTargetMode ?? rules?.half?.timeCapTargetMode;
// The hard cap is an overtime allowance after the time cap (2026-11-11). It has
// its own key: the legacy `game.hardCapMinutes` meant the time cap, and the
// wizard's interim `game.softCapMinutes` (minutes from kick-off) is ignored.
const getHardCapAfterMinutes = (rules) => {
  // Also accept a bare number, which a hand edit in the TD data table may write.
  const raw = rules?.game?.hardCap;
  const minutes = coerceOptionalNumber(
    typeof raw === "object" && raw !== null ? raw.minutesAfterTimeCap : raw
  );
  return minutes && minutes > 0 ? minutes : null;
};
const getClockRunningEnabled = (rules) =>
  rules?.clock?.isRunningGameClockEnabled ?? rules?.clock?.isRunningClockEnabled;
const getInterPointPullDeadlineSeconds = (rules) =>
  rules?.interPoint?.defencePullBySeconds ?? rules?.interPoint?.pullDeadlineSeconds;
const getInterPointOffenceOnGoalLineSeconds = (rules) =>
  rules?.interPoint?.offenceOnGoalLineBySeconds ?? rules?.interPoint?.offenceOnGoalLineSeconds;
const getInterPointOffenceReadyBySeconds = (rules) =>
  rules?.interPoint?.offenceReadyBySeconds ?? rules?.interPoint?.offenceReadySeconds;
const getDiscussionCaptainInterventionSeconds = (rules) =>
  rules?.discussions?.captainInterventionSeconds ?? rules?.discussions?.captainSeconds;
const getInterPointTimeoutAddsSeconds = (rules) =>
  rules?.interPoint?.prePullTimeoutAddsSeconds ?? rules?.interPoint?.timeoutAddsSeconds;
const getInterPointAreTimeoutsStacked = (rules) =>
  rules?.interPoint?.areTimeoutsStackedBeforePull ?? rules?.interPoint?.areTimeoutsStacked;
const getDiscInPlayNewDiscSeconds = (rules) =>
  rules?.discInPlay?.postPullDiscToRestRetrievalMaxSeconds ??
  rules?.discInPlay?.oobTurnoverDiscToRestRetrievalMaxSeconds ??
  rules?.discInPlay?.newDiscRetrievalMaxSeconds;

function normalizeEventRules(rawRules) {
  const baseRaw = DEFAULT_EVENT_RULES;
  if (!rawRules) {
    const division = normalizeDivision(baseRaw.division) || "mixed";
    const mixedRatioRule = baseRaw.mixedRatio?.ratioRule || null;
    return {
      division,
      matchDuration: coerceRuleNumber(getGameTimeCapMinutes(baseRaw), DEFAULT_DURATION),
      halftimeMinutes: coerceRuleNumber(getHalfCapMinutes(baseRaw), 0),
      halftimeBreakMinutes: coerceRuleNumber(getHalfBreakMinutes(baseRaw), 0),
      halftimeScoreThreshold: coerceRuleNumber(getHalfPointTarget(baseRaw), HALFTIME_SCORE_THRESHOLD),
      timeoutSeconds: coerceRuleNumber(baseRaw.timeouts.durationSeconds, DEFAULT_TIMEOUT_SECONDS),
      timeoutsTotal: coerceRuleNumber(baseRaw.timeouts.perTeamPerGame, 0),
      timeoutsPerHalf: 0,
      interPointSeconds: coerceRuleNumber(
        getInterPointPullDeadlineSeconds(baseRaw) ?? getInterPointTimeoutAddsSeconds(baseRaw),
        DEFAULT_INTERPOINT_SECONDS
      ),
      discussionSeconds: coerceRuleNumber(
        baseRaw.discussions.restartPlayMaxSeconds,
        DEFAULT_DISCUSSION_SECONDS
      ),
      abbaPattern:
        baseRaw.mixedRatio?.isEnabled
          ? mixedRatioRule === "B"
            ? "rule_b"
            : DEFAULT_ABBA_PATTERN_WHEN_ENABLED
          : "none",
      runningClockEnabled: Boolean(getClockRunningEnabled(baseRaw)),
      gamePointTarget: coerceOptionalNumber(baseRaw.game.pointTarget),
      gameTimeCapTargetMode: normalizeCapTargetMode(getGameTimeCapTargetMode(baseRaw)),
      gameHardCapAfterMinutes: getHardCapAfterMinutes(baseRaw),
      halftimeCapTargetMode: normalizeCapTargetMode(getHalfCapTargetMode(baseRaw)),
      interPointPullDeadlineSeconds: coerceRuleNumber(
        getInterPointPullDeadlineSeconds(baseRaw),
        DEFAULT_INTERPOINT_SECONDS
      ),
      interPointOffenceOnGoalLineSeconds: coerceRuleNumber(
        getInterPointOffenceOnGoalLineSeconds(baseRaw),
        0
      ),
      interPointOffenceReadyBySeconds: coerceRuleNumber(
        getInterPointOffenceReadyBySeconds(baseRaw),
        0
      ),
      discussionCaptainInterventionSeconds: coerceRuleNumber(
        getDiscussionCaptainInterventionSeconds(baseRaw),
        0
      ),
      interPointTimeoutAddsSeconds: coerceRuleNumber(
        getInterPointTimeoutAddsSeconds(baseRaw),
        DEFAULT_TIMEOUT_SECONDS
      ),
      interPointAreTimeoutsStacked: Boolean(getInterPointAreTimeoutsStacked(baseRaw)),
      inPointOffenceSetSeconds: coerceRuleNumber(baseRaw.inPointTimeout.offenceSetSeconds, 0),
      inPointDefenceCheckMaxSeconds: coerceRuleNumber(
        baseRaw.inPointTimeout.defenceCheckMaxSeconds,
        0
      ),
      inPointDefenceCheckWithinSecondsAfterOffenceSet: coerceRuleNumber(
        baseRaw.inPointTimeout.defenceCheckWithinSecondsAfterOffenceSet,
        0
      ),
      discussionAutoContestSeconds: coerceRuleNumber(
        baseRaw.discussions.autoContestSeconds,
        baseRaw.discussions.restartPlayMaxSeconds
      ),
      discInPlayPivotCentralSeconds: coerceRuleNumber(
        baseRaw.discInPlay.pivotCentralZoneMaxSeconds,
        0
      ),
      discInPlayPivotEndzoneSeconds: coerceRuleNumber(
        baseRaw.discInPlay.pivotEndZoneMaxSeconds,
        0
      ),
      discInPlayNewDiscSeconds: coerceRuleNumber(getDiscInPlayNewDiscSeconds(baseRaw), 0),
      mixedRatioEnabled: division === "mixed" && Boolean(baseRaw.mixedRatio?.isEnabled),
      mixedRatioRule,
      mixedRatioChooser:
        baseRaw.mixedRatio?.ratioRuleA?.chooser ||
        baseRaw.mixedRatio?.initialRatioChoosingTeam ||
        null,
      raw: baseRaw,
    };
  }

  let parsed = rawRules;
  if (typeof rawRules === "string") {
    try {
      parsed = JSON.parse(rawRules);
    } catch {
      parsed = rawRules;
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return normalizeEventRules(null);
  }

  const mergedRaw = {
    ...baseRaw,
    ...(parsed || {}),
    game: { ...baseRaw.game, ...(parsed.game || {}) },
    half: { ...baseRaw.half, ...(parsed.half || {}) },
    clock: { ...baseRaw.clock, ...(parsed.clock || {}) },
    interPoint: { ...baseRaw.interPoint, ...(parsed.interPoint || {}) },
    timeouts: { ...baseRaw.timeouts, ...(parsed.timeouts || {}) },
    inPointTimeout: { ...baseRaw.inPointTimeout, ...(parsed.inPointTimeout || {}) },
    discussions: { ...baseRaw.discussions, ...(parsed.discussions || {}) },
    discInPlay: { ...baseRaw.discInPlay, ...(parsed.discInPlay || {}) },
    mixedRatio: { ...baseRaw.mixedRatio, ...(parsed.mixedRatio || {}) },
  };

  const division = normalizeDivision(mergedRaw.division) || normalizeDivision(baseRaw.division) || "mixed";
  const abbaPattern = normalizeAbbaPattern(parsed.abbaPattern);
  const mixedRatioRule = mergedRaw.mixedRatio?.ratioRule || null;
  const mixedRatioEnabled =
    division === "mixed" && Boolean(mergedRaw.mixedRatio?.isEnabled);
  let derivedAbbaPattern =
    abbaPattern ||
    (Object.prototype.hasOwnProperty.call(parsed, "abbaEnabled")
      ? parsed.abbaEnabled
        ? DEFAULT_ABBA_PATTERN_WHEN_ENABLED
        : "none"
      : mixedRatioEnabled
        ? DEFAULT_ABBA_PATTERN_WHEN_ENABLED
        : "none");
  if (!mixedRatioEnabled) {
    derivedAbbaPattern = "none";
  } else if (mixedRatioRule === "B" && !abbaPattern) {
    // Event plays Rule B (end zone decision): lines are chosen point by point.
    derivedAbbaPattern = "rule_b";
  }

  const gamePointTarget = coerceOptionalNumber(mergedRaw.game?.pointTarget);

  return {
    division,
    matchDuration: coerceRuleNumber(
      getGameTimeCapMinutes(mergedRaw),
      coerceRuleNumber(getGameTimeCapMinutes(baseRaw), DEFAULT_DURATION)
    ),
    halftimeMinutes: coerceRuleNumber(
      getHalfCapMinutes(mergedRaw),
      coerceRuleNumber(getHalfCapMinutes(baseRaw), 0)
    ),
    halftimeBreakMinutes: coerceRuleNumber(
      getHalfBreakMinutes(mergedRaw),
      coerceRuleNumber(getHalfBreakMinutes(baseRaw), 0)
    ),
    halftimeScoreThreshold: coerceRuleNumber(
      getHalfPointTarget(mergedRaw),
      coerceRuleNumber(getHalfPointTarget(baseRaw), HALFTIME_SCORE_THRESHOLD)
    ),
    timeoutSeconds: coerceRuleNumber(
      mergedRaw.timeouts?.durationSeconds,
      coerceRuleNumber(baseRaw.timeouts.durationSeconds, DEFAULT_TIMEOUT_SECONDS)
    ),
    timeoutsTotal: coerceRuleNumber(
      mergedRaw.timeouts?.perTeamPerGame,
      coerceRuleNumber(baseRaw.timeouts.perTeamPerGame, 0)
    ),
    timeoutsPerHalf: coerceRuleNumber(mergedRaw.timeouts?.perHalf, 0),
    interPointSeconds: coerceRuleNumber(
      getInterPointPullDeadlineSeconds(mergedRaw) ??
        getInterPointTimeoutAddsSeconds(mergedRaw),
      coerceRuleNumber(
        getInterPointPullDeadlineSeconds(baseRaw) ?? getInterPointTimeoutAddsSeconds(baseRaw),
        DEFAULT_INTERPOINT_SECONDS
      )
    ),
    discussionSeconds: coerceRuleNumber(
      mergedRaw.discussions?.restartPlayMaxSeconds,
      coerceRuleNumber(baseRaw.discussions.restartPlayMaxSeconds, DEFAULT_DISCUSSION_SECONDS)
    ),
    abbaPattern: derivedAbbaPattern,
    runningClockEnabled: Boolean(getClockRunningEnabled(mergedRaw)),
    gamePointTarget,
    gameTimeCapTargetMode: normalizeCapTargetMode(getGameTimeCapTargetMode(mergedRaw)),
    gameHardCapAfterMinutes: getHardCapAfterMinutes(mergedRaw),
    halftimeCapTargetMode: normalizeCapTargetMode(getHalfCapTargetMode(mergedRaw)),
    interPointPullDeadlineSeconds: coerceRuleNumber(
      getInterPointPullDeadlineSeconds(mergedRaw),
      coerceRuleNumber(getInterPointPullDeadlineSeconds(baseRaw), DEFAULT_INTERPOINT_SECONDS)
    ),
    interPointOffenceOnGoalLineSeconds: coerceRuleNumber(
      getInterPointOffenceOnGoalLineSeconds(mergedRaw),
      coerceRuleNumber(getInterPointOffenceOnGoalLineSeconds(baseRaw), 0)
    ),
    interPointOffenceReadyBySeconds: coerceRuleNumber(
      getInterPointOffenceReadyBySeconds(mergedRaw),
      coerceRuleNumber(getInterPointOffenceReadyBySeconds(baseRaw), 0)
    ),
    discussionCaptainInterventionSeconds: coerceRuleNumber(
      getDiscussionCaptainInterventionSeconds(mergedRaw),
      coerceRuleNumber(getDiscussionCaptainInterventionSeconds(baseRaw), 0)
    ),
    interPointTimeoutAddsSeconds: coerceRuleNumber(
      getInterPointTimeoutAddsSeconds(mergedRaw),
      coerceRuleNumber(getInterPointTimeoutAddsSeconds(baseRaw), DEFAULT_TIMEOUT_SECONDS)
    ),
    interPointAreTimeoutsStacked: Boolean(getInterPointAreTimeoutsStacked(mergedRaw)),
    inPointOffenceSetSeconds: coerceRuleNumber(
      mergedRaw.inPointTimeout?.offenceSetSeconds,
      coerceRuleNumber(baseRaw.inPointTimeout.offenceSetSeconds, 0)
    ),
    inPointDefenceCheckMaxSeconds: coerceRuleNumber(
      mergedRaw.inPointTimeout?.defenceCheckMaxSeconds,
      coerceRuleNumber(baseRaw.inPointTimeout.defenceCheckMaxSeconds, 0)
    ),
    inPointDefenceCheckWithinSecondsAfterOffenceSet: coerceRuleNumber(
      mergedRaw.inPointTimeout?.defenceCheckWithinSecondsAfterOffenceSet,
      coerceRuleNumber(baseRaw.inPointTimeout.defenceCheckWithinSecondsAfterOffenceSet, 0)
    ),
    discussionAutoContestSeconds: coerceRuleNumber(
      mergedRaw.discussions?.autoContestSeconds,
      coerceRuleNumber(
        baseRaw.discussions.autoContestSeconds ?? baseRaw.discussions.restartPlayMaxSeconds,
        baseRaw.discussions.restartPlayMaxSeconds
      )
    ),
    discInPlayPivotCentralSeconds: coerceRuleNumber(
      mergedRaw.discInPlay?.pivotCentralZoneMaxSeconds,
      coerceRuleNumber(baseRaw.discInPlay.pivotCentralZoneMaxSeconds, 0)
    ),
    discInPlayPivotEndzoneSeconds: coerceRuleNumber(
      mergedRaw.discInPlay?.pivotEndZoneMaxSeconds,
      coerceRuleNumber(baseRaw.discInPlay.pivotEndZoneMaxSeconds, 0)
    ),
    discInPlayNewDiscSeconds: coerceRuleNumber(
      getDiscInPlayNewDiscSeconds(mergedRaw),
      coerceRuleNumber(getDiscInPlayNewDiscSeconds(baseRaw), 0)
    ),
    mixedRatioEnabled,
    mixedRatioRule,
    mixedRatioChooser:
      mergedRaw.mixedRatio?.ratioRuleA?.chooser ||
      mergedRaw.mixedRatio?.initialRatioChoosingTeam ||
      null,
    raw: mergedRaw,
  };
}

const DEFAULT_RULES = normalizeEventRules(DEFAULT_EVENT_RULES);

function deriveTimerStateFromSnapshot(
  snapshot,
  fallbackSeconds,
  fallbackLabel = DEFAULT_TIMER_LABEL,
  options = {}
) {
  // The primary clock runs negative during overtime, so it must not be clamped at
  // zero on restore — doing so drops the elapsed overtime and stops the clock.
  const { allowNegative = false } = options;
  const clamp = (value) => (allowNegative ? value : Math.max(0, value));
  const safeFallback = Number.isFinite(fallbackSeconds) ? fallbackSeconds : 0;
  const baseSeconds = Number.isFinite(snapshot?.seconds)
    ? snapshot.seconds
    : safeFallback;
  let remaining = clamp(Math.round(baseSeconds));

  if (snapshot?.running && typeof snapshot.savedAt === "number") {
    const elapsed = Math.floor((Date.now() - snapshot.savedAt) / 1000);
    if (Number.isFinite(elapsed) && elapsed > 0) {
      remaining = clamp(remaining - elapsed);
    }
  }

  const totalSeconds = Number.isFinite(snapshot?.totalSeconds)
    ? snapshot.totalSeconds
    : safeFallback;

  return {
    seconds: remaining,
    running: Boolean(snapshot?.running) && (allowNegative || remaining > 0),
    label: snapshot?.label || fallbackLabel,
    totalSeconds,
  };
}

function normalizeTrackedSecondaryEvent(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;

  const endCode = typeof snapshot.endCode === "string" ? snapshot.endCode.trim() : "";
  if (!endCode) return null;

  const teamKey = snapshot.teamKey === "A" || snapshot.teamKey === "B" ? snapshot.teamKey : null;
  const followUpSeconds = Number.isFinite(snapshot.followUp?.seconds)
    ? Math.max(0, Math.round(snapshot.followUp.seconds))
    : 0;
  const followUp =
    followUpSeconds > 0
      ? {
          seconds: followUpSeconds,
          label:
            typeof snapshot.followUp?.label === "string" && snapshot.followUp.label.trim()
              ? snapshot.followUp.label
              : DEFAULT_SECONDARY_LABEL,
          kind: typeof snapshot.followUp?.kind === "string" ? snapshot.followUp.kind : null,
        }
      : null;

  return {
    endCode,
    teamKey,
    followUp,
  };
}

function getLastUnmatchedEventStart(entries, startCode, endCode) {
  if (!Array.isArray(entries) || !startCode || !endCode) return null;
  const openStarts = [];
  entries.forEach((entry) => {
    if (!entry) return;
    if (entry.eventCode === startCode) {
      openStarts.push(entry);
      return;
    }
    if (entry.eventCode === endCode && openStarts.length > 0) {
      openStarts.pop();
    }
  });
  return openStarts.length > 0 ? openStarts[openStarts.length - 1] : null;
}

function normalizeSeconds(value, fallback = 0, options = {}) {
  const { min = 0, max = null } = options;
  const numeric = Number.isFinite(value) ? value : fallback;
  let next = Math.round(numeric);
  if (typeof max === "number") {
    next = Math.min(max, next);
  }
  if (typeof min === "number") {
    next = Math.max(min, next);
  }
  return next;
}

function computeRemainingSeconds(anchor, isRunning, fallback = 0, options = {}) {
  const { minSeconds = 0 } = options;
  const base = normalizeSeconds(anchor?.baseSeconds, fallback, { min: minSeconds });
  if (!isRunning || !anchor?.anchorTimestamp) {
    return base;
  }
  const elapsedSeconds = Math.floor((Date.now() - anchor.anchorTimestamp) / 1000);
  const raw = base - elapsedSeconds;
  if (typeof minSeconds === "number") {
    return Math.max(minSeconds, raw);
  }
  return raw;
}

export function useScoreKeeperData(formatKey = DEFAULT_SCOREKEEPER_FORMAT, options = {}) {
  // The format is fixed for the life of the console session: it shapes the
  // rules, the log and the session key, so it is resolved once from the URL and
  // never re-derived mid-match. Memoised on the key alone so the identity is
  // stable across renders and safe in dependency arrays.
  const format = useMemo(() => resolveScorekeeperFormat(formatKey), [formatKey]);
  const capabilities = format.capabilities;

  // Where reads and writes go (scorekeeperBackend.js). Fixed for the life of
  // the console, so it is held in a ref and never needed in dependency lists.
  const backendRef = useRef(options.backend || SUPABASE_SCOREKEEPER_BACKEND);
  const sessionRuleset = backendRef.current.sessionRuleset || format.sessionRuleset;

  const { session, roles } = useAuth();
  const userId = session?.user?.id ?? backendRef.current.guestUserId ?? null;

  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState(null);
  const [selectedEventId, setSelectedEventId] = useState(null);

  const [matches, setMatches] = useState([]);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesError, setMatchesError] = useState(null);
  const [selectedMatchId, setSelectedMatchId] = useState(null);
  const [venueLookup, setVenueLookup] = useState({});

  const [activeMatch, setActiveMatch] = useState(null);
  const [initialising, setInitialising] = useState(false);
  const [abbaLines, setAbbaLines] = useState(DEFAULT_ABBA_LINES);

  const [setupForm, setSetupForm] = useState(() => ({ ...DEFAULT_SETUP_FORM }));

  const [rules, setRules] = useState(() => ({ ...DEFAULT_RULES }));
  const [rulesManuallyEdited, setRulesManuallyEdited] = useState(false);

  const [score, setScore] = useState({ a: 0, b: 0 });
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [matchEventOptions, setMatchEventOptions] = useState([]);
  const [matchEventsError, setMatchEventsError] = useState(null);
  const [pendingEntries, setPendingEntries] = useState([]);
  const [timerSeconds, setTimerSeconds] = useState(DEFAULT_DURATION * 60);
  const [timerRunning, setTimerRunning] = useState(false);
  const [secondarySeconds, setSecondarySeconds] = useState(DEFAULT_RULES.timeoutSeconds);
  const [secondaryRunning, setSecondaryRunning] = useState(false);
  const [secondaryLabel, setSecondaryLabel] = useState(DEFAULT_SECONDARY_LABEL);
  // What the secondary timer is counting, carried explicitly rather than
  // inferred from `secondaryLabel`. The label is display copy; this drives the
  // phase guidance and the colour bands (see secondaryTimerPhases.js).
  const [secondaryKind, setSecondaryKind] = useState(null);
  const [consoleError, setConsoleError] = useState(null);
  const [rosters, setRosters] = useState({ teamA: [], teamB: [] });
  const [rostersLoading, setRostersLoading] = useState(false);
  const [rostersError, setRostersError] = useState(null);
  const [timeModalOpen, setTimeModalOpen] = useState(false);
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [scoreModalState, setScoreModalState] = useState({
    open: false,
    team: null,
    mode: "add",
    // An identity (server id / optimistic id), never a position: `logs` is
    // insertion-ordered while the list renders newest-first.
    logRef: null,
    openedAt: null,
  });
  const [scoreForm, setScoreForm] = useState({ scorerId: "", assistId: "" });
  const [timeoutUsage, setTimeoutUsage] = useState({ ...DEFAULT_TIMEOUT_USAGE });
  // Match-wide timeout usage at the moment halftime ended. Subtracting it from
  // `timeoutUsage` gives usage in the current half, which is what a per-half
  // allowance is measured against. Zero for the whole first half.
  const [halftimeTimeoutBaseline, setHalftimeTimeoutBaseline] = useState({
    ...DEFAULT_TIMEOUT_USAGE,
  });
  const [timerLabel, setTimerLabel] = useState(DEFAULT_TIMER_LABEL);
const [secondaryTotalSeconds, setSecondaryTotalSeconds] = useState(
  DEFAULT_RULES.timeoutSeconds
);
const [secondaryFlashActive, setSecondaryFlashActive] = useState(false);
const [secondaryFlashPulse, setSecondaryFlashPulse] = useState(false);
const [secondaryFlashRateMs, setSecondaryFlashRateMs] = useState(400);
const [possessionTeam, setPossessionTeam] = useState(null);
// The team the operator tapped while the log could not say who has the disc
// ("Contested"). Used only while the replay returns no holder; the first entry
// that settles possession (a score, turnover, block) takes over from it.
const [assumedPossessionTeam, setAssumedPossessionTeam] = useState(null);
const assumePossession = useCallback((teamKey) => {
  setAssumedPossessionTeam(teamKey === "A" || teamKey === "B" ? teamKey : null);
}, []);
// Rule B (end zone decision): the gender line ("M" | "F") chosen for the point
// in play. It is consumed by the next score and then cleared.
const [pendingGenderLine, setPendingGenderLineState] = useState(null);
const pendingGenderLineRef = useRef(null);
const setPendingGenderLine = useCallback((value) => {
  const next = value === "M" || value === "F" ? value : null;
  pendingGenderLineRef.current = next;
  setPendingGenderLineState(next);
}, []);
const [halftimeTriggered, setHalftimeTriggered] = useState(false);
const [halftimeBreakActive, setHalftimeBreakActive] = useState(false);
  const [halftimeTriggerType, setHalftimeTriggerType] = useState("unknown");
  // State mirror of halftimeTriggeredThisMatchRef — see `automaticHalftimeSpent`.
  const [halftimeTriggerSpent, setHalftimeTriggerSpent] = useState(false);
  const [halftimeTimeCapArmed, setHalftimeTimeCapArmed] = useState(false);
  const [resumeCandidate, setResumeCandidate] = useState(null);
  const [resumeHandled, setResumeHandled] = useState(false);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeError, setResumeError] = useState(null);
  const [stoppageActive, setStoppageActive] = useState(false);

  useEffect(() => {
    let ignore = false;
    const loadAbbaLines = async () => {
      let data;
      try {
        data = await backendRef.current.loadAbbaLines();
      } catch (error) {
        console.error("[ScoreKeeper] Failed to load ABBA lines:", error?.message);
        return;
      }
      const fetched = (data || [])
        .filter((value) => typeof value === "string" && value.trim().length > 0);
      const nextLines = Array.from(new Set([...DEFAULT_ABBA_LINES, ...fetched]));
      if (!ignore) {
        setAbbaLines(nextLines);
      }
    };
    void loadAbbaLines();
    return () => {
      ignore = true;
    };
  }, []);

  const fetchRostersForTeams = useCallback(async (teamAId, teamBId, eventId) => {
    const [teamAPlayers, teamBPlayers] = await Promise.all([
      teamAId ? backendRef.current.getPlayersByTeam(teamAId, eventId) : [],
      teamBId ? backendRef.current.getPlayersByTeam(teamBId, eventId) : [],
    ]);
    return {
      teamA: teamAPlayers,
      teamB: teamBPlayers,
    };
  }, []);

  const loadMatchEventDefinitions = useCallback(async () => {
    try {
      const data = await backendRef.current.getMatchEventDefinitions();
      eventDefinitionsByIdRef.current = new Map((data ?? []).map((entry) => [entry.id, entry]));
      setMatchEventOptions(data ?? []);
      setMatchEventsError(null);
      return data ?? [];
    } catch (err) {
      const message =
        describeError(err, { action: "Load event types" });
      setMatchEventsError(message);
      return [];
    }
  }, []);

  const resolveEventTypeIdLocal = useCallback(
    async (code) => {
      const existing = matchEventOptions.find((option) => option.code === code);
      if (existing) return existing.id;
      const fresh = await loadMatchEventDefinitions();
      const match = fresh.find((option) => option.code === code);
      return match ? match.id : null;
    },
    [matchEventOptions, loadMatchEventDefinitions]
  );

  const loadEvents = useCallback(async (options = {}) => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      // Roles still loading: no events yet, and the selection is left alone
      // (a restored session may already have set it). A local backend
      // (scrimmage) does not depend on roles.
      if (!backendRef.current.local && !Array.isArray(roles)) {
        setEvents([]);
        return;
      }
      // The setup Refresh button asks for a fresh list (an event set live after
      // the console opened); if that read fails, the cached list is used as
      // before. The default call is unchanged.
      let filteredEvents;
      if (options.forceRefresh) {
        try {
          filteredEvents = await backendRef.current.listEvents(roles, { forceRefresh: true });
        } catch {
          filteredEvents = await backendRef.current.listEvents(roles);
        }
      } else {
        filteredEvents = await backendRef.current.listEvents(roles);
      }
      setEvents(filteredEvents);
      setSelectedEventId((previous) =>
        previous && filteredEvents.some((event) => event.id === previous) ? previous : null,
      );
    } catch (err) {
      setEventsError(describeError(err, { action: "Load events" }));
    } finally {
      setEventsLoading(false);
    }
  }, [roles]);

  const loadMatches = useCallback(
    async (eventIdOverride, options = {}) => {
      const targetEventId = eventIdOverride ?? selectedEventId;
      if (!targetEventId) return;

      const {
        preferredMatchId = null,
        preserveSelection = true,
        allowDefaultSelect = false,
        forceRefresh = false,
      } = options;

      setMatchesLoading(true);
      setMatchesError(null);
      try {
        // The setup Refresh button reads the server rather than the cache, so
        // a knockout match whose teams were just filled shows them. If that
        // read fails (no signal), the cached list is used, as before. The
        // default call is unchanged.
        let data;
        if (forceRefresh) {
          try {
            data = await backendRef.current.getMatchesByEvent(targetEventId, null, {
              includeFinished: false,
              forceRefresh: true,
            });
          } catch {
            data = await backendRef.current.getMatchesByEvent(targetEventId, null, {
              includeFinished: false,
            });
          }
        } else {
          data = await backendRef.current.getMatchesByEvent(targetEventId, null, {
            includeFinished: false,
          });
        }
        const setupMatches = (data || []).filter(isSetupMatchStatus);
        setMatches(setupMatches);

        if (setupMatches.length === 0) {
          setSelectedMatchId(null);
          return;
        }

        const requestedId =
          preferredMatchId ||
          (preserveSelection ? selectedMatchId : null) ||
          null;
        const matchExists = requestedId && setupMatches.some((match) => match.id === requestedId);
        if (matchExists) {
          setSelectedMatchId(requestedId);
          return;
        }
        setSelectedMatchId(allowDefaultSelect ? setupMatches[0].id : null);
      } catch (err) {
        setMatchesError(describeError(err, { action: "Load matches" }));
        setSelectedMatchId(null);
      } finally {
        setMatchesLoading(false);
      }
    },
    [selectedEventId, selectedMatchId]
  );

const currentMatchScoreRef = useRef({ a: 0, b: 0 });
// Mirrors `pendingEntries` so score derivation can read the live queue without taking
// it as a dependency (which would rebuild refreshMatchLogs on every queue change).
const pendingEntriesRef = useRef([]);
const matchIdRef = useRef(null);
const refreshMatchLogsRef = useRef(null);
// The log rows the console last built its log from, and the changes that
// arrived live since (numbered, so a read in flight can re-apply the ones it
// may have missed). See applyLiveLogChange.
const serverLogRowsRef = useRef({ matchId: null, rows: [] });
const liveLogChangesRef = useRef({ seq: 0, changes: [] });
const eventDefinitionsByIdRef = useRef(new Map());
// The scoring role (useMatchScoringRole), readable from write paths.
const scoringRoleRef = useRef(null);
const secondaryResetRef = useRef(null);
const secondaryResetTriggeredRef = useRef(false);
const resumeHydrationRef = useRef(false);
const primaryTimerAnchorRef = useRef({
  baseSeconds: DEFAULT_DURATION * 60,
  anchorTimestamp: null,
});
const secondaryTimerAnchorRef = useRef({
  baseSeconds: DEFAULT_RULES.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
  anchorTimestamp: null,
});
const activeSecondaryEventRef = useRef(null);
const secondaryTimerCompletedRef = useRef(false);
const restoreTrackedSecondaryCompletionRef = useRef(false);
// Always-current mirror of `logs`, updated inside the same setLogs that changes
// it. Guards that must not act on a stale read — "is this break already closed?"
// asked immediately after a write — read this instead of the state.
const logsRef = useRef([]);
const halftimeReconciliationKeyRef = useRef(null);
const halftimeEndInFlightRef = useRef(new Set());
// Set when an operator deletes a halftime log. Without it the time-cap effect below
// sees "past the cap, halftime not triggered" on the very next render and re-fires,
// making the deleted entry reappear instantly.
const halftimeTimeCapSuppressedRef = useRef(false);
// True once *any* halftime trigger has fired in this match. Halftime has three
// ways in (point cap, time cap, manual) but only one may be used, so this is
// what makes the other two dormant for the rest of the match.
const halftimeTriggeredThisMatchRef = useRef(false);
const previousSecondaryRunningRef = useRef(false);
const previousPrimaryRunningRef = useRef(false);
const stoppageActiveRef = useRef(false);
// Stoppage writes still on their way into `logsRef`. While one is in flight the
// local clock is ahead of the log, so a log refresh must not re-derive the clock.
const stoppageLogInFlightRef = useRef(0);
const appliedEventRulesRef = useRef(null);
const [trackedSecondaryEventVersion, setTrackedSecondaryEventVersion] = useState(0);
  const [matchStarted, setMatchStarted] = useState(false);
  const consoleReady = Boolean(activeMatch);

const selectedMatch = useMemo(
  () => matches.find((m) => m.id === selectedMatchId) || null,
  [matches, selectedMatchId]
);

useEffect(() => {
  const candidateIds = [activeMatch?.venue_id, selectedMatch?.venue_id].filter(
    (id) => id && venueLookup[id] === undefined,
  );
  if (candidateIds.length === 0) return;

  let ignore = false;
  backendRef.current.hydrateVenueLookup(candidateIds)
    .then((lookup) => {
      if (!ignore) {
        setVenueLookup((prev) => ({ ...prev, ...lookup }));
      }
    })
    .catch((err) => {
      console.error("[ScoreKeeper] Failed to load venues", err);
    });

  return () => {
    ignore = true;
  };
}, [activeMatch?.venue_id, selectedMatch?.venue_id, venueLookup]);

const getPrimaryRemainingSeconds = useCallback(
  () =>
    computeRemainingSeconds(primaryTimerAnchorRef.current, timerRunning, 0, {
      minSeconds: null,
    }),
  [timerRunning]
);

const getSecondaryRemainingSeconds = useCallback(
  () => computeRemainingSeconds(secondaryTimerAnchorRef.current, secondaryRunning),
  [secondaryRunning]
);

const commitPrimaryTimerState = useCallback(
  (seconds, running) => {
  const normalized = normalizeSeconds(seconds, 0, { min: null });
    primaryTimerAnchorRef.current = {
      baseSeconds: normalized,
      anchorTimestamp: running ? Date.now() : null,
    };
    setTimerSeconds(normalized);
    setTimerRunning(running);
    return normalized;
  },
  []
);

const commitSecondaryTimerState = useCallback(
  (seconds, running) => {
    const normalized = normalizeSeconds(seconds);
    secondaryTimerAnchorRef.current = {
      baseSeconds: normalized,
      anchorTimestamp: running ? Date.now() : null,
    };
    setSecondarySeconds(normalized);
    setSecondaryRunning(running);
    return normalized;
  },
  []
);

const markRulesManuallyEdited = useCallback(() => {
  setRulesManuallyEdited(true);
}, []);

useEffect(() => {
  pruneStoredMatchRules();
}, []);

// Persist the current rules as this match's override. Returns false when storage
// rejects the write (quota / private mode) so the caller can surface it.
const persistMatchRules = useCallback(
  (matchIdOverride = null) => {
    const targetMatchId = matchIdOverride || activeMatch?.id || selectedMatchId || null;
    if (!targetMatchId) return false;
    return saveMatchRules(targetMatchId, rules);
  },
  [activeMatch?.id, selectedMatchId, rules]
);

// Drop the override so the match falls back to its event's rules again.
const resetMatchRules = useCallback(
  (matchIdOverride = null) => {
    const targetMatchId = matchIdOverride || activeMatch?.id || selectedMatchId || null;
    if (!targetMatchId) return;
    clearMatchRules(targetMatchId);
    appliedEventRulesRef.current = null;
    setRulesManuallyEdited(false);
  },
  [activeMatch?.id, selectedMatchId]
);

const refreshPendingEntries = useCallback(async () => {
  try {
    const items = await backendRef.current.listOfflineQueue();
    setPendingEntries(items);
  } catch (err) {
    console.error("[ScoreKeeper] Failed to load offline queue:", err);
  }
}, []);

useEffect(() => {
  void refreshPendingEntries();
}, [refreshPendingEntries]);

useEffect(() => {
  pendingEntriesRef.current = pendingEntries;
}, [pendingEntries]);

const setTrackedSecondaryEvent = useCallback((nextEvent) => {
  activeSecondaryEventRef.current = normalizeTrackedSecondaryEvent(nextEvent);
  setTrackedSecondaryEventVersion((version) => version + 1);
}, []);

const clearLocalMatchState = useCallback(() => {
  setActiveMatch(null);
  setSelectedMatchId(null);
  setMatches([]);
    setRosters({ teamA: [], teamB: [] });
    logsRef.current = [];
    setLogs([]);
    setPendingEntries([]);
    setSetupForm({ ...DEFAULT_SETUP_FORM });
    setRules({ ...DEFAULT_RULES });
    setRulesManuallyEdited(false);
    setScore({ a: 0, b: 0 });
    setTimeoutUsage({ ...DEFAULT_TIMEOUT_USAGE });
    setHalftimeTimeoutBaseline({ ...DEFAULT_TIMEOUT_USAGE });
    setPossessionTeam(null);
    setAssumedPossessionTeam(null);
    setHalftimeTriggered(false);
    setHalftimeBreakActive(false);
    setHalftimeTriggerType("unknown");
    setHalftimeTimeCapArmed(false);
    halftimeTimeCapSuppressedRef.current = false;
    halftimeTriggeredThisMatchRef.current = false;
    setHalftimeTriggerSpent(false);
    setStoppageActive(false);
    setMatchStarted(false);
    commitPrimaryTimerState((DEFAULT_RULES.matchDuration || DEFAULT_DURATION) * 60, false);
    commitSecondaryTimerState(DEFAULT_RULES.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS, false);
    setTimerLabel(DEFAULT_TIMER_LABEL);
    setSecondaryLabel(DEFAULT_SECONDARY_LABEL);
    setSecondaryKind(null);
    setSecondaryTotalSeconds(DEFAULT_RULES.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS);
    secondaryResetRef.current = null;
    secondaryResetTriggeredRef.current = false;
    setTrackedSecondaryEvent(null);
    matchIdRef.current = null;
    if (userId) {
      clearScorekeeperSession(userId, sessionRuleset);
    }
  }, [
    userId,
    commitPrimaryTimerState,
    commitSecondaryTimerState,
    setTrackedSecondaryEvent,
  ]);

  const applyEventRules = useCallback(
    (nextRules, options = {}) => {
      const { force = false } = options;
      if (!nextRules) return;
      if (!force && rulesManuallyEdited) {
        return;
      }
      setRules(nextRules);
      setRulesManuallyEdited(false);
      const primarySeconds = (nextRules.matchDuration || DEFAULT_DURATION) * 60;
      commitPrimaryTimerState(primarySeconds, false);
      const timeoutSeconds = nextRules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS;
      commitSecondaryTimerState(timeoutSeconds, false);
      setSecondaryTotalSeconds(timeoutSeconds);
    },
    [commitPrimaryTimerState, commitSecondaryTimerState, rulesManuallyEdited]
  );

useEffect(() => {
  void loadEvents();
}, [loadEvents]);

useEffect(() => {
  loadMatchEventDefinitions();
}, [loadMatchEventDefinitions]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!userId) {
      setResumeCandidate(null);
      setResumeHandled(true);
      setResumeError(null);
      setResumeBusy(false);
      return;
    }
    const stored = loadScorekeeperSession(userId, sessionRuleset);
    // A snapshot written before formats were namespaced carries no ruleset;
    // treat it as the default format's ruleset, which is what the only console
    // that wrote it produced. Compare like with like — `ruleset` holds the
    // session namespace ("7v7"/"5v5"), not the format key ("full"/"lite"), so
    // falling back to the bare key could never match.
    const storedRuleset =
      stored?.data?.ruleset ||
      SCOREKEEPER_FORMATS[DEFAULT_SCOREKEEPER_FORMAT].sessionRuleset;
    if (storedRuleset === sessionRuleset && stored?.data?.matchId) {
      setResumeCandidate(stored.data);
      setResumeHandled(false);
      setResumeError(null);
      setResumeBusy(false);
    } else {
      setResumeCandidate(null);
      setResumeHandled(true);
      setResumeError(null);
      setResumeBusy(false);
    }
  }, [userId]);

useEffect(() => {
  if (!selectedEventId) {
    setMatches([]);
    setSelectedMatchId(null);
    return;
  }
  void loadMatches(selectedEventId);
}, [selectedEventId, loadMatches]);

  useEffect(() => {
    if (!selectedEventId) {
      appliedEventRulesRef.current = null;
      return;
    }
    if (resumeHydrationRef.current || matchStarted) return;
    // Never let event defaults stomp a saved per-match override.
    if (selectedMatchId && loadMatchRules(selectedMatchId)) return;
    const eventWithRules = events.find((evt) => evt.id === selectedEventId);
    if (!eventWithRules) return;
    const appliedKey = `event-${selectedEventId}`;
    if (appliedEventRulesRef.current === appliedKey) return;
    const normalizedRules = normalizeEventRules(eventWithRules.rules);
    applyEventRules(normalizedRules, { force: true });
    appliedEventRulesRef.current = appliedKey;
  }, [selectedEventId, selectedMatchId, events, applyEventRules, matchStarted]);

  useEffect(() => {
    if (resumeHydrationRef.current || matchStarted) return;
    const matchSource = activeMatch || selectedMatch;
    if (!matchSource?.id) return;
    const appliedKey = `match-${matchSource.id}`;
    if (appliedEventRulesRef.current === appliedKey) return;

    // A saved per-match override wins over the event defaults. It is already in the
    // flat normalized shape, so merge it onto the defaults rather than re-normalizing.
    const storedRules = loadMatchRules(matchSource.id);
    if (storedRules) {
      applyEventRules({ ...DEFAULT_RULES, ...storedRules }, { force: true });
      appliedEventRulesRef.current = appliedKey;
      return;
    }

    const rulesSource = matchSource.rules || matchSource.event?.rules || null;
    if (!rulesSource) return;
    applyEventRules(normalizeEventRules(rulesSource), { force: true });
    appliedEventRulesRef.current = appliedKey;
  }, [activeMatch, selectedMatch, applyEventRules, matchStarted]);

  useEffect(() => {
    const matchSource = activeMatch || selectedMatch;
    const teamA = matchSource?.team_a?.id || null;
    const teamB = matchSource?.team_b?.id || null;
    const targetMatchId = matchSource?.id || null;
    const matchEventId =
      matchSource?.event_id || matchSource?.event?.id || selectedEventId || null;

    if (!teamA && !teamB) {
      setRosters({ teamA: [], teamB: [] });
      refreshMatchLogsRef.current?.(null);
      return;
    }

    let ignore = false;
    setRostersLoading(true);
    setRostersError(null);

    fetchRostersForTeams(teamA, teamB, matchEventId)
      .then((data) => {
        if (!ignore) {
          setRosters(data);
        }
      })
      .catch((err) => {
        if (!ignore) {
          setRostersError(describeError(err, { action: "Load rosters" }));
        }
      })
      .finally(() => {
        if (!ignore) {
          setRostersLoading(false);
        }
      });

    refreshMatchLogsRef.current?.(targetMatchId);

    return () => {
      ignore = true;
    };
  }, [activeMatch, selectedMatch, selectedEventId, fetchRostersForTeams]);

useEffect(() => {
  if (resumeHydrationRef.current) {
    resumeHydrationRef.current = false;
    return;
  }
  setTimeoutUsage({ ...DEFAULT_TIMEOUT_USAGE });
  setHalftimeTimeoutBaseline({ ...DEFAULT_TIMEOUT_USAGE });
}, [rules.timeoutsTotal, rules.timeoutsPerHalf]);

useEffect(() => {
  if (!consoleReady && !resumeHydrationRef.current) {
    setMatchStarted(false);
    setStoppageActive(false);
  }
}, [consoleReady]);

useEffect(() => {
  if (!activeMatch?.id || resumeHydrationRef.current) return;
  setMatchStarted(false);
  setStoppageActive(false);
}, [activeMatch?.id]);

useEffect(() => {
  stoppageActiveRef.current = stoppageActive;
}, [stoppageActive]);

// Elapsed seconds into the current secondary timer, which is what the phase
// model is indexed by. `secondaryTotalSeconds` grows when a timer is extended,
// so elapsed is derived rather than counted.
const secondaryElapsedSeconds =
  Number.isFinite(secondaryTotalSeconds) && Number.isFinite(secondarySeconds)
    ? Math.max(0, secondaryTotalSeconds - secondarySeconds)
    : null;

// The tone the timer is in right now: the worse of the rule-driven phase it has
// reached and how little time is left. Every colour and the flash cadence read
// this one value, so a rule edit moves them together.
const secondaryTone = useMemo(
  () =>
    secondaryRunning
      ? getSecondaryTimerTone(secondaryKind, rules, {
          elapsedSeconds: secondaryElapsedSeconds,
          remainingSeconds: secondarySeconds,
        })
      : PHASE_TONES.NORMAL,
  [secondaryRunning, secondaryKind, rules, secondaryElapsedSeconds, secondarySeconds]
);

useEffect(() => {
  if (!secondaryRunning) {
    setSecondaryFlashActive(false);
    setSecondaryFlashPulse(false);
    return;
  }
  const nextRate = getFlashRateMs(secondaryTone);
  if (nextRate === null) {
    setSecondaryFlashActive(false);
    setSecondaryFlashPulse(false);
    return;
  }
  setSecondaryFlashRateMs(nextRate);
  setSecondaryFlashActive(true);
}, [secondaryRunning, secondaryTone]);

useEffect(() => {
  if (!secondaryFlashActive) return undefined;
  const interval = setInterval(() => {
    setSecondaryFlashPulse((prev) => !prev);
  }, secondaryFlashRateMs);
  return () => clearInterval(interval);
}, [secondaryFlashActive, secondaryFlashRateMs]);

useEffect(() => {
  if (resumeHydrationRef.current) return;
  if (!secondaryRunning) {
    setSecondaryTotalSeconds(rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS);
  }
}, [rules.timeoutSeconds, secondaryRunning]);

useEffect(() => {
  return () => {
    if (secondaryResetRef.current) {
      clearTimeout(secondaryResetRef.current);
    }
  };
}, []);

  // Overtime bounds, from the format. The clock counts negative past 00:00 (shown
  // as a red count-up) and keeps running until `match_end` is logged, even once a
  // team has reached the target: a score for the wrong team is deleted and
  // re-added, and the clock must not have stopped in between. `maxSeconds` is the
  // only ceiling, so a forgotten console does not run away.
  const overtimeFlags = format.flags.overtime;
  const allowOvertime = matchStarted;
  const overtimeFloorSeconds = Number.isFinite(overtimeFlags.maxSeconds)
    ? -Math.abs(overtimeFlags.maxSeconds)
    : null;

  useEffect(() => {
    if (!timerRunning && !secondaryRunning) return undefined;
    const tick = () => {
      if (timerRunning) {
        const remainingPrimary = getPrimaryRemainingSeconds();
        if (!allowOvertime && remainingPrimary <= 0) {
          commitPrimaryTimerState(0, false);
        } else if (
          overtimeFloorSeconds !== null &&
          remainingPrimary <= overtimeFloorSeconds
        ) {
          commitPrimaryTimerState(overtimeFloorSeconds, false);
        } else {
          setTimerSeconds(remainingPrimary);
        }
      }
      if (secondaryRunning) {
        const remainingSecondary = getSecondaryRemainingSeconds();
        if (remainingSecondary <= 0) {
          secondaryTimerCompletedRef.current = true;
          commitSecondaryTimerState(0, false);
        } else {
          setSecondarySeconds(remainingSecondary);
        }
      }
    };
    tick();
    const interval = setInterval(tick, TIMER_TICK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [
    timerRunning,
    secondaryRunning,
    getPrimaryRemainingSeconds,
    getSecondaryRemainingSeconds,
    commitSecondaryTimerState,
    commitPrimaryTimerState,
    allowOvertime,
    overtimeFloorSeconds,
  ]);

  // The target and both caps are derived from the log (matchCaps.js), never
  // stored: a cap acts at the next score, a deleted wrong-team point corrects
  // the target, and a reload on any device lands on the same state.
  // `timerSeconds` re-runs it each tick so the phase moves on as the clock
  // passes a cap; the helper reads the time itself.
  const matchCaps = useMemo(
    () =>
      deriveMatchCaps(logs, {
        pointTarget: rules.gamePointTarget,
        timeCapSeconds: (rules.matchDuration || DEFAULT_DURATION) * 60,
        timeCapTargetMode: rules.gameTimeCapTargetMode,
        hardCapAfterSeconds: rules.gameHardCapAfterMinutes
          ? rules.gameHardCapAfterMinutes * 60
          : null,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      logs,
      rules.gamePointTarget,
      rules.matchDuration,
      rules.gameTimeCapTargetMode,
      rules.gameHardCapAfterMinutes,
      timerSeconds,
    ]
  );
  const scoreTarget = matchCaps.target;

  useEffect(() => {
    const nextLabel = matchStarted
      ? CAP_TIMER_LABELS[matchCaps.phase] || DEFAULT_TIMER_LABEL
      : DEFAULT_TIMER_LABEL;
    if (timerLabel !== nextLabel) {
      setTimerLabel(nextLabel);
    }
  }, [matchStarted, matchCaps.phase, timerLabel]);

useEffect(() => {
  const matchSource = activeMatch || selectedMatch || null;
  if (matchSource) {
    const rulesSource = matchSource.rules || matchSource.event?.rules || null;
    const normalizedRules = normalizeEventRules(rulesSource);
    const isMixedDivision = normalizedRules.division === "mixed";
    const normalizedMatchAbba = normalizeAbbaPattern(matchSource.abba_pattern);
    setSetupForm({
      startTime: toDateTimeLocal(matchSource.start_time),
      startingTeamId: matchSource.starting_team_id || "",
      abbaPattern: isMixedDivision
        ? normalizedMatchAbba && normalizedMatchAbba !== "none"
          ? normalizedMatchAbba
          : normalizedRules.mixedRatioRule === "B"
            ? "rule_b"
            : normalizedMatchAbba ?? ""
        : "",
    });
    const allowAbba = isMixedDivision;
    setRules((prev) => {
      const nextAbba = allowAbba
        ? normalizedMatchAbba || prev.abbaPattern || "none"
        : "none";
      const nextDivision = normalizedRules.division;
      const nextMixedRatioEnabled = normalizedRules.mixedRatioEnabled;
      if (
        nextAbba === prev.abbaPattern &&
        nextDivision === prev.division &&
        nextMixedRatioEnabled === prev.mixedRatioEnabled
      ) {
        return prev;
      }
      return {
        ...prev,
        division: nextDivision,
        mixedRatioEnabled: nextMixedRatioEnabled,
        abbaPattern: nextAbba,
      };
    });
  } else {
    setSetupForm({
      startTime: toDateTimeLocal(),
      startingTeamId: "",
      abbaPattern: "",
    });
  }
}, [activeMatch, selectedMatch]);

useEffect(() => {
  if (!matchStarted) {
    setPossessionTeam(null);
    setAssumedPossessionTeam(null);
  }
}, [selectedMatchId, activeMatch?.id, matchStarted]);

useEffect(() => {
  if (!consoleReady && !resumeHydrationRef.current) {
    setHalftimeTriggered(false);
    setHalftimeTriggerType("unknown");
  }
}, [consoleReady]);

useEffect(() => {
  if (resumeHydrationRef.current) return;
  setHalftimeTriggered(false);
  setHalftimeTriggerType("unknown");
  halftimeTimeCapSuppressedRef.current = false;
  halftimeTriggeredThisMatchRef.current = false;
  setHalftimeTriggerSpent(false);
}, [activeMatch?.id]);

  useEffect(() => {
    if (!activeMatch) {
      matchIdRef.current = null;
      setScore({ a: 0, b: 0 });
      logsRef.current = [];
      setLogs([]);
      return;
    }

    const activeId = activeMatch.id;
    const hydrating = resumeHydrationRef.current;
    const isMatchSwitch = matchIdRef.current !== activeId;

    if (isMatchSwitch) {
      matchIdRef.current = activeId;
      // Clear the ref alongside the state: a guard reading it before the next
      // render would otherwise still see the previous match's log.
      logsRef.current = [];
      setLogs([]);
      if (!hydrating) {
        setTimeoutUsage({ A: 0, B: 0 });
        setHalftimeTimeoutBaseline({ A: 0, B: 0 });
        commitPrimaryTimerState((rules.matchDuration || DEFAULT_DURATION) * 60, false);
        commitSecondaryTimerState(rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS, false);
      }
    }

    // Start a newly selected match from 0-0 and let refreshMatchLogs fill in the counted
    // total. Seeding from score_a/score_b here would put a stale or already-inflated
    // published value on screen, and this effect also re-runs whenever activeMatch is
    // mutated in place (syncActiveMatchScore rewrites those columns after every point),
    // so seeding at all risks the columns overwriting the log-derived count.
    if (!hydrating && isMatchSwitch) {
      setScore({ a: 0, b: 0 });
    }
  }, [activeMatch, rules.matchDuration, rules.timeoutSeconds, commitPrimaryTimerState, commitSecondaryTimerState]);

  const displayTeamA =
    activeMatch?.team_a?.name || selectedMatch?.team_a?.name || "Team A";
  const displayTeamB = 
    activeMatch?.team_b?.name || selectedMatch?.team_b?.name || "Team B";
  const displayTeamAShort =
    activeMatch?.team_a?.short_name ||
    selectedMatch?.team_a?.short_name ||
    deriveShortName(displayTeamA);
  const displayTeamBShort =
    activeMatch?.team_b?.short_name ||
    selectedMatch?.team_b?.short_name ||
    deriveShortName(displayTeamB);
  const kickoffLabel = formatMatchTime(activeMatch?.start_time || selectedMatch?.start_time);
  const teamAId = activeMatch?.team_a?.id || selectedMatch?.team_a?.id || null;
  const teamBId = activeMatch?.team_b?.id || selectedMatch?.team_b?.id || null;
  const venueName =
    activeMatch?.venue?.name ||
    selectedMatch?.venue?.name ||
    (activeMatch?.venue_id && venueLookup[activeMatch.venue_id]) ||
    (selectedMatch?.venue_id && venueLookup[selectedMatch.venue_id]) ||
    null;
  const statusLabel = toDisplayStatusWord((activeMatch?.status || selectedMatch?.status || "pending").toUpperCase());
  const getAbbaDescriptor = useCallback(
    (orderIndex) => {
      if (!["male", "female"].includes(rules.abbaPattern) || orderIndex < 0) {
        return null;
      }
      const startGender = rules.abbaPattern === "male" ? "Male" : "Female";
      const alternateGender = startGender === "Male" ? "Female" : "Male";

      if (orderIndex === 0) {
        return `${startGender} 1st`;
      }

      const normalizedIndex = orderIndex - 1;
      const pairIndex = Math.floor(normalizedIndex / 2);
      const useStartGender = pairIndex % 2 === 1;
      const genderLabel = useStartGender ? startGender : alternateGender;
      const occurrenceLabel = normalizedIndex % 2 === 0 ? "1st" : "2nd";
      return `${genderLabel} ${occurrenceLabel}`;
    },
    [rules.abbaPattern]
  );
  const normalizeAbbaLine = useCallback(
    (line) => {
      const raw = typeof line === "string" ? line : "";
      const candidate = raw.trim() || "none";
      return abbaLines.includes(candidate) ? candidate : "none";
    },
    [abbaLines]
  );

  const isRuleB = rules.abbaPattern === "rule_b";
  const getAbbaLineCode = useCallback(
    (orderIndex) => {
      if (!["male", "female"].includes(rules.abbaPattern)) {
        return "none";
      }
      if (typeof orderIndex !== "number" || orderIndex < 0) {
        return "none";
      }
      const startCode = rules.abbaPattern === "male" ? "M" : "F";
      const alternateCode = startCode === "M" ? "F" : "M";

      // ABBA opens on a single starting-gender point, then settles into repeating
      // 2-point blocks: X1, Y1, Y2, X1, X2, Y1, Y2, ... Mirrors getAbbaDescriptor.
      if (orderIndex === 0) {
        return normalizeAbbaLine(`${startCode}1`);
      }

      const normalizedIndex = orderIndex - 1;
      const pairIndex = Math.floor(normalizedIndex / 2);
      const prefix = pairIndex % 2 === 1 ? startCode : alternateCode;
      const suffix = normalizedIndex % 2 === 0 ? "1" : "2";
      return normalizeAbbaLine(`${prefix}${suffix}`);
    },
    [rules.abbaPattern, normalizeAbbaLine]
  );
  const startingTeamId = activeMatch?.starting_team_id || setupForm.startingTeamId;
  // The team that pulls to open the match. Pulling means giving the disc away, so
  // the *other* team starts the first half on offence.
  const matchStartingTeamKey =
    startingTeamId === teamAId ? "A" : startingTeamId === teamBId ? "B" : null;
  const firstHalfReceivingTeamKey =
    matchStartingTeamKey === "A" ? "B" : matchStartingTeamKey === "B" ? "A" : null;
  // The pull flips at halftime, so the team that pulled first now receives. This
  // is a straight reset, not a continuation of the last point of the first half:
  // whoever held the disc when the half ended is irrelevant.
  const secondHalfReceivingTeamKey = matchStartingTeamKey;
  const matchDuration = rules.matchDuration || DEFAULT_DURATION;
  // Timeouts used in the current half. `timeoutUsage` counts the whole match and
  // is what a deletion refunds against, so the half is expressed as a baseline
  // captured at halftime rather than by resetting the counter.
  const timeoutUsageThisHalf = {
    A: Math.max(timeoutUsage.A - halftimeTimeoutBaseline.A, 0),
    B: Math.max(timeoutUsage.B - halftimeTimeoutBaseline.B, 0),
  };
  // A per-half allowance replenishes at halftime; with none configured the
  // per-game total is the only pool and match-wide usage is what counts.
  const usesPerHalfTimeouts = rules.timeoutsPerHalf > 0;
  const remainingTimeouts = usesPerHalfTimeouts
    ? {
        A: Math.max(rules.timeoutsPerHalf - timeoutUsageThisHalf.A, 0),
        B: Math.max(rules.timeoutsPerHalf - timeoutUsageThisHalf.B, 0),
      }
    : {
        A: Math.max(rules.timeoutsTotal - timeoutUsage.A, 0),
        B: Math.max(rules.timeoutsTotal - timeoutUsage.B, 0),
      };
  const reachedPointTarget = matchCaps.phase === CAP_PHASES.DECIDED;
  const canEndMatch = matchStarted;
  const possessionValue = possessionTeam === "A" ? 0 : possessionTeam === "B" ? 100 : 50;
  const possessionLeader =
    possessionTeam === "A"
      ? displayTeamA
      : possessionTeam === "B"
        ? displayTeamB
        : "Contested";
  const halfRemainingLabel = (teamKey) =>
    usesPerHalfTimeouts
      ? Math.max(rules.timeoutsPerHalf - timeoutUsageThisHalf[teamKey], 0)
      : "N/A";
  const sortedRosters = useMemo(
    () => ({
      teamA: sortRoster(rosters.teamA),
      teamB: sortRoster(rosters.teamB),
    }),
    [rosters.teamA, rosters.teamB]
  );

  const rosterOptionsForModal = useMemo(() => {
    if (scoreModalState.team === "B") {
      return sortedRosters.teamB;
    }
    if (scoreModalState.team === "A") {
      return sortedRosters.teamA;
    }
    return [];
  }, [scoreModalState.team, sortedRosters]);

  const formattedPrimaryClock = formatClock(timerSeconds);
  const formattedSecondaryClock = formatClock(secondarySeconds);
  const orderedLogs = useMemo(() => {
    const toEpoch = (entry = {}) => {
      const source = entry.timestamp || entry.createdAt || entry.created_at || null;
      const parsed = source ? new Date(source).getTime() : 0;
      return Number.isFinite(parsed) ? parsed : 0;
    };
    return [...logs].sort((a, b) => toEpoch(b) - toEpoch(a));
  }, [logs]);

  const scoreEventCount = useMemo(() => {
    return logs.reduce(
      (count, entry) =>
        entry.eventCode === MATCH_LOG_EVENT_CODES.SCORE ||
        entry.eventCode === MATCH_LOG_EVENT_CODES.CALAHAN
          ? count + 1
          : count,
      0
    );
  }, [logs]);

  const nextAbbaDescriptor = useMemo(() => {
    const code = getAbbaLineCode(scoreEventCount);
    return code && code !== "none" ? code : null;
  }, [getAbbaLineCode, scoreEventCount]);

  const buildSessionSnapshot = useCallback(() => {
    const matchId = activeMatch?.id || selectedMatchId;
    if (!userId || !matchId) return null;

    const now = Date.now();
    const primarySeconds = getPrimaryRemainingSeconds();
    const secondarySecondsSnapshot = getSecondaryRemainingSeconds();
    const snapshot = {
      ruleset: sessionRuleset,
      matchId,
      selectedMatchId,
      eventId: selectedEventId,
      matchStarted,
      setupForm: { ...setupForm },
      rules: { ...rules },
      score: { ...score },
      logs: Array.isArray(logs) ? [...logs] : [],
      pendingEntries: Array.isArray(pendingEntries) ? [...pendingEntries] : [],
      timer: {
        seconds: primarySeconds,
        running: timerRunning,
        label: timerLabel,
        savedAt: now,
        totalSeconds: (rules.matchDuration || DEFAULT_DURATION) * 60,
      },
      secondaryTimer: {
        seconds: secondarySecondsSnapshot,
        running: secondaryRunning,
        label: secondaryLabel,
        // Persisted so a resumed timer keeps its phase guidance and colours; it
        // cannot be recovered from the label.
        kind: secondaryKind,
        savedAt: now,
        totalSeconds: secondaryTotalSeconds,
      },
      activeSecondaryEvent: normalizeTrackedSecondaryEvent(activeSecondaryEventRef.current),
      timeoutUsage: { ...timeoutUsage },
      halftimeTimeoutBaseline: { ...halftimeTimeoutBaseline },
      possessionTeam,
      pendingGenderLine,
      halftimeTriggered,
      halftimeBreakActive,
      halftimeTriggerType,
      // Whether a halftime trigger has already been spent, so a reload cannot
      // hand the automatic checkers a second chance.
      halftimeTriggeredThisMatch: halftimeTriggeredThisMatchRef.current,
      halftimeTimeCapArmed,
      stoppageActive,
      // The match row and both rosters, so a reload with no signal can still
      // resume (handleResumeSession reads the network first and falls back to
      // these only when that read fails). Optional: older snapshots lack them.
      match: activeMatch?.id === matchId ? activeMatch : null,
      rosters:
        Array.isArray(rosters?.teamA) && Array.isArray(rosters?.teamB)
          ? { teamA: rosters.teamA, teamB: rosters.teamB }
          : null,
    };

    return snapshot;
  }, [
    activeMatch,
    rosters,
    activeMatch?.id,
    selectedMatchId,
    selectedEventId,
    matchStarted,
    setupForm,
    rules,
    score,
    timerRunning,
    timerLabel,
    secondaryRunning,
    secondaryLabel,
    secondaryKind,
    timeoutUsage,
    halftimeTimeoutBaseline,
    possessionTeam,
    pendingGenderLine,
    halftimeTriggered,
    halftimeBreakActive,
    halftimeTriggerType,
    halftimeTimeCapArmed,
    stoppageActive,
    secondaryTotalSeconds,
    userId,
    logs,
    pendingEntries,
    getPrimaryRemainingSeconds,
    getSecondaryRemainingSeconds,
  ]);

  const persistSessionImmediately = useCallback(() => {
    if (!resumeHandled || !userId) return;
    const snapshot = buildSessionSnapshot();
    if (snapshot) {
      saveScorekeeperSession(userId, snapshot, sessionRuleset);
    }
  }, [buildSessionSnapshot, resumeHandled, userId]);

  useEffect(() => {
    if (!resumeHandled || !userId) return undefined;
    const snapshot = buildSessionSnapshot();
    if (!snapshot) return undefined;
    const handle = setTimeout(() => {
      saveScorekeeperSession(userId, snapshot, sessionRuleset);
    }, SESSION_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [buildSessionSnapshot, resumeHandled, userId]);

  useEffect(() => {
    if (!resumeHandled || !userId) return undefined;
    if (typeof window === "undefined" || typeof document === "undefined") {
      return undefined;
    }

    const persistNow = () => {
      const snapshot = buildSessionSnapshot();
      if (snapshot) {
        saveScorekeeperSession(userId, snapshot, sessionRuleset);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        persistNow();
      }
    };

    // `visibilitychange` fires on document, not window.
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", persistNow);
    window.addEventListener("beforeunload", persistNow);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", persistNow);
      window.removeEventListener("beforeunload", persistNow);
    };
  }, [buildSessionSnapshot, resumeHandled, userId]);

  useEffect(() => {
    if (!resumeHandled || !userId) return;
    if (!activeSecondaryEventRef.current && trackedSecondaryEventVersion === 0) return;
    persistSessionImmediately();
  }, [
    persistSessionImmediately,
    resumeHandled,
    userId,
    trackedSecondaryEventVersion,
    secondaryRunning,
    secondaryTotalSeconds,
    secondaryLabel,
    secondaryKind,
    halftimeBreakActive,
  ]);
// `setLogs` that keeps `logsRef` in step synchronously. Use this wherever the new
// log is read back before React can re-render — the effect that mirrors `logs`
// into the ref runs after render, too late for a guard in the same tick.
const setLogsAndRef = useCallback((updater) => {
  const next = typeof updater === "function" ? updater(logsRef.current) : updater;
  logsRef.current = next;
  setLogs(next);
  return next;
}, []);

const cleanupOptimisticLog = useCallback(
  (optimisticId) => {
    if (!optimisticId) return;
    setLogsAndRef((prev) =>
      prev.filter(
        (entry) => !(entry.isOptimistic && entry.optimisticId && entry.optimisticId === optimisticId)
      )
    );
  },
  [setLogsAndRef]
);

const recordPendingEntry = useCallback(
  (entry) => {
    const matchId = entry?.matchId;
    const resolvedEventTypeId = Number.isFinite(entry?.eventTypeId) ? entry.eventTypeId : null;
    const eventTypeId =
      typeof resolvedEventTypeId === "number" && resolvedEventTypeId > 0
        ? resolvedEventTypeId
        : null;
    const eventTypeCode = entry?.eventCode || entry?.eventTypeCode || null;
    const optimisticId = entry?.optimisticId || null;
    if (!matchId) {
      setConsoleError((prev) => prev || "Cannot log event: missing match reference.");
      return;
    }
    if (!eventTypeId && !eventTypeCode) {
      setConsoleError((prev) => prev || "Cannot log event: missing event type.");
      return;
    }
    // A secondary scorekeeper corrects entries but never adds them: the
    // controls are locked, and this catches the automatic entries (a timer
    // running out) the console would otherwise write. The primary's device
    // writes those, and they arrive here live.
    if (scoringRoleRef.current?.canAddEntries === false) {
      cleanupOptimisticLog(optimisticId);
      console.info("[ScoreKeeper] Not the primary scorekeeper; entry not added:", eventTypeCode);
      return;
    }

    const createdAt = entry?.createdAt || new Date().toISOString();
    const normalizedEntry = {
      ...entry,
      matchId,
      eventTypeId,
      eventCode: eventTypeCode,
      createdAt,
      abbaLine:
        typeof entry?.abbaLine === "string" ? normalizeAbbaLine(entry.abbaLine) : entry?.abbaLine ?? null,
      optimisticId,
    };

    const dbPayload = {
      matchId: normalizedEntry.matchId,
      teamId: normalizedEntry.teamId ?? null,
      actorId: normalizedEntry.scorerId ?? null,
      secondaryActorId: normalizedEntry.assistId ?? null,
      abbaLine: normalizedEntry.abbaLine ?? null,
      createdAt: normalizedEntry.createdAt ?? null,
      optimisticId: optimisticId || null,
    };
    if (normalizedEntry.eventTypeId) {
      dbPayload.eventTypeId = normalizedEntry.eventTypeId;
    }
    if (normalizedEntry.eventCode) {
      dbPayload.eventTypeCode = normalizedEntry.eventCode;
    }
    // A break has one end. The local guards in `logSimpleEvent` only see this
    // device's log; this makes the write itself re-check the database, so a
    // reload, a second device or a replayed queue cannot add a second one.
    // Stored with the payload, so a queued write checks again when it flushes.
    if (normalizedEntry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END) {
      dbPayload.onlyIfHalftimeOpen = true;
    }

    const queueId = optimisticId || createQueueId("match-log");
    // Name the specific event in any error, so "score" vs "timeout_start" is obvious.
    const eventLabel = String(eventTypeCode || "match event").replace(/_/g, " ");

    void (async () => {
      const queueForRetry = async () => {
        try {
          await backendRef.current.enqueueMatchLogEntry(dbPayload, { id: queueId });
          await refreshPendingEntries();
        } catch (err) {
          console.error("[ScoreKeeper] Failed to queue match log entry:", err);
        }
      };

      if (DB_WRITES_DISABLED) {
        console.warn("[ScoreKeeper] DB writes are temporarily disabled. Skipping save.", dbPayload);
        await queueForRetry();
        setConsoleError(
          (prev) => prev || `Offline mode is on — ${eventLabel} is queued, not saved.`
        );
        return;
      }

      if (!backendRef.current.local && typeof navigator !== "undefined" && navigator.onLine === false) {
        await queueForRetry();
        setConsoleError((prev) => prev || describeQueuedWrite(eventLabel));
        return;
      }

      try {
        const created = await backendRef.current.createMatchLogEntry(dbPayload);
        // Keep the optimistic entry until a refresh brings the server row in:
        // `refreshMatchLogs` drops it then, matched on optimistic_id. Removing it
        // here left the log without the entry until that refresh landed, and for
        // a halftime_end that gap re-opened the break: the reconciliation effect
        // saw an open halftime_start past its end time and logged a second
        // halftime_end. Only a database without the optimistic_id column (which
        // cannot match the rows up) still swaps the entry out here.
        if (!created?.optimistic_id) {
          cleanupOptimisticLog(optimisticId);
        }
        await backendRef.current.removeOfflineQueueItem(queueId);
        await refreshPendingEntries();
        const refresh = refreshMatchLogsRef.current;
        if (refresh) {
          void refresh(matchId);
        }
      } catch (err) {
        // Someone else is primary now (a takeover): the database will refuse
        // this every time, so it is not queued. Learn who, and say so.
        if (isNotPrimaryScorekeeperError(err)) {
          cleanupOptimisticLog(optimisticId);
          await backendRef.current.removeOfflineQueueItem(queueId);
          await refreshPendingEntries();
          setConsoleError(describeError(err, { action: `Save ${eventLabel}` }));
          void scoringRoleRef.current?.join?.(matchId);
          return;
        }
        console.error("[ScoreKeeper] Failed to persist match log entry:", err);
        await queueForRetry();
        await backendRef.current.markOfflineQueueFailure(queueId);
        setConsoleError((prev) =>
          prev ||
          describeError(err, {
            action: `Save ${eventLabel}`,
            queued: "kept locally and retrying",
          })
        );
      }
    })();
  },
  [setConsoleError, normalizeAbbaLine, cleanupOptimisticLog, refreshPendingEntries]
);
// Timer panel backgrounds. Both are consumed by the view — the panels used to
// carry a fixed green and these were computed and thrown away, so the secondary
// timer never changed colour as it ran down.
//
// Primary: red past 00:00 (overtime), green while running, slate when paused.
const primaryTimerBg =
  timerSeconds <= 0 ? "bg-[#fee2e2]" : timerRunning ? "bg-[#dcfce7]" : "bg-[#e2e8f0]";

// Secondary: driven by the phase tone, so the colour changes when the rules say
// the situation escalates rather than at a hardcoded second count. Flashing
// alternates the two shades of the current tone.
const SECONDARY_TONE_BG = {
  [PHASE_TONES.NORMAL]: { steady: "bg-[#dcfce7]", pulse: "bg-[#bbf7d0]" },
  [PHASE_TONES.WARNING]: { steady: "bg-[#fef3c7]", pulse: "bg-[#fcd34d]" },
  [PHASE_TONES.URGENT]: { steady: "bg-[#fed7aa]", pulse: "bg-[#fb923c]" },
};

const secondaryTimerBg = (() => {
  if (!secondaryRunning) {
    // Expired reads as spent; an idle timer is neutral.
    return secondarySeconds === 0 ? "bg-[#f8cad6]" : "bg-[#f8f1ff]";
  }
  const palette = SECONDARY_TONE_BG[secondaryTone] || SECONDARY_TONE_BG[PHASE_TONES.NORMAL];
  return secondaryFlashActive && secondaryFlashPulse ? palette.pulse : palette.steady;
})();

const startSecondaryTimer = useCallback(
    (duration, label, kind = null) => {
      const normalized = normalizeSeconds(duration);
      if (!normalized) return;

      let nextTotal = normalized;
      let nextSeconds = normalized;

      if (secondaryRunning) {
        const currentRemaining = Math.max(0, getSecondaryRemainingSeconds());
        const baseTotal =
          Number.isFinite(secondaryTotalSeconds) && secondaryTotalSeconds > 0
            ? secondaryTotalSeconds
            : currentRemaining;
        const elapsed = Math.max(0, baseTotal - currentRemaining);
        nextTotal = baseTotal + normalized;
        nextSeconds = Math.max(0, nextTotal - elapsed);
      }

      commitSecondaryTimerState(nextSeconds, true);
      setSecondaryTotalSeconds(nextTotal);
      setSecondaryLabel(label || DEFAULT_SECONDARY_LABEL);
    setSecondaryKind(kind);
    setSecondaryFlashActive(false);
    setSecondaryFlashPulse(false);
  },
  [commitSecondaryTimerState, secondaryRunning, getSecondaryRemainingSeconds, secondaryTotalSeconds]
);

const replaceSecondaryTimer = useCallback(
  (duration, label, kind = null) => {
    const normalized = normalizeSeconds(duration);
    if (!normalized) return;
    commitSecondaryTimerState(normalized, true);
    setSecondaryTotalSeconds(normalized);
    setSecondaryLabel(label || DEFAULT_SECONDARY_LABEL);
    setSecondaryKind(kind);
    setSecondaryFlashActive(false);
    setSecondaryFlashPulse(false);
  },
  [commitSecondaryTimerState]
);

  const rosterNameLookup = useMemo(() => {
    const map = new Map();
    sortedRosters.teamA.forEach((player) => {
      if (player.id) {
        map.set(player.id, player.name || "Unnamed player");
      }
    });
    sortedRosters.teamB.forEach((player) => {
      if (player.id) {
        map.set(player.id, player.name || "Unnamed player");
      }
    });
    return map;
  }, [sortedRosters]);

  const describeEvent = useCallback(
    (eventTypeId) => {
      if (!eventTypeId) return "Match event";
      const match = matchEventOptions.find((option) => option.id === eventTypeId);
      if (!match) return "Match event";
      return match.description || match.code || "Match event";
    },
    [matchEventOptions]
  );

  const appendLocalLog = useCallback(
    ({ team, timestamp, scorerId, assistId, totals, eventDescription, eventCode, optimisticId }) => {
      // Build the entry against the ref, not against the updater's `prev`. React
      // may defer or re-run an updater, so the updater is not a safe place to
      // publish state that a guard will read back in this same tick.
      const baseLogs = logsRef.current;
      const normalizedCode = eventCode || null;
      const isScoringEvent =
        normalizedCode === MATCH_LOG_EVENT_CODES.SCORE ||
        normalizedCode === MATCH_LOG_EVENT_CODES.CALAHAN;
      const nextScoreOrder = isScoringEvent
        ? baseLogs.reduce(
            (count, entry) =>
              entry.eventCode === MATCH_LOG_EVENT_CODES.SCORE ||
              entry.eventCode === MATCH_LOG_EVENT_CODES.CALAHAN
                ? count + 1
                : count,
            0,
          )
        : null;
      let abbaLine = normalizeAbbaLine(getAbbaLineCode(nextScoreOrder));
      if (isScoringEvent && isRuleB) {
        // Rule B lines are never derived: take the operator's choice for this
        // point, then clear it so the next point must be chosen afresh.
        const chosen = pendingGenderLineRef.current;
        abbaLine = chosen ? normalizeAbbaLine(`${chosen}1`) : "none";
        setPendingGenderLine(null);
      }

      const appendedEntry = {
        id: optimisticId || `${OPTIMISTIC_PREFIX}${baseLogs.length + 1}`,
        team,
        timestamp,
        scorerName:
          rosterNameLookup.get(scorerId || "") || (scorerId ? "Unknown player" : "Unassigned"),
        scorerId: scorerId || null,
        assistName:
          normalizedCode === MATCH_LOG_EVENT_CODES.CALAHAN
            ? "CALLAHAN!!"
            : rosterNameLookup.get(assistId || "") || (assistId ? "Unknown player" : null),
        assistId: assistId || null,
        totalA: totals.a,
        totalB: totals.b,
        eventDescription,
        eventCode: normalizedCode,
        scoreOrderIndex: nextScoreOrder,
        abbaLine,
        isOptimistic: Boolean(optimisticId),
        optimisticId: optimisticId || null,
      };

      setLogsAndRef([...baseLogs, appendedEntry]);
      return { scoreOrderIndex: nextScoreOrder, abbaLine, optimisticId: optimisticId || null };
    },
    [rosterNameLookup, getAbbaLineCode, normalizeAbbaLine, setLogsAndRef, isRuleB, setPendingGenderLine]
  );

  const logSimpleEvent = useCallback(
    async (eventCode, { teamKey = null, timestamp: providedTimestamp = null, optimisticId: providedOptimisticId = null } = {}) => {
      if (!consoleReady || !activeMatch?.id) return;
      // Claim the in-flight marker synchronously, before the first await. Callers guard
      // on `hasLoggedOrPendingMatchEvent`, which reads React state that cannot update
      // until this function yields — so claiming it after `resolveEventTypeIdLocal`
      // leaves a window where a second caller passes the same guard and double-logs.
      const isHalftimeEnd = eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END;
      if (isHalftimeEnd) {
        if (halftimeEndInFlightRef.current.has(activeMatch.id)) return;
        // A break that is already closed in the log must not be closed again.
        // The in-flight marker above only covers the window before the write
        // reaches `logs`; once it lands, the marker is released and this is what
        // stops a second close. Callers cannot do this check themselves — they
        // read a `logs` that the write they just made has not reached yet.
        if (
          !getLastUnmatchedEventStart(
            logsRef.current,
            MATCH_LOG_EVENT_CODES.HALFTIME_START,
            MATCH_LOG_EVENT_CODES.HALFTIME_END,
          )
        ) {
          return;
        }
        halftimeEndInFlightRef.current.add(activeMatch.id);
      }
      const isStoppageCode =
        eventCode === MATCH_LOG_EVENT_CODES.STOPPAGE_START ||
        eventCode === MATCH_LOG_EVENT_CODES.STOPPAGE_END;
      if (isStoppageCode) {
        stoppageLogInFlightRef.current += 1;
      }
      try {
        const eventTypeId = await resolveEventTypeIdLocal(eventCode);
        if (!eventTypeId) {
          if (isHalftimeEnd) {
            halftimeEndInFlightRef.current.delete(activeMatch.id);
          }
          setConsoleError(
            `Missing \`${eventCode}\` event type in match_events. Please add it in Supabase before logging.`
          );
          return;
        }
        const timestamp = providedTimestamp || new Date().toISOString();
        const optimisticId = providedOptimisticId || createMatchLogOptimisticId();
        const appended = appendLocalLog({
          team: teamKey,
          timestamp,
          scorerId: null,
          assistId: null,
          totals: currentMatchScoreRef.current || score,
          eventDescription: describeEvent(eventTypeId),
          eventCode,
          optimisticId,
        });
        const entry = {
          matchId: activeMatch.id,
          eventTypeId,
          eventCode,
          teamId: teamKey === "A" ? teamAId : teamKey === "B" ? teamBId : null,
          createdAt: timestamp,
          abbaLine: appended.scoreOrderIndex !== null ? appended.abbaLine : null,
          optimisticId,
        };
        recordPendingEntry(entry);
      } catch (err) {
        // Drop the in-flight marker on failure, otherwise it masks halftime_end for
        // the rest of the session and the event can never be re-logged.
        if (eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END && activeMatch?.id) {
          halftimeEndInFlightRef.current.delete(activeMatch.id);
        }
        setConsoleError(
          describeError(err, { action: `Record ${String(eventCode).replace(/_/g, " ")}` })
        );
      } finally {
        if (isStoppageCode) {
          stoppageLogInFlightRef.current -= 1;
        }
      }
    },
    [
      consoleReady,
      activeMatch?.id,
      resolveEventTypeIdLocal,
      teamAId,
      teamBId,
      recordPendingEntry,
      appendLocalLog,
      describeEvent,
      score,
    ]
  );

  // Backstop for any `setLogs` that does not publish the ref itself. Runs after
  // render, so it cannot help a guard in the same tick — writers whose result a
  // guard reads back immediately use `setLogsAndRef` instead.
  useEffect(() => {
    logsRef.current = logs;
  }, [logs]);

  // Once a halftime_end is durably represented (in the log or the offline queue) the
  // transient in-flight marker is redundant; clearing it keeps the guard from going
  // stale and permanently suppressing a legitimate re-log.
  useEffect(() => {
    const targetMatchId = activeMatch?.id;
    if (!targetMatchId || !halftimeEndInFlightRef.current.has(targetMatchId)) return;
    const settled =
      logs.some((entry) => entry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END) ||
      pendingEntries.some(
        (item) =>
          item?.kind === "match_log" &&
          item?.payload?.matchId === targetMatchId &&
          item?.payload?.eventTypeCode === MATCH_LOG_EVENT_CODES.HALFTIME_END
      );
    if (settled) {
      halftimeEndInFlightRef.current.delete(targetMatchId);
    }
  }, [activeMatch?.id, logs, pendingEntries]);

  const clearSecondaryTimerEvent = useCallback(() => {
    setTrackedSecondaryEvent(null);
    secondaryTimerCompletedRef.current = false;
    setHalftimeBreakActive(false);
  }, [setTrackedSecondaryEvent]);

  // Score totals are derived by counting score rows returned by the server. Points that
  // are still sitting in the offline queue have no server row yet, so without this they
  // would drop out of the score on the next refresh even though the operator can still
  // see them in the log. Count them here, skipping any the server has already echoed
  // back (matched on optimistic_id) so a point is never counted twice.
  const countQueuedScores = useCallback(
    (targetMatchId, serverOptimisticIds) => {
      const queued = { a: 0, b: 0 };
      if (!targetMatchId) return queued;
      pendingEntriesRef.current.forEach((item) => {
        if (item?.kind !== "match_log") return;
        const payload = item.payload;
        if (!payload || payload.matchId !== targetMatchId) return;
        if (payload.optimisticId && serverOptimisticIds.has(payload.optimisticId)) return;

        const code =
          payload.eventTypeCode ||
          matchEventOptions.find((option) => option.id === payload.eventTypeId)?.code ||
          null;
        const isScoreEvent =
          code === MATCH_LOG_EVENT_CODES.SCORE || code === MATCH_LOG_EVENT_CODES.CALAHAN;
        if (!isScoreEvent) return;

        if (payload.teamId === teamAId) {
          queued.a += 1;
        } else if (payload.teamId === teamBId) {
          queued.b += 1;
        }
      });
      return queued;
    },
    [matchEventOptions, teamAId, teamBId]
  );

  const hasLoggedOrPendingMatchEvent = useCallback(
    (targetMatchId, eventCode) => {
      if (!eventCode) return false;
      if (
        eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END &&
        targetMatchId &&
        halftimeEndInFlightRef.current.has(targetMatchId)
      ) {
        return true;
      }
      const alreadyLogged = logs.some((entry) => entry.eventCode === eventCode);
      if (alreadyLogged) return true;
      if (!targetMatchId) return false;
      return pendingEntries.some((item) => {
        if (item?.kind !== "match_log") return false;
        if (item?.payload?.matchId !== targetMatchId) return false;
        if (item.payload?.eventTypeCode === eventCode) return true;
        if (!Number.isFinite(item.payload?.eventTypeId)) return false;
        return matchEventOptions.some(
          (option) => option.id === item.payload.eventTypeId && option.code === eventCode
        );
      });
    },
    [logs, matchEventOptions, pendingEntries]
  );

  // `hasLoggedOrPendingMatchEvent` asks "has this code EVER been logged in this match",
  // which is the right question for `halftime_end` but wrong for codes that legitimately
  // repeat. A match has many timeouts, so a match-wide check let the first `timeout_end`
  // suppress the end of every later timeout. Here we only look at whether the CURRENT
  // start has been closed: find the last start row, and report whether an end follows it.
  // Logs are appended chronologically, so index order is the timeline order.
  const hasClosedLatestPairedEvent = useCallback(
    (targetMatchId, startCode, endCode) => {
      if (!startCode || !endCode) return false;
      let lastStartIndex = -1;
      for (let index = logs.length - 1; index >= 0; index -= 1) {
        if (logs[index]?.eventCode === startCode) {
          lastStartIndex = index;
          break;
        }
      }
      // No start on record means nothing to pair with; let the write through so the end
      // is not silently dropped.
      if (lastStartIndex === -1) return false;
      for (let index = lastStartIndex + 1; index < logs.length; index += 1) {
        if (logs[index]?.eventCode === endCode) return true;
      }
      // A queued end has no row in `logs` yet, so check the offline queue too. Pending
      // entries only exist for writes made this session, all of which are newer than any
      // start already sitting in `logs`.
      if (!targetMatchId) return false;
      return pendingEntries.some((item) => {
        if (item?.kind !== "match_log") return false;
        if (item?.payload?.matchId !== targetMatchId) return false;
        if (item.payload?.eventTypeCode === endCode) return true;
        if (!Number.isFinite(item.payload?.eventTypeId)) return false;
        return matchEventOptions.some(
          (option) => option.id === item.payload.eventTypeId && option.code === endCode
        );
      });
    },
    [logs, matchEventOptions, pendingEntries]
  );

  const finalizeSecondaryTimerEvent = useCallback(async () => {
    const meta = activeSecondaryEventRef.current;
    secondaryTimerCompletedRef.current = false;
    if (!meta) {
      return null;
    }
    setTrackedSecondaryEvent(null);
    setHalftimeBreakActive(false);
    const targetMatchId = activeMatch?.id || selectedMatch?.id || null;
    if (meta.endCode) {
      const pairedStartCode = REPEATABLE_SECONDARY_EVENT_STARTS[meta.endCode];
      const alreadyClosed = pairedStartCode
        ? hasClosedLatestPairedEvent(targetMatchId, pairedStartCode, meta.endCode)
        : hasLoggedOrPendingMatchEvent(targetMatchId, meta.endCode);
      if (!alreadyClosed) {
        await logSimpleEvent(meta.endCode, { teamKey: meta.teamKey ?? null });
      }
    }
    return meta;
  }, [
    activeMatch?.id,
    selectedMatch?.id,
    hasClosedLatestPairedEvent,
    hasLoggedOrPendingMatchEvent,
    logSimpleEvent,
    setTrackedSecondaryEvent,
  ]);

  const halftimeTriggerLockRef = useRef(false);

  const startTrackedSecondaryTimer = useCallback(
    async (duration, label, meta = null) => {
      clearSecondaryTimerEvent();
      if (meta?.eventStartCode) {
        await logSimpleEvent(meta.eventStartCode, { teamKey: meta.teamKey ?? null });
      }
      if (meta?.eventEndCode) {
        setTrackedSecondaryEvent({
          endCode: meta.eventEndCode,
          teamKey: meta.teamKey ?? null,
          followUp: meta.followUp || null,
        });
        setHalftimeBreakActive(meta.eventEndCode === MATCH_LOG_EVENT_CODES.HALFTIME_END);
      } else {
        setTrackedSecondaryEvent(null);
        setHalftimeBreakActive(false);
      }
      if (meta?.replace) {
        replaceSecondaryTimer(duration, label, meta?.kind ?? null);
      } else {
        startSecondaryTimer(duration, label, meta?.kind ?? null);
      }
    },
    [clearSecondaryTimerEvent, logSimpleEvent, startSecondaryTimer, replaceSecondaryTimer, setTrackedSecondaryEvent]
  );

  const updatePossession = useCallback(
    async (
      teamKey,
      { logTurnover = true, actorId = null, eventCodeOverride = null, eventTeamKey = null } = {}
    ) => {
      const previousTeam = possessionTeam;
      if (!teamKey || teamKey === previousTeam) return;
      if (logTurnover && !matchStarted) return;
      setPossessionTeam(teamKey);

      if (!logTurnover || !consoleReady || !activeMatch?.id) return;
      // Formats that do not track turnovers still flip possession internally
      // (a score and halftime both change who has the disc); they simply never
      // write a possession-change row for it.
      if (!capabilities.turnover && !eventCodeOverride) return;
      if (eventCodeOverride === MATCH_LOG_EVENT_CODES.BLOCK && !capabilities.block) return;

      try {
        const eventCode = eventCodeOverride || MATCH_LOG_EVENT_CODES.TURNOVER;
        const resolvedEventTypeId = await resolveEventTypeIdLocal(eventCode);
        if (!resolvedEventTypeId) {
          setConsoleError(
            `Missing \`${eventCode}\` event type in match_events. Please add it in Supabase before logging.`
          );
          return;
        }

        const derivedEventTeamKey = eventTeamKey || teamKey || previousTeam || null;

        const targetTeamId =
          derivedEventTeamKey === "A" ? teamAId : derivedEventTeamKey === "B" ? teamBId : null;

        if (!targetTeamId) {
          setConsoleError("Missing team mapping for turnover entry.");
          return;
        }

        const timestamp = new Date().toISOString();
        const optimisticId = createMatchLogOptimisticId();
        const totalsSnapshot = score;
        const appended = appendLocalLog({
          team: derivedEventTeamKey,
          timestamp,
          scorerId: actorId || null,
          assistId: null,
          totals: totalsSnapshot,
          eventDescription: describeEvent(resolvedEventTypeId),
          eventCode,
          optimisticId,
        });
        const entry = {
          matchId: activeMatch.id,
          eventTypeId: resolvedEventTypeId,
          eventCode,
          teamId: targetTeamId,
          scorerId: actorId || null,
          createdAt: timestamp,
          abbaLine: appended.scoreOrderIndex !== null ? appended.abbaLine : null,
          optimisticId,
        };
        recordPendingEntry(entry);
      } catch (err) {
        setConsoleError(describeError(err, { action: "Log turnover" }));
      }
    },
    [
      possessionTeam,
      matchStarted,
      consoleReady,
      activeMatch?.id,
      teamAId,
      teamBId,
      recordPendingEntry,
      appendLocalLog,
      describeEvent,
      resolveEventTypeIdLocal,
      setConsoleError,
      score,
      capabilities.turnover,
      capabilities.block,
    ]
  );

  useEffect(() => {
    if (previousSecondaryRunningRef.current && !secondaryRunning) {
      void (async () => {
        const completedNaturally = secondaryTimerCompletedRef.current;
        const meta = completedNaturally ? await finalizeSecondaryTimerEvent() : null;
        if (meta?.endCode === MATCH_LOG_EVENT_CODES.HALFTIME_END) {
          setHalftimeBreakActive(false);
          const nextTeam = secondHalfReceivingTeamKey;
          if (nextTeam) {
            void updatePossession(nextTeam, { logTurnover: false });
          }
        }
        const followUp = meta?.followUp;
        if (followUp && followUp.seconds > 0) {
          startSecondaryTimer(followUp.seconds, followUp.label, followUp.kind ?? null);
        }
      })();
    }
    previousSecondaryRunningRef.current = secondaryRunning;
  }, [
    secondaryRunning,
    finalizeSecondaryTimerEvent,
    startSecondaryTimer,
    secondHalfReceivingTeamKey,
    updatePossession,
  ]);

  useEffect(() => {
    if (!restoreTrackedSecondaryCompletionRef.current || !consoleReady) return;
    restoreTrackedSecondaryCompletionRef.current = false;
    void (async () => {
      const meta = await finalizeSecondaryTimerEvent();
      if (meta?.endCode === MATCH_LOG_EVENT_CODES.HALFTIME_END) {
        const nextTeam = secondHalfReceivingTeamKey;
        if (nextTeam) {
          void updatePossession(nextTeam, { logTurnover: false });
        }
      }
      const followUp = meta?.followUp;
      if (followUp && followUp.seconds > 0) {
        startSecondaryTimer(followUp.seconds, followUp.label, followUp.kind ?? null);
      }
    })();
  }, [
    consoleReady,
    finalizeSecondaryTimerEvent,
    secondHalfReceivingTeamKey,
    startSecondaryTimer,
    updatePossession,
  ]);

  const forceEndHalftime = useCallback(async () => {
    if (!halftimeBreakActive) return false;
    // `finalizeSecondaryTimerEvent` writes the halftime_end itself whenever it is
    // tracking one. Only write here when it was not — and then let `logSimpleEvent`
    // be the sole arbiter of whether a write is allowed. Re-checking
    // `hasLoggedOrPendingMatchEvent` here cannot work: it reads `logs`, which the
    // write that just happened has not been flushed into yet, so the stale read
    // waved a duplicate through. `logSimpleEvent` holds a synchronous in-flight
    // marker for exactly this reason.
    const meta = await finalizeSecondaryTimerEvent();
    if (meta?.endCode !== MATCH_LOG_EVENT_CODES.HALFTIME_END) {
      await logSimpleEvent(MATCH_LOG_EVENT_CODES.HALFTIME_END);
    }
    setHalftimeBreakActive(false);
    setHalftimeTimeCapArmed(false);
    commitSecondaryTimerState(0, false);
    setSecondaryTotalSeconds(0);
    setSecondaryLabel(DEFAULT_SECONDARY_LABEL);
    setSecondaryKind(null);
    const nextTeam = secondHalfReceivingTeamKey;
    if (nextTeam) {
      void updatePossession(nextTeam, { logTurnover: false });
    }
    return true;
  }, [
    halftimeBreakActive,
    finalizeSecondaryTimerEvent,
    logSimpleEvent,
    commitSecondaryTimerState,
    secondHalfReceivingTeamKey,
    updatePossession,
  ]);

  // Possession is a pure function of the log (`derivePossession`), so it is
  // replayed on every log change rather than patched when something is added.
  // That is what makes a delete or an edit put the pad back where it was before
  // the mistake, and what keeps it right after a refresh from another device, a
  // TD correction or the offline queue flushing. `logs` is the merged log
  // (server rows plus entries still queued), so an offline delete replays the
  // queued turnovers and scores too. Every possession change the console makes
  // is logged (a score, turnover, block, match start or halftime), so the
  // replay always agrees with what the operator just did.
  useEffect(() => {
    const holder = matchStarted
      ? derivePossession(logs, { pullingTeamKey: matchStartingTeamKey }) ?? assumedPossessionTeam
      : null;
    setPossessionTeam((prev) => (prev === holder ? prev : holder));
  }, [logs, matchStarted, matchStartingTeamKey, assumedPossessionTeam]);

  // Same for timeouts: the count is the log's `timeout_start` rows, so deleting
  // a timeout refunds it and a timeout logged on another device is counted. The
  // trigger still bumps the count straight away, so a double tap cannot slip a
  // second timeout in before the first row lands; the next log change confirms it.
  useEffect(() => {
    const { used } = countTimeouts(logs);
    setTimeoutUsage((prev) => (prev.A === used.A && prev.B === used.B ? prev : used));
  }, [logs]);

  // Undo halftime as if it had never fired, for when the score that set it off
  // is deleted while the break is still running. Unlike deleting a halftime
  // directly (which revives the manual trigger only), this re-arms the
  // automatic triggers: the halftime was a consequence of the wrong point, so
  // the correct point must be able to set it off again normally.
  // Call after the halftime row is out of the log.
  const rearmAutomaticHalftime = useCallback(() => {
    halftimeTriggeredThisMatchRef.current = false;
    setHalftimeTriggerSpent(false);
    halftimeTimeCapSuppressedRef.current = false;
    halftimeTriggerLockRef.current = false;
    halftimeReconciliationKeyRef.current = null;
    setHalftimeTriggered(false);
    setHalftimeTriggerType("unknown");
    // End the break countdown without logging a halftime_end: there is no break.
    if (activeSecondaryEventRef.current?.endCode === MATCH_LOG_EVENT_CODES.HALFTIME_END) {
      clearSecondaryTimerEvent();
    }
    setHalftimeBreakActive(false);
    if (secondaryKind === SECONDARY_TIMER_KINDS.HALFTIME) {
      commitSecondaryTimerState(0, false);
      setSecondaryTotalSeconds(0);
      setSecondaryLabel(DEFAULT_SECONDARY_LABEL);
      setSecondaryKind(null);
    }
  }, [clearSecondaryTimerEvent, commitSecondaryTimerState, secondaryKind]);

  const hasPendingMatchLogEventCode = useCallback(
    (targetMatchId, eventCode) => {
      if (!targetMatchId || !eventCode) return false;
      if (
        eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END &&
        halftimeEndInFlightRef.current.has(targetMatchId)
      ) {
        return true;
      }
      return pendingEntries.some((item) => {
        if (item?.kind !== "match_log") return false;
        if (item?.payload?.matchId !== targetMatchId) return false;
        if (item.payload?.eventTypeCode === eventCode) return true;
        if (!Number.isFinite(item.payload?.eventTypeId)) return false;
        return matchEventOptions.some(
          (option) => option.id === item.payload.eventTypeId && option.code === eventCode
        );
      });
    },
    [matchEventOptions, pendingEntries]
  );

  const matchLogMatchId = activeMatch?.id || selectedMatch?.id || null;

  useEffect(() => {
    if (!consoleReady || !matchLogMatchId) return;

    const breakSeconds = Math.max(1, (rules.halftimeBreakMinutes || 0) * 60);
    const halftimeLabelActive = secondaryKind === SECONDARY_TIMER_KINDS.HALFTIME;
    const trackedEvent = activeSecondaryEventRef.current;
    const trackedHalftimeActive =
      trackedEvent?.endCode === MATCH_LOG_EVENT_CODES.HALFTIME_END;
    const openHalftimeStart = getLastUnmatchedEventStart(
      logs,
      MATCH_LOG_EVENT_CODES.HALFTIME_START,
      MATCH_LOG_EVENT_CODES.HALFTIME_END
    );

    if (!openHalftimeStart) {
      // The key is deliberately kept: it names one halftime (match + start
      // time), and once that break has been closed this session it must never
      // be closed again here. Clearing it let any moment where the
      // halftime_end was briefly missing from the log (an optimistic entry
      // swapped out before its server row arrived) write a second one. A new
      // halftime has a new start time, so a new key.
      if (matchLogMatchId) {
        halftimeEndInFlightRef.current.delete(matchLogMatchId);
      }
      if (trackedHalftimeActive) {
        setTrackedSecondaryEvent(null);
      }
      if (halftimeBreakActive) {
        setHalftimeBreakActive(false);
      }
      if (trackedHalftimeActive && halftimeLabelActive) {
        commitSecondaryTimerState(0, false);
        setSecondaryTotalSeconds(breakSeconds);
      }
      return;
    }

    setHalftimeTriggered(true);

    const halftimeStartTimestamp =
      openHalftimeStart.timestamp || openHalftimeStart.createdAt || openHalftimeStart.created_at || null;
    const halftimeStartMs = halftimeStartTimestamp
      ? new Date(halftimeStartTimestamp).getTime()
      : Number.NaN;
    if (!Number.isFinite(halftimeStartMs)) return;

    // Keyed on the instant, not the timestamp text: the local entry reads
    // `…T19:32:19.457Z` and the server row for the same start reads
    // `…T19:32:19.457+00:00`, so a text key changed when the server row
    // replaced the local one, and this effect forgot it had already handled
    // the break. That is how every double halftime_end in the live data was
    // written (a reconcile row stamped at the scheduled end, beside the real one).
    const reconciliationKey = `${matchLogMatchId}:${halftimeStartMs}`;
    const pendingHalftimeEnd = hasPendingMatchLogEventCode(
      matchLogMatchId,
      MATCH_LOG_EVENT_CODES.HALFTIME_END
    );

    if (pendingHalftimeEnd) {
      halftimeReconciliationKeyRef.current = reconciliationKey;
      if (trackedHalftimeActive) {
        setTrackedSecondaryEvent(null);
      }
      if (halftimeBreakActive) {
        setHalftimeBreakActive(false);
      }
      if (halftimeLabelActive) {
        commitSecondaryTimerState(0, false);
        setSecondaryTotalSeconds(breakSeconds);
      }
      return;
    }

    if (trackedHalftimeActive) {
      halftimeReconciliationKeyRef.current = reconciliationKey;
      return;
    }

    const expectedEndMs = halftimeStartMs + breakSeconds * 1000;
    if (Date.now() >= expectedEndMs) {
      if (halftimeReconciliationKeyRef.current === reconciliationKey) {
        return;
      }
      // A halftime_end the operator deleted must not be written straight back:
      // deleting it deliberately re-opens the break so it can be closed by hand.
      // The same flag that stops the time cap re-firing covers this.
      if (halftimeTimeCapSuppressedRef.current) {
        halftimeReconciliationKeyRef.current = reconciliationKey;
        setHalftimeBreakActive(true);
        return;
      }
      halftimeReconciliationKeyRef.current = reconciliationKey;
      const optimisticId =
        `${OPTIMISTIC_PREFIX}reconcile-halftime-end-${matchLogMatchId}-${halftimeStartMs}`;
      void logSimpleEvent(MATCH_LOG_EVENT_CODES.HALFTIME_END, {
        timestamp: new Date(expectedEndMs).toISOString(),
        optimisticId,
      });
      return;
    }

    halftimeReconciliationKeyRef.current = reconciliationKey;
    setTrackedSecondaryEvent({
      endCode: MATCH_LOG_EVENT_CODES.HALFTIME_END,
      teamKey: null,
      followUp: null,
    });
    setHalftimeBreakActive(true);
    setSecondaryTotalSeconds(breakSeconds);
    setSecondaryLabel("Half time");
    setSecondaryKind(SECONDARY_TIMER_KINDS.HALFTIME);
    commitSecondaryTimerState(
      Math.max(1, Math.ceil((expectedEndMs - Date.now()) / 1000)),
      true
    );
  }, [
    consoleReady,
    matchLogMatchId,
    rules.halftimeBreakMinutes,
    secondaryKind,
    logs,
    halftimeBreakActive,
    hasPendingMatchLogEventCode,
    logSimpleEvent,
    setTrackedSecondaryEvent,
    commitSecondaryTimerState,
  ]);

  useEffect(() => {
    if (!previousPrimaryRunningRef.current && timerRunning && stoppageActiveRef.current) {
      stoppageActiveRef.current = false;
      setStoppageActive(false);
      void logSimpleEvent(MATCH_LOG_EVENT_CODES.STOPPAGE_END);
    }
    previousPrimaryRunningRef.current = timerRunning;
  }, [timerRunning, logSimpleEvent]);

  const halftimeLogged = logs.some(
    (entry) =>
      entry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_START ||
      entry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END
  );

  // A per-half timeout allowance replenishes once the break is over. Keyed off the
  // logged halftime_end rather than any one of the three end paths, so every route
  // into the second half (timer expiry, force-end, reconciliation on reload) lands
  // on the same baseline — and deleting the halftime_end puts it back. The
  // baseline is the number of timeouts logged before the halftime_end
  // (`countTimeouts`), so deleting a first-half timeout moves it too.
  useEffect(() => {
    if (!usesPerHalfTimeouts || resumeHydrationRef.current) return;
    const { beforeSecondHalf } = countTimeouts(logs);
    setHalftimeTimeoutBaseline((prev) =>
      prev.A === beforeSecondHalf.A && prev.B === beforeSecondHalf.B ? prev : beforeSecondHalf,
    );
  }, [logs, usesPerHalfTimeouts]);

  // Halftime happens once. It has three ways in — point cap, time cap, manual —
  // and whichever fires first makes the other two dormant for the rest of the
  // match. Once a halftime has ever been logged the automatic triggers stay
  // spent even if the operator deletes it: a deleted break is re-opened by hand,
  // never re-fired by a checker that would just re-add what was removed.
  //
  // Mirrored into state as well as the ref: the ref is what `triggerHalftime`
  // reads synchronously (two triggers can race inside one tick), while the state
  // is what the time-cap effect below depends on, since a ref mutation would not
  // re-run it.
  const automaticHalftimeSpent = halftimeTriggerSpent || halftimeLogged;

  const triggerHalftime = useCallback(async (triggerType = "unknown") => {
    const normalizedTriggerType = normalizeHalftimeTriggerType(triggerType);
    if (halftimeTriggerLockRef.current || halftimeTriggered || !matchStarted || halftimeLogged) {
      setHalftimeTimeCapArmed(false);
      return false;
    }
    // An automatic trigger gets one chance per match; manual is always available
    // so the operator can re-open a break they deleted.
    if (normalizedTriggerType !== "manual" && halftimeTriggeredThisMatchRef.current) {
      setHalftimeTimeCapArmed(false);
      return false;
    }
    halftimeTriggeredThisMatchRef.current = true;
    setHalftimeTriggerSpent(true);
    halftimeTriggerLockRef.current = true;
    setHalftimeTriggered(true);
    setHalftimeBreakActive(true);
    setHalftimeTriggerType(normalizedTriggerType);
    setHalftimeTimeCapArmed(false);
    const breakSeconds = Math.max(1, (rules.halftimeBreakMinutes || 0) * 60);
    try {
      await startTrackedSecondaryTimer(breakSeconds || 60, "Half time", {
        kind: SECONDARY_TIMER_KINDS.HALFTIME,
        eventStartCode: MATCH_LOG_EVENT_CODES.HALFTIME_START,
        eventEndCode: MATCH_LOG_EVENT_CODES.HALFTIME_END,
      });
      return true;
    } finally {
      halftimeTriggerLockRef.current = false;
    }
  }, [
    halftimeTriggered,
    halftimeLogged,
    matchStarted,
    rules.halftimeBreakMinutes,
    startTrackedSecondaryTimer,
  ]);

  useEffect(() => {
    if (!halftimeTriggered) {
      halftimeTriggerLockRef.current = false;
    }
  }, [halftimeTriggered]);

  // Called after a halftime log is deleted. Deleting the break revives only the
  // *manual* trigger (see `automaticHalftimeSpent`), never the automatic ones —
  // this flag is what keeps the elapsed-time cap from instantly re-adding the
  // halftime the operator just removed.
  const suppressHalftimeTimeCap = useCallback(() => {
    halftimeTimeCapSuppressedRef.current = true;
  }, []);

  useEffect(() => {
    // Armed is a pure function of game time and whether halftime has happened,
    // re-worked out on every tick, so a deleted score or a reload cannot leave it
    // stale. There is no halftime cap *target*: a cap acts at the next score
    // whatever that score is (a point runs from one score to the next), so the
    // armed trigger fires on it and no target is needed.
    const shouldArm = (() => {
      if (!matchStarted || halftimeTriggered || halftimeLogged || automaticHalftimeSpent) {
        return false;
      }
      const halftimeMinutes = rules.halftimeMinutes || 0;
      if (halftimeMinutes <= 0) return false;
      if (halftimeTimeCapSuppressedRef.current) return false;
      const elapsedSeconds = matchDuration * 60 - timerSeconds;
      return elapsedSeconds >= halftimeMinutes * 60;
    })();
    if (shouldArm !== halftimeTimeCapArmed) {
      setHalftimeTimeCapArmed(shouldArm);
    }
  }, [
    matchStarted,
    halftimeTriggered,
    halftimeLogged,
    automaticHalftimeSpent,
    rules.halftimeMinutes,
    matchDuration,
    timerSeconds,
    halftimeTimeCapArmed,
  ]);

  const currentMatchScore = useMemo(
    () => ({
      a: activeMatch?.score_a ?? selectedMatch?.score_a ?? 0,
      b: activeMatch?.score_b ?? selectedMatch?.score_b ?? 0,
    }),
    [activeMatch?.score_a, activeMatch?.score_b, selectedMatch?.score_a, selectedMatch?.score_b]
  );

  useEffect(() => {
    currentMatchScoreRef.current = currentMatchScore;
  }, [currentMatchScore]);

  const processQueueAndRefresh = useCallback(async () => {
    let shouldRefreshLogs = false;
    const refused = { not_primary: 0, match_closed: 0 };
    const result = await backendRef.current.processOfflineQueue({
      onItemSuccess: (item) => {
        if (item.kind === "match_log" && item.payload.matchId === matchLogMatchId) {
          shouldRefreshLogs = true;
        }
      },
      // Queued entries the database refused for good (made after someone took
      // over, or arriving after the match was closed out): the queue drops
      // them, so take them out of the log too. Entries made before a takeover
      // are accepted and arrive like any other.
      onItemError: (item, error) => {
        const reason = scoringRefusalReason(error);
        if (item.kind !== "match_log" || !reason) return;
        refused[reason] += 1;
        cleanupOptimisticLog(item.payload?.optimisticId);
        if (item.payload?.matchId === matchLogMatchId) {
          shouldRefreshLogs = true;
        }
      },
    });
    const refusedMessages = [];
    const entries = (count) => `${count} ${count === 1 ? "entry was" : "entries were"} not saved`;
    if (refused.match_closed > 0) {
      refusedMessages.push(`${entries(refused.match_closed)}: the match had already been closed out.`);
    }
    if (refused.not_primary > 0) {
      refusedMessages.push(
        `${entries(refused.not_primary)}: they were made after another scorekeeper took over. Check the log with them.`
      );
    }
    if (refusedMessages.length > 0) {
      setConsoleError(refusedMessages.join(" "));
    }
    if (shouldRefreshLogs && refreshMatchLogsRef.current) {
      void refreshMatchLogsRef.current(matchLogMatchId);
    }
    await refreshPendingEntries();
    return result;
  }, [matchLogMatchId, refreshPendingEntries, cleanupOptimisticLog]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    void processQueueAndRefresh();
    const handleOnline = () => {
      void processQueueAndRefresh();
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [processQueueAndRefresh]);

  const deriveLogsFromRows = useCallback(
    (rows) => {
      // The log is the score. Totals are a straight count of scoring rows with no
      // baseline and no reference to matches.score_a/score_b, so there is nothing to
      // infer and nothing that can compound. Reading the published columns back in
      // here is what previously let a re-derive fold the existing total into a new
      // baseline and double the score on every console remount.
      let runningA = 0;
      let runningB = 0;
      let scoreOrderIndexCounter = 0;

      const mappedLogs = rows.map((row) => {
        const teamKey =
          row.team_id && row.team_id === teamBId
            ? "B"
            : row.team_id && row.team_id === teamAId
              ? "A"
              : null;
        const isScoreEvent =
          row.event?.code === MATCH_LOG_EVENT_CODES.SCORE ||
          row.event?.code === MATCH_LOG_EVENT_CODES.CALAHAN;
        let scoreOrderIndex = null;
        if (isScoreEvent) {
          scoreOrderIndex = scoreOrderIndexCounter;
          scoreOrderIndexCounter += 1;
          if (teamKey === "A") {
            runningA += 1;
          } else if (teamKey === "B") {
            runningB += 1;
          }
        }

        const scorerName =
          row.actor?.name ||
          (row.actor_id ? rosterNameLookup.get(row.actor_id) : null) ||
          "Unassigned";
        const assistName =
          row.secondary_actor?.name ||
          (row.secondary_actor_id ? rosterNameLookup.get(row.secondary_actor_id) : null) ||
          null;

        return {
          id: row.id,
          team: teamKey,
          timestamp: row.created_at,
          scorerName,
          scorerId: row.actor_id ?? null,
          assistName,
          assistId: row.secondary_actor_id ?? null,
          eventTypeId: row.event_type_id ?? null,
          totalA: runningA,
          totalB: runningB,
          eventCode: row.event?.code || null,
          eventDescription: row.event?.description || row.event?.code || "Event",
          eventCategory: null,
          scoreOrderIndex,
          abbaLine: normalizeAbbaLine(row.abba_line || getAbbaLineCode(scoreOrderIndex)),
          isOptimistic: false,
          optimisticId: row.optimistic_id ?? null,
        };
      });

      return {
        totals: { a: runningA, b: runningB },
        logs: mappedLogs,
      };
    },
    [rosterNameLookup, teamAId, teamBId, getAbbaLineCode]
  );

  // Builds the log, score and clock from the match's log rows. Used by a full
  // read (refreshMatchLogs) and by a change another device made arriving live
  // (applyLiveLogChange), so both put the console in exactly the same state.
  const applyLogRows = useCallback(
    (targetMatchId, rows) => {
      const derived = deriveLogsFromRows(rows);
      const serverOptimisticIds = new Set(
        derived.logs
          .map((log) => log.optimisticId)
          .filter((id) => typeof id === "string" && id.length > 0)
      );
      // Merged against the ref rather than the updater's `prev`, and published
      // to the ref before setLogs, so a guard running immediately after this
      // refresh (the delete path does exactly that) sees the merged result.
      const optimistic = logsRef.current.filter(
        (entry) =>
          entry.isOptimistic &&
          (!entry.optimisticId || !serverOptimisticIds.has(entry.optimisticId))
      );
      const merged = [...derived.logs];
      optimistic.forEach((entry) => {
        const exists = merged.some(
          (log) =>
            (entry.optimisticId &&
              log.optimisticId &&
              log.optimisticId === entry.optimisticId) ||
            log.id === entry.id ||
            (log.eventCode === entry.eventCode &&
              log.team === entry.team &&
              log.timestamp === entry.timestamp)
        );
        if (!exists) {
          merged.push(entry);
        }
      });
      // A halftime_end this device logged that the database turned down (the
      // break was already closed there) is never echoed back, so it would sit
      // in the log as a second end forever. Drop any local end that closes no
      // open halftime. Server rows are never dropped.
      const redundantEnds = findRedundantLocalHalftimeEnds(merged);
      setLogsAndRef(
        redundantEnds.size ? merged.filter((entry) => !redundantEnds.has(entry)) : merged,
      );

      const queuedScores = countQueuedScores(targetMatchId, serverOptimisticIds);
      // An empty log means 0-0, including after the last point is deleted. Untracked
      // matches that hold a real score in the columns are not reachable here: the
      // match picker requests includeFinished: false and keeps only
      // SETUP_MATCH_STATUSES, so finished/completed matches never load into the
      // console and there is nothing to preserve a published score for.
      const totals = {
        a: derived.totals.a + queuedScores.a,
        b: derived.totals.b + queuedScores.b,
      };
      setScore(totals);

      // The log is the whole record of the game clock (there is no pause button:
      // it only stops for logged stoppages), so re-derive it on every refresh.
      // `merged` rather than `derived.logs`, so a stoppage still in the offline
      // queue counts. Skipped while a stoppage write has not reached the log yet,
      // when the local clock is the more recent truth.
      if (!resumeHydrationRef.current && stoppageLogInFlightRef.current === 0) {
        const clock = deriveGameClockFromLogs(
          merged,
          (rules.matchDuration || DEFAULT_DURATION) * 60
        );
        if (clock.started) {
          const matchStatus = String(
            (activeMatch?.status || selectedMatch?.status || "").toLowerCase()
          );
          const isFinished = matchStatus === "finished" || matchStatus === "completed";
          // Respect the overtime ceiling the tick enforces, or every refresh
          // would restart a clock the tick has just stopped there.
          const overtimeMax = format.flags.overtime?.maxSeconds;
          const floorSeconds = Number.isFinite(overtimeMax) ? -Math.abs(overtimeMax) : null;
          const atFloor = floorSeconds !== null && clock.remainingSeconds <= floorSeconds;
          commitPrimaryTimerState(
            atFloor ? floorSeconds : clock.remainingSeconds,
            clock.running && !isFinished && !atFloor
          );
          stoppageActiveRef.current = clock.stoppageOpen;
          setStoppageActive(clock.stoppageOpen);
          // The timer label follows the cap phase (label effect); setting it
          // here made it flash "Game time" on every refresh during overtime.
          setMatchStarted(true);
        }
      }

      return totals;
    },
    [
      deriveLogsFromRows,
      activeMatch?.status,
      selectedMatch?.status,
      rules.matchDuration,
      countQueuedScores,
      commitPrimaryTimerState,
      setLogsAndRef,
      format.flags.overtime,
    ]
  );

  const refreshMatchLogs = useCallback(
    async (targetMatchId = matchLogMatchId, options = {}) => {
      if (!targetMatchId) {
        serverLogRowsRef.current = { matchId: null, rows: [] };
        logsRef.current = [];
        setLogs([]);
        return null;
      }
      // Team ids arrive from the match record independently of the log rows. Rows are
      // attributed to a side by matching row.team_id against them, so deriving while
      // either is still null maps every scoring row to no team, counts 0-0, and would
      // publish that over a real score. Refuse to count instead: the effect that owns
      // these ids re-runs refreshMatchLogs once they resolve.
      if (!teamAId || !teamBId) {
        return null;
      }
      // A background re-read (`quiet`) neither shows "Syncing logs..." over the
      // log nor shows its failure: on a poor signal it would otherwise flash
      // both every few minutes.
      const quiet = Boolean(options.quiet);
      if (!quiet) setLogsLoading(true);
      try {
        const sinceSeq = liveLogChangesRef.current.seq;
        const fetched = await backendRef.current.getMatchLogs(targetMatchId);
        // Changes that arrived live while this read was in flight may not be in
        // it; apply them again on top so they are not lost until the next read.
        const rows = replayLogRowChanges(fetched, liveLogChangesRef.current.changes, {
          matchId: targetMatchId,
          sinceSeq,
          eventById: eventDefinitionsByIdRef.current,
        });
        serverLogRowsRef.current = { matchId: targetMatchId, rows };
        return applyLogRows(targetMatchId, rows);
      } catch (err) {
        if (quiet) {
          console.warn("[ScoreKeeper] Background log refresh failed:", err);
        } else {
          setConsoleError(describeError(err, { action: "Load match log" }));
        }
        return null;
      } finally {
        if (!quiet) setLogsLoading(false);
      }
    },
    [matchLogMatchId, teamAId, teamBId, applyLogRows]
  );

  useEffect(() => {
    refreshMatchLogsRef.current = refreshMatchLogs;
  }, [refreshMatchLogs]);

  // A log row another device (or this one) added, changed or deleted, arriving
  // live. Applied to the rows of the last read and built exactly like a read,
  // so nothing is re-read; a change it cannot apply (an event type not loaded
  // here) falls back to a full read.
  const applyLiveLogChange = useCallback(
    (change) => {
      const history = liveLogChangesRef.current;
      history.seq += 1;
      history.changes.push({ ...change, seq: history.seq });
      if (history.changes.length > 200) {
        history.changes.splice(0, history.changes.length - 200);
      }
      const current = serverLogRowsRef.current;
      if (!current.matchId || current.matchId !== matchLogMatchId) return;
      if (change.type === "upsert" && change.row?.match_id !== current.matchId) return;
      if (!teamAId || !teamBId) return;
      const next = applyLogRowChange(current.rows, change, eventDefinitionsByIdRef.current);
      if (next === null) {
        void refreshMatchLogsRef.current?.(current.matchId, { quiet: true });
        return;
      }
      if (next === current.rows) return;
      serverLogRowsRef.current = { matchId: current.matchId, rows: next };
      applyLogRows(current.matchId, next);
    },
    [matchLogMatchId, teamAId, teamBId, applyLogRows]
  );

  // Before initialising: does someone else already own the selected match?
  // Read without joining, for the notice above the initialise button.
  const [setupScoringRole, setSetupScoringRole] = useState(null);
  const sessionUserId = session?.user?.id ?? null;
  useEffect(() => {
    const backend = backendRef.current;
    if (!selectedMatchId || !sessionUserId || backend.local || !backend.getMatchScoringRole) {
      setSetupScoringRole(null);
      return undefined;
    }
    let cancelled = false;
    backend
      .getMatchScoringRole(selectedMatchId)
      .then((result) => {
        if (!cancelled) setSetupScoringRole({ matchId: selectedMatchId, ...result });
      })
      .catch(() => {
        if (!cancelled) setSetupScoringRole(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMatchId, sessionUserId]);

  const resyncMatchLogs = useCallback(() => {
    if (!matchLogMatchId) return;
    void refreshMatchLogsRef.current?.(matchLogMatchId, { quiet: true });
  }, [matchLogMatchId]);

  // Who is primary on this match, and the live channel (useMatchScoringRole).
  const scoring = useMatchScoringRole({
    backend: backendRef.current,
    matchId: activeMatch?.id || null,
    userId: session?.user?.id ?? null,
    onLogChange: applyLiveLogChange,
    onResync: resyncMatchLogs,
  });
  useEffect(() => {
    scoringRoleRef.current = scoring;
  }, [scoring]);

  // A console that is not the primary's (a secondary, or staff watching
  // someone else's match) sees the primary's countdowns only as log rows, so
  // its countdown panel is rebuilt from the log (secondaryTimerFromLog.js)
  // whenever an entry starts, changes or stops one. The primary's console is
  // untouched: its countdowns stay driven by its own taps.
  const followsLogTimers =
    scoring.role === SCORING_ROLES.SECONDARY || scoring.role === SCORING_ROLES.STAFF;
  const appliedLogTimerKeyRef = useRef(null);
  useEffect(() => {
    if (!followsLogTimers || !consoleReady) {
      appliedLogTimerKeyRef.current = null;
      return;
    }
    const derived = deriveSecondaryTimer(logs, rules, {
      teamNames: { A: displayTeamA, B: displayTeamB },
    });
    if (appliedLogTimerKeyRef.current === derived.key) return;
    appliedLogTimerKeyRef.current = derived.key;
    commitSecondaryTimerState(derived.remainingSeconds, derived.running);
    setSecondaryTotalSeconds(
      derived.totalSeconds || rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS
    );
    setSecondaryLabel(derived.label);
    setSecondaryKind(derived.kind);
    setSecondaryFlashActive(false);
    setSecondaryFlashPulse(false);
  }, [followsLogTimers, consoleReady, logs, rules, displayTeamA, displayTeamB, commitSecondaryTimerState]);

  // Once the match is open, the live role (it follows a takeover) wins over
  // the read taken when the match was picked.
  const setupScoringNotice = (() => {
    const live = scoring.supported && activeMatch?.id === selectedMatchId ? scoring : null;
    const role = live
      ? { supported: true, matchId: selectedMatchId, primaryId: live.primaryId, isStaff: live.role === "staff" }
      : setupScoringRole;
    if (!role?.supported || role.matchId !== selectedMatchId) return null;
    if (!role.primaryId || role.primaryId === sessionUserId) return null;
    return role.isStaff
      ? "Match has been initialised. You will enter as tournament staff: you can log and correct entries, but you will not be the primary scorekeeper."
      : "Match has been initialised. You will enter as a non-primary scorekeeper with only editing privileges.";
  })();

  // user-interaction handlers moved to useScoreKeeperActions

  const handleResumeSession = useCallback(async () => {
    if (!resumeCandidate) return false;
    setResumeError(null);
    setResumeBusy(true);
    resumeHydrationRef.current = true;

    const snapshot = resumeCandidate;
    if (snapshot.eventId) {
      setSelectedEventId(snapshot.eventId);
    }
    if (snapshot.selectedMatchId || snapshot.matchId) {
      setSelectedMatchId(snapshot.selectedMatchId || snapshot.matchId);
    }

    setSetupForm({
      ...DEFAULT_SETUP_FORM,
      ...(snapshot.setupForm || {}),
    });
    const resumeWasStarted = Boolean(snapshot.matchStarted);
    const snapshotRules = snapshot.rules || {};
    const normalizedSnapshotAbba = normalizeAbbaPattern(snapshotRules.abbaPattern);
    setRules((prev) => ({
      ...prev,
      ...snapshotRules,
      abbaPattern: normalizedSnapshotAbba ?? prev.abbaPattern ?? "none",
    }));
    setRulesManuallyEdited(Boolean(snapshot.rules));
    setScore(snapshot.score ?? { a: 0, b: 0 });
    logsRef.current = Array.isArray(snapshot.logs) ? snapshot.logs : [];
    setLogs(logsRef.current);
    setPendingEntries(Array.isArray(snapshot.pendingEntries) ? snapshot.pendingEntries : []);
    setTimeoutUsage(snapshot.timeoutUsage ?? { ...DEFAULT_TIMEOUT_USAGE });
    setPossessionTeam(snapshot.possessionTeam ?? null);
    setPendingGenderLine(snapshot.pendingGenderLine ?? null);
    setHalftimeTriggered(Boolean(snapshot.halftimeTriggered));
    setHalftimeBreakActive(Boolean(snapshot.halftimeBreakActive));
    setHalftimeTriggerType(normalizeHalftimeTriggerType(snapshot.halftimeTriggerType));
    // A halftime that fired before the reload keeps the automatic triggers spent,
    // so resuming mid-match cannot hand the checkers a second chance.
    halftimeTriggeredThisMatchRef.current = Boolean(
      snapshot.halftimeTriggeredThisMatch ?? snapshot.halftimeTriggered,
    );
    setHalftimeTriggerSpent(halftimeTriggeredThisMatchRef.current);
    setHalftimeTimeoutBaseline(
      snapshot.halftimeTimeoutBaseline ?? { ...DEFAULT_TIMEOUT_USAGE },
    );
    setHalftimeTimeCapArmed(Boolean(snapshot.halftimeTimeCapArmed));
    setStoppageActive(Boolean(snapshot.stoppageActive));
    setMatchStarted(resumeWasStarted);

    const restoredPrimary = deriveTimerStateFromSnapshot(
      snapshot.timer,
      ((snapshot.rules?.matchDuration ?? rules.matchDuration ?? DEFAULT_DURATION) || DEFAULT_DURATION) * 60,
      snapshot.timer?.label || DEFAULT_TIMER_LABEL,
      { allowNegative: true }
    );
    const shouldRunPrimary = restoredPrimary.running && !snapshot.stoppageActive;
    commitPrimaryTimerState(restoredPrimary.seconds, shouldRunPrimary);
    setTimerLabel(restoredPrimary.label || DEFAULT_TIMER_LABEL);

    const secondaryFallback =
      snapshot.secondaryTimer?.totalSeconds ??
      rules.timeoutSeconds ??
      secondaryTotalSeconds ??
      DEFAULT_TIMEOUT_SECONDS;
    const restoredSecondary = deriveTimerStateFromSnapshot(
      snapshot.secondaryTimer,
      secondaryFallback,
      snapshot.secondaryTimer?.label || DEFAULT_SECONDARY_LABEL
    );
    const restoredTrackedSecondaryEvent = normalizeTrackedSecondaryEvent(snapshot.activeSecondaryEvent);
    setTrackedSecondaryEvent(restoredTrackedSecondaryEvent);
    restoreTrackedSecondaryCompletionRef.current = Boolean(
      restoredTrackedSecondaryEvent && !restoredSecondary.running && restoredSecondary.seconds <= 0
    );
    commitSecondaryTimerState(restoredSecondary.seconds, restoredSecondary.running);
    setSecondaryLabel(restoredSecondary.label || DEFAULT_SECONDARY_LABEL);
    setSecondaryKind(
      typeof snapshot.secondaryTimer?.kind === "string" ? snapshot.secondaryTimer.kind : null
    );
    setSecondaryTotalSeconds(restoredSecondary.totalSeconds || secondaryFallback);

    try {
      const resumeMatchId = snapshot.matchId || snapshot.selectedMatchId;
      if (!resumeMatchId) {
        throw new Error("Saved session is missing the match reference.");
      }

      let targetMatch =
        (activeMatch?.id === resumeMatchId ? activeMatch : null) ||
        matches.find((match) => match.id === resumeMatchId) ||
        null;

      if (!targetMatch) {
        try {
          targetMatch = await backendRef.current.getMatchById(resumeMatchId);
        } catch (err) {
          // No signal: resume from the match row saved with the session. A
          // read that succeeds but finds nothing (match deleted) still fails.
          if (snapshot.match?.id === resumeMatchId) {
            targetMatch = snapshot.match;
          } else {
            throw err;
          }
        }
      }

      if (!targetMatch) {
        throw new Error("Unable to locate the match saved in this session.");
      }

      setActiveMatch(targetMatch);
      setSelectedMatchId(targetMatch.id);
      setMatches((prev) => {
        const exists = prev.some((match) => match.id === targetMatch.id);
        if (exists) {
          return prev.map((match) => (match.id === targetMatch.id ? targetMatch : match));
        }
        return [targetMatch, ...prev];
      });

      const rosterPromise = (async () => {
        const teamA = targetMatch.team_a?.id || null;
        const teamB = targetMatch.team_b?.id || null;
        if (!teamA && !teamB) {
          setRosters({ teamA: [], teamB: [] });
          return;
        }
        setRostersLoading(true);
        setRostersError(null);
        try {
          const rosterEventId =
            targetMatch.event_id || targetMatch.event?.id || snapshot.eventId || null;
          const rosterData = await fetchRostersForTeams(teamA, teamB, rosterEventId);
          setRosters(rosterData);
        } catch (err) {
          // No signal: use the rosters saved with the session, when there are any.
          const savedRosters = snapshot.rosters;
          if (
            snapshot.match?.id === targetMatch.id &&
            Array.isArray(savedRosters?.teamA) &&
            Array.isArray(savedRosters?.teamB)
          ) {
            setRosters({ teamA: savedRosters.teamA, teamB: savedRosters.teamB });
          } else {
            setRostersError(err instanceof Error ? err.message : "Failed to load rosters.");
          }
        } finally {
          setRostersLoading(false);
        }
      })();

      await Promise.all([
        rosterPromise,
        loadMatchEventDefinitions(),
        refreshMatchLogs(targetMatch.id),
      ]);

      appliedEventRulesRef.current = snapshot.eventId || selectedEventId || null;
      if (snapshot.matchId) {
        appliedEventRulesRef.current = `match-${snapshot.matchId}`;
      } else if (snapshot.eventId) {
        appliedEventRulesRef.current = `event-${snapshot.eventId}`;
      } else if (selectedEventId) {
        appliedEventRulesRef.current = `event-${selectedEventId}`;
      }
      setResumeCandidate(null);
      setResumeHandled(true);
      return true;
    } catch (err) {
      setResumeError(describeError(err, { action: "Resume session" }));
      return false;
    } finally {
      setResumeBusy(false);
      setTimeout(() => {
        resumeHydrationRef.current = false;
      }, 0);
    }
  }, [
    resumeCandidate,
    setPendingGenderLine,
    rules.matchDuration,
    rules.timeoutSeconds,
    secondaryTotalSeconds,
    commitPrimaryTimerState,
    commitSecondaryTimerState,
    matches,
    activeMatch,
    fetchRostersForTeams,
    loadMatchEventDefinitions,
    refreshMatchLogs,
    setTrackedSecondaryEvent,
  ]);

  const handleDiscardResume = useCallback(() => {
    if (userId) {
      clearScorekeeperSession(userId, sessionRuleset);
    }
    setResumeCandidate(null);
    setResumeHandled(true);
    setResumeError(null);
    setResumeBusy(false);
  }, [userId]);

  return {
    userId,
    events,
    setEvents,
    eventsLoading,
    eventsError,
    selectedEventId,
    setSelectedEventId,
    matches,
    setMatches,
    matchesLoading,
    matchesError,
    selectedMatchId,
    setSelectedMatchId,
    selectedMatch,
    activeMatch,
    setActiveMatch,
    initialising,
    setInitialising,
    setupForm,
    setSetupForm,
    rules,
    setRules,
    markRulesManuallyEdited,
    persistMatchRules,
    resetMatchRules,
    score,
    setScore,
    logs,
    setLogs,
    setLogsAndRef,
    logsLoading,
    matchEventOptions,
    setMatchEventOptions,
    matchEventsError,
    setMatchEventsError,
    pendingEntries,
    setPendingEntries,
    timerSeconds,
    setTimerSeconds,
    timerRunning,
    setTimerRunning,
    secondarySeconds,
    setSecondarySeconds,
    secondaryRunning,
    setSecondaryRunning,
    secondaryLabel,
    setSecondaryLabel,
    secondaryKind,
    setSecondaryKind,
    secondaryElapsedSeconds,
    secondaryTone,
    secondaryTotalSeconds,
    setSecondaryTotalSeconds,
    secondaryFlashActive,
    setSecondaryFlashActive,
    secondaryFlashPulse,
    setSecondaryFlashPulse,
    timerLabel,
    setTimerLabel,
    consoleError,
    setConsoleError,
    rosters,
    setRosters,
    rostersLoading,
    setRostersLoading,
    rostersError,
    setRostersError,
    timeModalOpen,
    setTimeModalOpen,
    setupModalOpen,
    setSetupModalOpen,
    // The resolved format descriptor. Everything downstream reads capabilities
    // and flags from here rather than testing the format key, so adding a
    // format never means adding a branch.
    format,
    capabilities,
    // The data source, for the action hook (scorekeeperBackend.js).
    backend: backendRef.current,
    // Primary / secondary scorekeeper on this match (useMatchScoringRole).
    scoring,
    // Shown above the initialise button when someone else owns the match.
    setupScoringNotice,
    // Called once a match end is saved, instead of moving on to spirit scores
    // or the menu (the scrimmage console shows its report).
    afterMatchEnd: options.afterMatchEnd || null,
    scoreModalState,
    setScoreModalState,
    scoreForm,
    setScoreForm,
    timeoutUsage,
    setTimeoutUsage,
    possessionTeam,
    setPossessionTeam,
    assumePossession,
    halftimeTriggered,
    setHalftimeTriggered,
    halftimeBreakActive,
    setHalftimeBreakActive,
    halftimeTriggerType,
    setHalftimeTriggerType,
    halftimeTimeCapArmed,
    setHalftimeTimeCapArmed,
    suppressHalftimeTimeCap,
    resumeCandidate,
    setResumeCandidate,
    resumeHandled,
    setResumeHandled,
    resumeBusy,
    setResumeBusy,
    resumeError,
    setResumeError,
    stoppageActive,
    setStoppageActive,
    matchStarted,
    setMatchStarted,
    consoleReady,
    displayTeamA,
    displayTeamB,
    displayTeamAShort,
    displayTeamBShort,
    kickoffLabel,
    teamAId,
    teamBId,
    venueName,
    statusLabel,
    getAbbaDescriptor,
    isRuleB,
    pendingGenderLine,
    setPendingGenderLine,
    startingTeamId,
    matchStartingTeamKey,
    firstHalfReceivingTeamKey,
    secondHalfReceivingTeamKey,
    matchDuration,
    remainingTimeouts,
    canEndMatch,
    possessionValue,
    possessionLeader,
    halfRemainingLabel,
    sortedRosters,
    rosterOptionsForModal,
    formattedPrimaryClock,
    formattedSecondaryClock,
    orderedLogs,
    nextAbbaDescriptor,
    primaryTimerBg,
    secondaryTimerBg,
    fetchRostersForTeams,
    loadMatchEventDefinitions,
    resolveEventTypeIdLocal,
    getPrimaryRemainingSeconds,
    getSecondaryRemainingSeconds,
    commitPrimaryTimerState,
    commitSecondaryTimerState,
    buildSessionSnapshot,
    recordPendingEntry,
    startSecondaryTimer,
    startTrackedSecondaryTimer,
    describeEvent,
    appendLocalLog,
    logSimpleEvent,
    triggerHalftime,
    forceEndHalftime,
    updatePossession,
    rearmAutomaticHalftime,
    matchLogMatchId,
    currentMatchScore,
    deriveLogsFromRows,
    refreshMatchLogs,
    loadEvents,
    loadMatches,
    handleResumeSession,
    handleDiscardResume,
    currentMatchScoreRef,
    matchIdRef,
    refreshMatchLogsRef,
    secondaryResetRef,
    secondaryResetTriggeredRef,
    resumeHydrationRef,
    primaryTimerAnchorRef,
    secondaryTimerAnchorRef,
    toDateTimeLocal,
    scoreTarget,
    matchCaps,
    reachedPointTarget,
    clearLocalMatchState,
  };
}
