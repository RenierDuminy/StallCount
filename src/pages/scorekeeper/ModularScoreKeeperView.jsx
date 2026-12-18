import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { MATCH_LOG_EVENT_CODES } from "../../services/matchLogService";
import { comparePlayersCaptainFirst, formatPlayerLabel } from "../../utils/playerList";
import { isInitialisedStatus } from "../../constants/statusCodes";
import { setLiveActivity } from "../../services/liveActivity";
import { formatClock } from "./scorekeeperUtils";
import { useScoreKeeperData } from "./modularScoreKeeperData";
import { useScoreKeeperActions } from "./modularScoreKeeperActions";
import { CAP_PHASES } from "./matchCaps";
import { OVERTIME_CAP_SECONDS } from "./scorekeeperFormats";
import { ScorekeeperPopups } from "./ModularScorekeeperPopup";
import { ScorekeeperShell, ScorekeeperCard, ScorekeeperButton } from "../../components/ui/scorekeeperPrimitives";
import { MatchLogEventCard } from "./eventCards";
import { findBreakLogIds } from "../../utils/matchBreaks";
import { DesktopRosterPanel, PointSummaryPanel } from "./ScorekeeperDesktopPanels";
import ScorekeeperRoleBar from "./ScorekeeperRoleBar";
import { SCORING_ROLES } from "./useMatchScoringRole";
import {
  buildPointSummary,
  computeMatchPlayerStats,
  useIsDesktopScorekeeper,
} from "./scorekeeperDesktopStats";
import {
  PHASE_TONES,
  SECONDARY_TIMER_KINDS,
  getActiveSecondaryTimerPhase,
  getSecondaryTimerTitle,
} from "./secondaryTimerPhases";
import {
  CALAHAN_ASSIST_VALUE,
  DEFAULT_DISCUSSION_SECONDS,
  HALFTIME_SCORE_THRESHOLD,
  SCORE_NA_PLAYER_VALUE,
  MODULAR_SCOREKEEPER_MENU_PATH,
} from "./scorekeeperConstants";

/**
 * `scrimmage` (optional) runs this same console as the scrimmage console:
 * `{ backend, afterMatchEnd, exitPath, renderSetupFields({ rules, setRules }),
 * beforeSetupSubmit(), onOpenReport() }`. Its data stays on this device
 * (src/pages/scrimmage/scrimmageBackend.js); everything else is shared.
 *
 * `previewBackend` (optional, dev server only) runs the ordinary console on a
 * made-up match (src/pages/dev/ScorekeeperPreviewFrame.jsx). The real console
 * never passes it.
 */
export default function ModularScoreKeeperView({ format: formatKey, scrimmage = null, previewBackend = null }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  // `?setup=1` (how the landing page links in) opens match setup immediately, so
  // arriving at the console does not first require a click on a screen whose only
  // real action is "open setup".
  const autoOpenSetup = searchParams.get("setup") === "1";
  // One controller. The format comes from the route (`?mode=`), so the console
  // never mounts a second hook pair for the format it is not running — which is
  // what let the legacy consoles clobber each other's session and fetch
  // everything twice.
  const data = useScoreKeeperData(
    formatKey,
    scrimmage
      ? { backend: scrimmage.backend, afterMatchEnd: scrimmage.afterMatchEnd }
      : previewBackend
        ? { backend: previewBackend }
        : undefined,
  );
  const actions = useScoreKeeperActions(data);
  const { format, capabilities } = data;
  const autoResumeRef = useRef(null);

  // `mode` selects the format for this whole page and must survive every
  // search-param change here — replacing the params wholesale (as the legacy
  // single-format console safely did) drops `mode`, and the page falls back to
  // the menu mid-session. Always carry it forward explicitly.
  const goToConsole = useCallback(() => {
    setSearchParams({ mode: formatKey });
  }, [setSearchParams, formatKey]);

  const [settingsSavedAt, setSettingsSavedAt] = useState(null);


  // Resuming is async (match -> rosters -> logs) and `consoleReady` stays false the
  // whole time, which would otherwise flash the chooser on the way to the console.
  // On failure `resumeBusy` clears and the chooser returns with the error shown.
  const consoleOpening = data.resumeBusy;
  // Only the primary scorekeeper adds entries (useMatchScoringRole).
  const isSecondaryScorekeeper = data.scoring?.role === SCORING_ROLES.SECONDARY;

  const {
    events,
    eventsLoading,
    eventsError,
    selectedEventId,
    setSelectedEventId,
    matches,
    matchesLoading,
    matchesError,
    selectedMatchId,
    setSelectedMatchId,
    selectedMatch,
    activeMatch,
    initialising,
    setupForm,
    setSetupForm,
    rules,
    score,
    logs,
    logsLoading,
    matchEventsError,
    pendingEntries,
    timerSeconds,
    timerRunning,
    secondaryRunning,
    secondaryLabel,
    secondaryKind,
    secondaryElapsedSeconds,
    secondaryTone,
    secondaryTotalSeconds,
    secondaryTimerAnchorRef,
    primaryTimerBg,
    secondaryTimerBg,
    timerLabel,
    consoleError,
    scoring,
    rostersLoading,
    rostersError,
    timeModalOpen,
    setTimeModalOpen,
    setupModalOpen,
    setSetupModalOpen,
    scoreModalState,
    scoreForm,
    setScoreForm,
    possessionTeam,
    halftimeBreakActive,
    halftimeTriggerType,
    halftimeTimeCapArmed,
    resumeCandidate,
    resumeHandled,
    resumeBusy,
    resumeError,
    stoppageActive,
    matchStarted,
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
    matchStartingTeamKey,
    remainingTimeouts,
    canEndMatch,
    possessionLeader,
    halfRemainingLabel,
    scoreTarget,
    matchCaps,
    sortedRosters,
    rosterOptionsForModal,
    formattedPrimaryClock,
    formattedSecondaryClock,
    orderedLogs,
    nextAbbaDescriptor,
    isRuleB,
    pendingGenderLine,
    setPendingGenderLine,
    secondaryResetTriggeredRef,
    commitSecondaryTimerState,
    setSecondaryTotalSeconds,
    setSecondaryLabel,
    setSecondaryKind,
    setSecondaryFlashActive,
    setSecondaryFlashPulse,
    updatePossession,
    assumePossession,
    loadMatches,
    loadEvents,
    handleResumeSession,
    handleDiscardResume,
    setActiveMatch,
  } = data;

  const safeTeamAName = displayTeamA || "Team A";
  const safeTeamBName = displayTeamB || "Team B";
  const primaryOvertime = timerSeconds < 0;
  const primaryClockDisplay = primaryOvertime
    ? formatClock(Math.abs(timerSeconds))
    : formattedPrimaryClock;
  const halftimeStartLogged = logs.some(
    (entry) => entry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_START
  );
  const halftimeEndLogged = logs.some(
    (entry) => entry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END
  );
  const halftimeButtonDisabled = halftimeStartLogged || halftimeEndLogged;
  const halftimeTypeLabel =
    halftimeTriggerType === "manual"
      ? "Manual"
      : halftimeTriggerType === "pointCap"
      ? "Point cap"
      : halftimeTriggerType === "timeCap"
        ? "Time cap"
        : "Unknown";
  // Match banners share one layout: the event first (shown in capitals), then a
  // short context, then what to do when the operator must act. Each message is
  // { event, text, rank, tone }: rank orders by urgency (lower first) and tone
  // picks the colour; messages of one tone are drawn together in one banner.
  const BANNER_RANK = {
    decided: 1,
    overtimeLimit: 2,
    hardCapPending: 3,
    timeCapPending: 4,
    halftimePending: 5,
    universePoint: 6,
    matchPoint: 7,
    halftimePoint: 8,
    secondHalf: 9,
    overtimeTarget: 10,
    halftimeManual: 11,
  };
  // The wording follows the event's rules (matchCaps.js holds the model):
  // whether the time cap moves the target, whether there is a hard cap, and the
  // halftime break length. `capRules` is { targetMode, breakMinutes }.
  const capRules = {
    targetMode: rules?.gameTimeCapTargetMode,
    breakMinutes: rules?.halftimeBreakMinutes,
  };
  const teamName = (side) => (side === "A" ? safeTeamAName : safeTeamBName);
  // The hard cap falls this long after the time cap, which is when the console
  // clock starts counting overtime up from 0:00, so it is given on that clock.
  const describeHardCapTime = (caps) => {
    if (!Number.isFinite(caps?.hardCapAtSeconds) || !Number.isFinite(caps?.timeCapSeconds)) {
      return "";
    }
    const after = Math.max(0, caps.hardCapAtSeconds - caps.timeCapSeconds);
    const minutes = Math.floor(after / 60);
    const seconds = String(Math.round(after % 60)).padStart(2, "0");
    return ` Hard cap at ${minutes}:${seconds} overtime.`;
  };
  // How the score sits against the (possibly cap-adjusted) target, which
  // otherwise only ever appeared in the timer label.
  const describeScoreTarget = (score, scoreTarget, caps) => {
    if (!Number.isFinite(scoreTarget) || scoreTarget <= 0) return null;

    const reachedA = score.a >= scoreTarget;
    const reachedB = score.b >= scoreTarget;
    if (reachedA || reachedB) {
      const winner = reachedA && score.a >= score.b ? "A" : "B";
      return {
        event: "Match target",
        text: `${teamName(winner)} reached ${scoreTarget} and win. End the match.`,
        rank: BANNER_RANK.decided,
        tone: "info",
      };
    }
    // Pending hard cap and a hard cap universe point have their own banner,
    // which already says what the next score does.
    if (
      caps?.phase === CAP_PHASES.HARD_CAP_PENDING ||
      caps?.phase === CAP_PHASES.UNIVERSE_POINT
    ) {
      return null;
    }

    const matchPointA = score.a === scoreTarget - 1;
    const matchPointB = score.b === scoreTarget - 1;
    if (matchPointA && matchPointB) {
      return {
        event: "Universe point",
        text: `${score.a}–${score.b}, the next score wins.`,
        rank: BANNER_RANK.universePoint,
        tone: "info",
      };
    }
    if (matchPointA || matchPointB) {
      return {
        event: "Match point",
        text: `${teamName(matchPointA ? "A" : "B")} win with their next score (target ${scoreTarget}).`,
        rank: BANNER_RANK.matchPoint,
        tone: "info",
      };
    }
    return null;
  };
  // Caps act at the next score (a point runs from one score to the next), so
  // a pending cap says what happens when the point in play is scored.
  const describeAttention = (halftimeCapPending, matchCaps, capRules) => {
    if (halftimeCapPending) {
      const breakMinutes = Number(capRules?.breakMinutes);
      return {
        event: "Halftime",
        text:
          Number.isFinite(breakMinutes) && breakMinutes > 0
            ? `time reached. A ${breakMinutes}-minute break starts after this point.`
            : "time reached. The break starts after this point.",
        rank: BANNER_RANK.halftimePending,
        tone: "alert",
      };
    }
    const caps = matchCaps || {};
    const hardCapTime = describeHardCapTime(caps);
    const raisesTarget = capRules?.targetMode === "addOneToHighest";
    switch (caps.phase) {
      case CAP_PHASES.TIME_CAP_PENDING:
        return {
          event: "Time cap",
          text: raisesTarget
            ? `reached. After this point the target becomes the higher score + 1.${hardCapTime}`
            : Number.isFinite(caps.target)
              ? `reached. The target stays ${caps.target}.${hardCapTime}`
              : `reached.${hardCapTime}`,
          rank: BANNER_RANK.timeCapPending,
          tone: "alert",
        };
      case CAP_PHASES.OVERTIME:
        return {
          event: "Time cap",
          text: Number.isFinite(caps.target)
            ? `passed. First to ${caps.target} wins.${hardCapTime}`
            : `passed, no target. Play on until the match is ended.${hardCapTime}`,
          rank: BANNER_RANK.overtimeTarget,
          tone: "alert",
        };
      case CAP_PHASES.HARD_CAP_PENDING:
        return {
          event: "Hard cap",
          text: "reached. After this point the leader wins; if tied, play a universe point.",
          rank: BANNER_RANK.hardCapPending,
          tone: "alert",
        };
      case CAP_PHASES.UNIVERSE_POINT:
        return {
          event: "Universe point",
          text: "tied at the hard cap, the next score wins.",
          rank: BANNER_RANK.universePoint,
          tone: "alert",
        };
      case CAP_PHASES.DECIDED:
        return caps.decidedBy === "hardCap"
          ? {
              event: "Hard cap",
              text: `${teamName(caps.winner)} lead and win. End the match.`,
              rank: BANNER_RANK.decided,
              tone: "alert",
            }
          : null;
      default:
        return null;
    }
  };
  const scoreTargetBannerMessage = matchStarted
    ? describeScoreTarget(score, scoreTarget, matchCaps)
    : null;
  const attentionBannerMessage = matchStarted
    ? describeAttention(
        halftimeTimeCapArmed && !halftimeStartLogged && !halftimeEndLogged,
        matchCaps,
        capRules,
      )
    : null;
  // A manual halftime ends by itself when its time is up, like any other; the
  // banner only says how it started and that it can be ended early.
  const manualHalftimeBannerMessage = {
    event: "Halftime",
    text: "started manually. It ends when the break time is up, or end it early in the time options.",
    rank: BANNER_RANK.halftimeManual,
    tone: "info",
  };
  // Halftime on points: one score away. Not while the halftime time cap is
  // armed, whose banner already says halftime starts after this point.
  const describeHalftimePoint = (score, threshold) => {
    if (!Number.isFinite(threshold) || threshold <= 0) return null;
    const pointA = score.a === threshold - 1;
    const pointB = score.b === threshold - 1;
    if (!pointA && !pointB) return null;
    return {
      event: "Halftime point",
      text:
        pointA && pointB
          ? `the next score reaches ${threshold} and starts halftime.`
          : `${teamName(pointA ? "A" : "B")} reach halftime with their next score (${threshold}).`,
      rank: BANNER_RANK.halftimePoint,
      tone: "info",
    };
  };
  const halftimeThreshold = Number(rules?.halftimeScoreThreshold ?? HALFTIME_SCORE_THRESHOLD);
  const halftimePointBannerMessage =
    matchStarted &&
    !halftimeStartLogged &&
    !halftimeEndLogged &&
    !halftimeBreakActive &&
    !halftimeTimeCapArmed
      ? describeHalftimePoint(score, halftimeThreshold)
      : null;
  // The clock stops at the format's overtime ceiling; without this it just
  // stops with nothing to say why.
  const overtimeLimitSeconds = format?.flags?.overtime?.maxSeconds;
  const overtimeLimitBannerMessage = {
    event: "Clock",
    text: `stopped at the ${Math.round((overtimeLimitSeconds || OVERTIME_CAP_SECONDS) / 60)}-minute overtime limit. End the match when play finishes.`,
    rank: BANNER_RANK.overtimeLimit,
    tone: "alert",
  };
  const matchEndLogged = logs.some((entry) => entry.eventCode === MATCH_LOG_EVENT_CODES.MATCH_END);
  const overtimeLimitReached =
    matchStarted &&
    !matchEndLogged &&
    Number.isFinite(overtimeLimitSeconds) &&
    timerSeconds <= -Math.abs(overtimeLimitSeconds);
  // Second half: possession resets at halftime (the team that pulled first
  // receives), so say who pulls until the first score of the half.
  const describeSecondHalf = (receivingKey) => {
    if (receivingKey !== "A" && receivingKey !== "B") return null;
    return {
      event: "Second half",
      text: `${teamName(receivingKey === "A" ? "B" : "A")} pull, ${teamName(receivingKey)} receive.`,
      rank: BANNER_RANK.secondHalf,
      tone: "info",
    };
  };
  const lastHalftimeEndIndex = logs.findLastIndex(
    (entry) => entry.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END
  );
  const scoredSinceHalftime =
    lastHalftimeEndIndex >= 0 &&
    logs
      .slice(lastHalftimeEndIndex + 1)
      .some(
        (entry) =>
          entry.eventCode === MATCH_LOG_EVENT_CODES.SCORE ||
          entry.eventCode === MATCH_LOG_EVENT_CODES.CALAHAN
      );
  const secondHalfBannerMessage =
    matchStarted && lastHalftimeEndIndex >= 0 && !scoredSinceHalftime && !halftimeBreakActive
      ? describeSecondHalf(matchStartingTeamKey)
      : null;
  // Dev preview only (`previewBackend.showAllBanners`, never set by the real
  // console): every wording each banner can take, under both time cap rules,
  // drawn with the same messages and markup, so they can be restyled side by side.
  const previewCaps = { timeCapSeconds: 5400, hardCapAtSeconds: 6300 };
  const previewBannerGallery = previewBackend?.showAllBanners
    ? [
        describeAttention(true, null, { breakMinutes: 7 }),
        describeAttention(false, { ...previewCaps, phase: CAP_PHASES.TIME_CAP_PENDING, target: 15 }, { targetMode: "addOneToHighest" }),
        describeAttention(false, { ...previewCaps, phase: CAP_PHASES.TIME_CAP_PENDING, target: 15 }, { targetMode: "none" }),
        describeAttention(false, { ...previewCaps, phase: CAP_PHASES.OVERTIME, target: 12 }, {}),
        describeAttention(false, { phase: CAP_PHASES.OVERTIME, target: 12 }, {}),
        describeAttention(false, { phase: CAP_PHASES.HARD_CAP_PENDING }, {}),
        describeAttention(false, { phase: CAP_PHASES.UNIVERSE_POINT, target: 12 }, {}),
        describeAttention(false, { phase: CAP_PHASES.DECIDED, decidedBy: "hardCap", winner: "A" }, {}),
        describeScoreTarget({ a: 11, b: 9 }, 12, null),
        describeScoreTarget({ a: 11, b: 11 }, 12, null),
        describeScoreTarget({ a: 12, b: 9 }, 12, null),
        describeHalftimePoint({ a: 7, b: 5 }, 8),
        describeHalftimePoint({ a: 7, b: 7 }, 8),
        describeSecondHalf("A"),
        overtimeLimitBannerMessage,
        manualHalftimeBannerMessage,
      ]
    : null;
  const matchBannerMessages = (
    previewBannerGallery || [
      attentionBannerMessage,
      scoreTargetBannerMessage,
      halftimePointBannerMessage,
      secondHalfBannerMessage,
      overtimeLimitReached ? overtimeLimitBannerMessage : null,
      matchStarted && halftimeBreakActive && halftimeTriggerType === "manual"
        ? manualHalftimeBannerMessage
        : null,
    ]
  ).filter(Boolean);
  // One banner per tone, most urgent banner first and most urgent line first.
  const matchBanners = ["alert", "info"]
    .map((tone) => ({
      tone,
      messages: matchBannerMessages
        .filter((message) => message.tone === tone)
        .sort((a, b) => a.rank - b.rank),
    }))
    .filter((banner) => banner.messages.length > 0)
    .sort((a, b) => a.messages[0].rank - b.messages[0].rank);

  const isMixedDivision = (rules.division || "").toLowerCase() === "mixed";
  const isAbbaEnabled = isMixedDivision;
  // Readiness is a property of the *match*, not of the setup form. The form is
  // rebuilt from the saved row whenever the active match changes, and that
  // round-trip is lossy — `abba_pattern` is stored as "none" whenever ABBA is
  // off (rule B, or mixedRatio disabled), which reads back as an empty field
  // and made a correctly-initialised match report "needs to be initialised".
  const isMatchInitialised = isInitialisedStatus(activeMatch?.status);
  // The setup form still gates the *setup modal's* own submit button, where the
  // fields being filled in is exactly the right question to ask.
  const isSetupFormComplete =
    Boolean(setupForm.startingTeamId) &&
    (!isAbbaEnabled || ["male", "female", "rule_b"].includes(setupForm.abbaPattern));
  const isStartMatchReady = isMatchInitialised;
  const resumeCandidateCount = resumeCandidate ? 1 : 0;


  // Defer automatic PWA reloads while a match is actively being scored.
  const scoringLive = matchStarted;
  const liveActivityKey = format.liveActivityKey;
  useEffect(() => {
    setLiveActivity(liveActivityKey, scoringLive);
    return () => setLiveActivity(liveActivityKey, false);
  }, [liveActivityKey, scoringLive]);

  useEffect(() => {
    if (
      consoleReady &&
      resumeCandidate &&
      !resumeHandled &&
      !resumeBusy &&
      (resumeCandidate.matchId === activeMatch?.id ||
        resumeCandidate.selectedMatchId === activeMatch?.id)
    ) {
      void handleResumeSession();
    }
  }, [
    consoleReady,
    resumeCandidate,
    resumeHandled,
    resumeBusy,
    activeMatch?.id,
    handleResumeSession,
  ]);

  useEffect(() => {
    const matchId = resumeCandidate?.matchId || resumeCandidate?.selectedMatchId || null;
    if (
      !matchId ||
      resumeCandidateCount !== 1 ||
      resumeHandled ||
      resumeBusy ||
      consoleReady ||
      autoResumeRef.current === matchId
    ) {
      return;
    }

    autoResumeRef.current = matchId;
    void handleResumeSession();
  }, [
    resumeCandidate,
    resumeCandidateCount,
    resumeHandled,
    resumeBusy,
    consoleReady,
    handleResumeSession,
  ]);

  // Open match setup on arrival when the landing page asked for it, then strip
  // `setup=1` so a later back/refresh does not reopen a modal the operator has
  // already dismissed. Fires once: `autoSetupRef` guards against the param
  // surviving a render, and the resume checks stop it stealing focus from a
  // restored session (the landing page only sends the flag when there is
  // nothing to resume, but the two must not race if that ever changes).
  const autoSetupRef = useRef(false);
  useEffect(() => {
    if (!autoOpenSetup || autoSetupRef.current) return;
    autoSetupRef.current = true;
    if (!consoleReady && !resumeCandidate && !resumeBusy) {
      setSetupModalOpen(true);
    }
    const next = new URLSearchParams(searchParams);
    next.delete("setup");
    setSearchParams(next, { replace: true });
  }, [
    autoOpenSetup,
    consoleReady,
    resumeCandidate,
    resumeBusy,
    searchParams,
    setSearchParams,
    setSetupModalOpen,
  ]);

  // Scrimmage: one event and one match, picked without asking, and the setup
  // page opens on every visit (over a restored scrimmage, prefilled with its
  // details), so they are seen and confirmed before play.
  useEffect(() => {
    if (!scrimmage) return;
    if (!selectedEventId && events.length > 0) setSelectedEventId(events[0].id);
  }, [scrimmage, selectedEventId, events, setSelectedEventId]);
  useEffect(() => {
    if (!scrimmage) return;
    if (!selectedMatchId && matches.length > 0) setSelectedMatchId(matches[0].id);
  }, [scrimmage, selectedMatchId, matches, setSelectedMatchId]);
  const scrimmageSetupShownRef = useRef(false);
  useEffect(() => {
    if (!scrimmage || scrimmageSetupShownRef.current) return;
    if (resumeBusy || (resumeCandidate && !resumeHandled)) return;
    scrimmageSetupShownRef.current = true;
    setSetupModalOpen(true);
  }, [scrimmage, resumeBusy, resumeCandidate, resumeHandled, setSetupModalOpen]);

  const dedupedLogs = useMemo(() => {
    const seen = new Set();
    return orderedLogs.filter((log) => {
      const key = log.optimisticId || log.id;
      if (key && seen.has(key)) return false;
      if (key) seen.add(key);
      return true;
    });
  }, [orderedLogs]);

  // Positions in the chronological `logs` array (the list renders newest-first),
  // used only for the ABBA descriptor fallback.
  const chronologicalIndexById = useMemo(() => {
    const map = new Map();
    logs.forEach((entry, i) => {
      if (!entry) return;
      if (entry.id !== undefined && entry.id !== null) map.set(entry.id, i);
    });
    return map;
  }, [logs]);

  // PC layout (≥1280px): rosters with live per-player numbers flank the
  // controls and log, and a point summary sits under the score buttons. Same
  // state, actions and popups as the phone layout; only placement and the
  // extra read-only panels differ.
  const isDesktop = useIsDesktopScorekeeper();
  const matchPlayerStats = useMemo(
    () => (isDesktop ? computeMatchPlayerStats(logs) : new Map()),
    [isDesktop, logs],
  );
  const pointSummary = useMemo(
    () => (isDesktop ? buildPointSummary(logs) : []),
    [isDesktop, logs],
  );

  const breakLogIds = useMemo(
    () => findBreakLogIds(logs, matchStartingTeamKey),
    [logs, matchStartingTeamKey],
  );

  const renderMatchEventCard = (log, options) => {
    const { chronologicalIndex, logRef } = options;

    return (
      <MatchLogEventCard
        key={log.id}
        log={log}
        isBreak={breakLogIds.has(log.id)}
        chronologicalIndex={chronologicalIndex}
        logRef={logRef}
        displayTeamA={displayTeamA}
        displayTeamB={displayTeamB}
        displayTeamAShort={displayTeamAShort}
        displayTeamBShort={displayTeamBShort}
        getAbbaDescriptor={getAbbaDescriptor}
        openScoreModal={openScoreModal}
        openSimpleEventModal={openSimpleEventModal}
        openPossessionEditModal={openPossessionEditModal}
      />
    );
  };
  const renderPlayerGridLabel = (player) => {
    const jerseyValue = player?.jersey_number;
    const jerseyText = `${jerseyValue ?? ""}`.trim();
    const name = player?.name || "Player";
    return (
      <span className="flex flex-col items-center text-center leading-tight">
        {jerseyText && <span className="text-sm font-extrabold">{jerseyText}</span>}
        <span className={`${jerseyText ? "mt-0.5" : ""} w-full text-xs font-semibold whitespace-normal break-words`}>
          {name}
        </span>
      </span>
    );
  };

  const {
    cancelSecondaryHoldReset,
    startSecondaryHoldReset,
    handleInitialiseMatch,
    handleToggleTimer,
    handleStartMatch,
    openScoreModal,
    closeScoreModal,
    handleScoreModalSubmit,
    handleUpdateLog,
    handleDeleteLog,
    handleTimeoutTrigger,
    handleHalfTimeTrigger,
    handleForceEndHalftime,
    handleGameStoppage,
    handleEndMatchNavigation,
  } = actions;

  const POSSESSION_DRAG_THRESHOLD = 24;
  const [simpleEventEditState, setSimpleEventEditState] = useState({
    open: false,
    logRef: null,
    teamKey: "",
    eventLabel: "",
    eventCode: "",
  });
  const possessionPadRef = useRef(null);
  const possessionPointerIdRef = useRef(null);
  const possessionDragStateRef = useRef({ startX: null, moved: false });
  const possessionConfirmTimeoutRef = useRef(null);
  // A swipe slides the green box across first (300 ms, the box's transition);
  // the popup opens once it has arrived, so the move is seen to have worked.
  const possessionOpenTimeoutRef = useRef(null);
  const POSSESSION_SLIDE_MS = 300;
  const [, setPossessionEventReady] = useState(false);
  const [possessionResult, setPossessionResult] = useState("throwaway"); // "throwaway" | "block"
  const [possessionActorId, setPossessionActorId] = useState("");
  const [possessionModalOpen, setPossessionModalOpen] = useState(false);
  const [pendingPossessionTeam, setPendingPossessionTeam] = useState(null);
  const [possessionPreviewTeam, setPossessionPreviewTeam] = useState(null);
  const [possessionEditRef, setPossessionEditRef] = useState(null);
  const [possessionDeleteModalOpen, setPossessionDeleteModalOpen] = useState(false);
  const [endMatchModalOpen, setEndMatchModalOpen] = useState(false);
  // The phone's Team rosters panel is open while nothing has been logged (the
  // line-up check before the start) and closes once the first entry lands,
  // normally Start match. The operator can still open or close it by hand.
  const noEventsLogged = !logsLoading && logs.length === 0;
  const [rostersOpen, setRostersOpen] = useState(noEventsLogged);
  const [rostersOpenFor, setRostersOpenFor] = useState(noEventsLogged);
  if (rostersOpenFor !== noEventsLogged) {
    setRostersOpenFor(noEventsLogged);
    setRostersOpen(noEventsLogged);
  }
  const [endMatchBusy, setEndMatchBusy] = useState(false);
  const [online, setOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );

  useEffect(() => {
    function handleOnline() {
      setOnline(true);
    }
    function handleOffline() {
      setOnline(false);
    }

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);
  // The pad is three sections: team A (2/5), a middle strip (1/5) and team B
  // (2/5). A change counts only when a press that started on the side holding
  // the disc crosses the whole middle strip into the other side.
  const POSSESSION_MIDDLE_START = 0.4;
  const POSSESSION_MIDDLE_END = 0.6;
  const possessionZoneAt = (clientX) => {
    const track = possessionPadRef.current;
    if (!track || !Number.isFinite(clientX)) return null;
    const { left, width } = track.getBoundingClientRect();
    if (!width) return null;
    const ratio = (clientX - left) / width;
    if (ratio < POSSESSION_MIDDLE_START) return "A";
    if (ratio > POSSESSION_MIDDLE_END) return "B";
    return "middle";
  };

  const updatePossessionFromCoordinate = (clientX) => {
    const state = possessionDragStateRef.current;
    if (!state || state.triggered) return;
    const startZone = state.startZone;
    if (startZone !== "A" && startZone !== "B") return;
    // With no possession yet either side may start the swipe.
    if (possessionTeam && startZone !== possessionTeam) return;
    const nextTeam = startZone === "A" ? "B" : "A";
    if (possessionZoneAt(clientX) !== nextTeam) return;
    state.triggered = true;

    setPendingPossessionTeam(nextTeam);
    setPossessionPreviewTeam(nextTeam);
    setPossessionActorId("");
    setPossessionEventReady(true);
    if (possessionOpenTimeoutRef.current) clearTimeout(possessionOpenTimeoutRef.current);
    possessionOpenTimeoutRef.current = setTimeout(() => {
      possessionOpenTimeoutRef.current = null;
      setPossessionModalOpen(true);
    }, POSSESSION_SLIDE_MS);
  };

  const releasePossessionPointer = (pointerId) => {
    if (possessionPointerIdRef.current !== pointerId) {
      return;
    }
    possessionPointerIdRef.current = null;
    possessionPadRef.current?.releasePointerCapture?.(pointerId);
    possessionDragStateRef.current = { startX: null, startZone: null, moved: false, triggered: false };
  };

  const handlePossessionPadPointerDown = (event) => {
    possessionPointerIdRef.current = event.pointerId;
    possessionDragStateRef.current = {
      startX: event.clientX,
      startZone: possessionZoneAt(event.clientX),
      moved: false,
      triggered: false,
    };
    possessionPadRef.current?.setPointerCapture?.(event.pointerId);
  };

  const rosterOptionsA = useMemo(() => {
    const sortPlayers = (players) =>
      [...players].sort((a, b) => {
        const parsedA = Number(a?.jersey_number);
        const parsedB = Number(b?.jersey_number);
        const numA = Number.isFinite(parsedA) ? parsedA : null;
        const numB = Number.isFinite(parsedB) ? parsedB : null;
        if (numA !== null && numB !== null) {
          return numA - numB || (a.name || "").localeCompare(b.name || "");
        }
        if (numA !== null) return -1;
        if (numB !== null) return 1;
        return (a.name || "").localeCompare(b.name || "");
      });
    return sortPlayers(sortedRosters.teamA || [])
      .filter((player) => player?.id)
      .map((player) => ({
        id: player.id,
        name: player.name || "Unnamed player",
        jersey_number: player.jersey_number ?? null,
      }));
  }, [sortedRosters.teamA]);

  const rosterOptionsB = useMemo(() => {
    const sortPlayers = (players) =>
      [...players].sort((a, b) => {
        const parsedA = Number(a?.jersey_number);
        const parsedB = Number(b?.jersey_number);
        const numA = Number.isFinite(parsedA) ? parsedA : null;
        const numB = Number.isFinite(parsedB) ? parsedB : null;
        if (numA !== null && numB !== null) {
          return numA - numB || (a.name || "").localeCompare(b.name || "");
        }
        if (numA !== null) return -1;
        if (numB !== null) return 1;
        return (a.name || "").localeCompare(b.name || "");
      });
    return sortPlayers(sortedRosters.teamB || [])
      .filter((player) => player?.id)
      .map((player) => ({
        id: player.id,
        name: player.name || "Unnamed player",
        jersey_number: player.jersey_number ?? null,
      }));
  }, [sortedRosters.teamB]);

  const getRosterOptionsForTeam = useCallback(
    (teamKey) => {
      if (teamKey === "A") return rosterOptionsA;
      if (teamKey === "B") return rosterOptionsB;
      return [];
    },
    [rosterOptionsA, rosterOptionsB]
  );

  const handlePossessionPadPointerMove = (event) => {
    if (possessionPointerIdRef.current !== event.pointerId) return;
    const state = possessionDragStateRef.current;
    if (!state) return;
    if (!state.moved) {
      const delta = Math.abs(event.clientX - (state.startX ?? event.clientX));
      if (delta < POSSESSION_DRAG_THRESHOLD) {
        return;
      }
      state.moved = true;
    }
    updatePossessionFromCoordinate(event.clientX);
  };

  const handlePossessionPadPointerUp = (event) => {
    if (possessionDragStateRef.current?.moved) {
      updatePossessionFromCoordinate(event.clientX);
    } else if (!possessionTeam) {
      // Contested: a tap on a team's side gives it the disc, no popup and no
      // log entry (there is no change of possession to record).
      const zone = possessionZoneAt(event.clientX);
      if (zone === "A" || zone === "B") assumePossession?.(zone);
    }
    releasePossessionPointer(event.pointerId);
  };

  const handlePossessionPadPointerLeave = (event) => {
    releasePossessionPointer(event.pointerId);
  };

  const handlePossessionPadPointerCancel = (event) => {
    releasePossessionPointer(event.pointerId);
  };

  const currentPossessionTeam = possessionPreviewTeam || possessionTeam;
  const activeActorTeam =
    possessionResult === "block"
      ? currentPossessionTeam
      : currentPossessionTeam === "A"
        ? "B"
        : currentPossessionTeam === "B"
          ? "A"
          : null;

  const activeActorOptions = useMemo(() => getRosterOptionsForTeam(activeActorTeam), [activeActorTeam, sortedRosters]);

  useEffect(() => {
    if (!activeActorOptions.length) {
      if (possessionActorId) {
        setPossessionActorId("");
      }
      return;
    }
    if (possessionActorId && !activeActorOptions.some((player) => player.id === possessionActorId)) {
      setPossessionActorId("");
    }
  }, [activeActorOptions, possessionActorId]);

  const resetPossessionModalState = () => {
    if (possessionConfirmTimeoutRef.current) {
      clearTimeout(possessionConfirmTimeoutRef.current);
      possessionConfirmTimeoutRef.current = null;
    }
    if (possessionOpenTimeoutRef.current) {
      clearTimeout(possessionOpenTimeoutRef.current);
      possessionOpenTimeoutRef.current = null;
    }
    setPossessionModalOpen(false);
    setPendingPossessionTeam(null);
    setPossessionPreviewTeam(null);
    setPossessionEventReady(false);
    setPossessionResult("throwaway");
    setPossessionEditRef(null);
  };

  const confirmPossessionChange = (actorOverride) => {
    const nextTeam = pendingPossessionTeam;
    if (!nextTeam) {
      resetPossessionModalState();
      return;
    }
    const blockTeam = nextTeam === "A" ? "B" : "A";
    const rosterSourceTeam = possessionResult === "block" ? nextTeam : blockTeam;
    const options = getRosterOptionsForTeam(rosterSourceTeam);
    const resolvedActor = actorOverride ?? possessionActorId;
    const actorId = options.find((player) => player.id === resolvedActor)?.id || resolvedActor || null;
    setPossessionActorId(actorId || "");
    const isBlock = possessionResult === "block";
    // Stamp the log with the acting player's own team: the defender who got the D
    // on a block, the thrower who turfed it on a throwaway.
    const eventTeamKey = isBlock ? nextTeam : blockTeam;
    const editingRef = possessionEditRef;
    resetPossessionModalState();
    if (editingRef !== null) {
      // Editing only ever changes the player. The team an event belongs to is not
      // editable — re-deriving it here from the modal's current result flipped an
      // unchanged throwaway to the other side on every save. To move an event to
      // the other team the operator deletes it and logs the correct one.
      void handleUpdateLog(editingRef, { scorerId: actorId || null });
      return;
    }

    void updatePossession(nextTeam, {
      actorId: actorId || null,
      // Resolved by code like every other event type, so the console does not
      // carry a raw `match_events` primary key.
      eventCodeOverride: isBlock ? MATCH_LOG_EVENT_CODES.BLOCK : null,
      eventTeamKey,
    });
  };

  const handlePossessionActorSelect = (nextActorId) => {
    setPossessionActorId(nextActorId);
    if (possessionConfirmTimeoutRef.current) {
      clearTimeout(possessionConfirmTimeoutRef.current);
    }
    possessionConfirmTimeoutRef.current = setTimeout(() => {
      confirmPossessionChange(nextActorId || null);
      possessionConfirmTimeoutRef.current = null;
    }, 200);
  };

  useEffect(() => {
    return () => {
      if (possessionConfirmTimeoutRef.current) {
        clearTimeout(possessionConfirmTimeoutRef.current);
        possessionConfirmTimeoutRef.current = null;
      }
      if (possessionOpenTimeoutRef.current) {
        clearTimeout(possessionOpenTimeoutRef.current);
        possessionOpenTimeoutRef.current = null;
      }
    };
  }, []);

  const scorerAssistClash =
    scoreForm.assistId &&
    scoreForm.assistId !== CALAHAN_ASSIST_VALUE &&
    scoreForm.assistId !== SCORE_NA_PLAYER_VALUE &&
    scoreForm.scorerId &&
    scoreForm.scorerId !== SCORE_NA_PLAYER_VALUE &&
    scoreForm.assistId === scoreForm.scorerId;
  const isScoreFormValid = Boolean(scoreForm.scorerId && scoreForm.assistId && !scorerAssistClash);

  const openSimpleEventModal = useCallback((log, ref) => {
    setSimpleEventEditState({
      open: true,
      logRef: ref,
      teamKey: log.team || "",
      eventLabel: log.eventDescription || "Match event",
      eventCode: log.eventCode || "",
    });
  }, []);

  const isBlockPossessionLog = (log) => {
    if (!log) return false;
    const code = `${log.eventCode || ""}`.toLowerCase();
    if (code === MATCH_LOG_EVENT_CODES.BLOCK || code.includes("block")) return true;
    const desc = `${log.eventDescription || ""}`.toLowerCase();
    return desc.includes("block");
  };

  const openPossessionEditModal = useCallback((log, ref) => {
    const isBlockLog = isBlockPossessionLog(log);
    // The event is shown against the team it was logged against, for both block
    // and throwaway. Editing changes the player only, never the team.
    const loggedTeam = log?.team || null;
    setPendingPossessionTeam(loggedTeam);
    setPossessionPreviewTeam(loggedTeam);
    setPossessionResult(isBlockLog ? "block" : "throwaway");
    setPossessionActorId(log?.scorerId || "");
    setPossessionModalOpen(true);
    setPossessionEditRef(ref);
  }, []);

  const closeSimpleEventModal = () => {
    setSimpleEventEditState({
      open: false,
      logRef: null,
      teamKey: "",
      eventLabel: "",
      eventCode: "",
    });
  };

  const handleSimpleEventSubmit = async (event) => {
    event.preventDefault();
    if (simpleEventEditState.logRef === null) return;
    await handleUpdateLog(simpleEventEditState.logRef, {
      teamKey: simpleEventEditState.teamKey || null,
    });
    closeSimpleEventModal();
  };

  const handleSimpleEventDelete = async () => {
    if (simpleEventEditState.logRef === null) return;
    await handleDeleteLog(simpleEventEditState.logRef);
    closeSimpleEventModal();
  };

  const openPossessionDeleteModal = () => {
    if (possessionEditRef === null) return;
    setPossessionDeleteModalOpen(true);
  };

  const closePossessionDeleteModal = () => {
    setPossessionDeleteModalOpen(false);
  };

  const handlePossessionDelete = async () => {
    if (possessionEditRef === null) return;
    await handleDeleteLog(possessionEditRef);
    setPossessionDeleteModalOpen(false);
    resetPossessionModalState();
  };

  const confirmEndMatch = async () => {
    setEndMatchBusy(true);
    try {
      await handleEndMatchNavigation();
    } finally {
      setEndMatchBusy(false);
      setEndMatchModalOpen(false);
    }
  };

  const discussionRunning =
    secondaryRunning && secondaryKind === SECONDARY_TIMER_KINDS.DISCUSSION;

  const handleStartDiscussionTimer = () => {
    cancelSecondaryHoldReset();
    if (secondaryResetTriggeredRef?.current) {
      secondaryResetTriggeredRef.current = false;
      return;
    }
    // Toggling off a running discussion is decided by the timer's kind, not by
    // comparing its label text.
    if (discussionRunning) {
      commitSecondaryTimerState(0, false);
      setSecondaryTotalSeconds(0);
      setSecondaryLabel("Discussion");
      setSecondaryKind(SECONDARY_TIMER_KINDS.DISCUSSION);
      setSecondaryFlashActive(false);
      setSecondaryFlashPulse(false);
      return;
    }
    const duration = rules.discussionSeconds || DEFAULT_DISCUSSION_SECONDS;
    commitSecondaryTimerState(duration, true);
    setSecondaryTotalSeconds(duration);
    setSecondaryLabel("Discussion");
    setSecondaryKind(SECONDARY_TIMER_KINDS.DISCUSSION);
    setSecondaryFlashActive(false);
    setSecondaryFlashPulse(false);
  };


  return (
    <ScorekeeperShell
      // No side padding at any width: the cards run to the screen's edges, so
      // the console gets the whole width (.sc-shell pads 0.75rem–10%).
      style={{ paddingLeft: 0, paddingRight: 0, paddingTop: 0 }}
    >
      <main className="sk-console pb-2">
        {consoleReady ? (
          <section className="space-y-2">
            <div className="rounded-xl border border-emerald-900/15 bg-white/90 p-1.5 w-full">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="flex flex-wrap items-center gap-2 text-2xl font-semibold text-slate-900">
                    <span>{safeTeamAName}</span>
                    <span className="text-base text-slate-400">vs</span>
                    <span>{safeTeamBName}</span>
                  </h2>
                  <p className="text-sm text-slate-600">
                    {kickoffLabel} - {venueName || "Venue TBD"} - {statusLabel}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                {scrimmage && (
                  <Link
                    to={scrimmage.exitPath || "/"}
                    className="inline-flex h-9 items-center justify-center rounded-full border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-100"
                  >
                    Exit
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => setSetupModalOpen(true)}
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-600 transition hover:bg-slate-100"
                  aria-label="Open setup"
                  title="Setup"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-5 w-5"
                    aria-hidden="true"
                  >
                    <path d="M12 15.5A3.5 3.5 0 1 0 12 8a3.5 3.5 0 0 0 0 7.5Z" />
                    <path d="M19.4 15a1.8 1.8 0 0 0 .36 1.98l.03.03a2.16 2.16 0 0 1-3.05 3.05l-.03-.03a1.8 1.8 0 0 0-1.98-.36 1.8 1.8 0 0 0-1.09 1.65V21a2.16 2.16 0 0 1-4.32 0v-.05a1.8 1.8 0 0 0-1.09-1.65 1.8 1.8 0 0 0-1.98.36l-.03.03a2.16 2.16 0 1 1-3.05-3.05l.03-.03A1.8 1.8 0 0 0 3.6 15a1.8 1.8 0 0 0-1.65-1.09H1.9a2.16 2.16 0 0 1 0-4.32h.05A1.8 1.8 0 0 0 3.6 8.5a1.8 1.8 0 0 0-.36-1.98l-.03-.03a2.16 2.16 0 1 1 3.05-3.05l.03.03a1.8 1.8 0 0 0 1.98.36h.01a1.8 1.8 0 0 0 1.08-1.65V2.16a2.16 2.16 0 0 1 4.32 0v.05a1.8 1.8 0 0 0 1.09 1.65 1.8 1.8 0 0 0 1.98-.36l.03-.03a2.16 2.16 0 1 1 3.05 3.05l-.03.03a1.8 1.8 0 0 0-.36 1.98v.01a1.8 1.8 0 0 0 1.65 1.08h.05a2.16 2.16 0 0 1 0 4.32h-.05A1.8 1.8 0 0 0 19.4 15Z" />
                  </svg>
                </button>
                </div>
              </div>
            </div>

            <ScorekeeperRoleBar scoring={scoring} part="others" />

            <div
              className={`grid gap-2 ${
                isDesktop
                  ? "grid-cols-[minmax(17rem,21rem)_minmax(0,1fr)_minmax(0,1fr)_minmax(17rem,21rem)] items-start"
                  : "xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]"
              }`}
            >
              {isDesktop && (
                <DesktopRosterPanel
                  teamName={safeTeamAName}
                  players={sortedRosters.teamA}
                  stats={matchPlayerStats}
                  loading={rostersLoading}
                  error={rostersError}
                />
              )}
              <div className="space-y-2">

            {/* One card for the live controls: timers, possession and scoring.
                The match log is the next card. A secondary scorekeeper cannot
                add entries, so they see only the two timers, the messages and
                the score line (with the gender line): every control is hidden. */}
            <div className="space-y-2 rounded-xl border border-[#0f5132]/40 bg-white p-1.5">
            <div className="space-y-2">
              {/* The two timers meet in the middle: no gap and no rounding
                  there, only a thin black line. */}
              <div className="grid grid-cols-2">
                <div
                  className={`min-w-0 rounded-l-xl rounded-r-none border border-r-0 border-slate-200 p-1.5 text-center text-slate-800 transition-colors [container-type:inline-size] ${primaryTimerBg}`}
                >
                  <p
                    className={`overflow-hidden whitespace-nowrap text-[min(5.5rem,32cqw)] font-semibold leading-none tabular-nums ${
                      primaryOvertime ? "text-[#b91c1c]" : "text-slate-900"
                    }`}
                  >
                    {primaryClockDisplay}
                  </p>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                    {timerLabel || "Game time"}
                  </p>
                </div>
                <div
                  className={`min-w-0 rounded-r-xl rounded-l-none border border-slate-200 border-l-black p-1.5 text-center text-slate-800 transition-colors [container-type:inline-size] ${secondaryTimerBg}`}
                >
                  <p className="overflow-hidden whitespace-nowrap text-[min(4.5rem,30cqw)] font-semibold leading-none text-slate-900 tabular-nums">
                    {formattedSecondaryClock}
                  </p>
                  <div className="mt-1 flex items-center justify-center text-slate-700">
                    <SecondaryTimerDescription
                      kind={secondaryKind}
                      label={secondaryLabel}
                      rules={rules}
                      running={secondaryRunning}
                      elapsedSeconds={secondaryElapsedSeconds}
                    />
                  </div>
                  <SecondaryTimerProgressBar
                    anchorRef={secondaryTimerAnchorRef}
                    totalSeconds={secondaryTotalSeconds}
                    running={secondaryRunning}
                    tone={secondaryTone}
                  />
                </div>
              </div>
              {!isSecondaryScorekeeper && (
              <div className="grid grid-cols-2">
                <button
                  type="button"
                  onClick={() => setTimeModalOpen(true)}
                  disabled={!matchStarted}
                  className={`inline-flex items-center justify-center rounded-l-full rounded-r-none px-4 py-2 text-sm font-semibold transition ${
                    matchStarted ? "bg-[#1e3a8a] text-white hover:bg-[#162e6a]" : "bg-slate-200 text-slate-600"
                  }`}
                  aria-label="Additional time options"
                  title="Additional time options"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-5 w-5"
                    aria-hidden="true"
                  >
                    <path d="M10 2h4" />
                    <path d="M12 14v-4" />
                    <path d="M15.5 4.5 17 3" />
                    <circle cx="12" cy="14" r="8" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={handleStartDiscussionTimer}
                  onMouseDown={startSecondaryHoldReset}
                  onMouseUp={cancelSecondaryHoldReset}
                  onMouseLeave={cancelSecondaryHoldReset}
                  onTouchStart={startSecondaryHoldReset}
                  onTouchEnd={cancelSecondaryHoldReset}
                  onTouchCancel={cancelSecondaryHoldReset}
                  className="rounded-r-md rounded-l-none border-l border-black bg-[#dc2626] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#b91c1c]"
                >
                  {discussionRunning ? "Stop discussion" : "Discussion"}
                </button>
              </div>
              )}
            </div>

            {matchBanners.map((banner) => (
              <div
                key={banner.tone}
                className={`space-y-1 rounded-2xl border px-3 py-2 text-sm font-semibold ${
                  banner.tone === "alert"
                    ? "border-red-500 bg-red-200 text-red-900 shadow-[0_0_0_1px_rgba(239,68,68,0.15)]"
                    : "border-[#0f5132] bg-[#d1fae5] text-[#0f5132] shadow-[0_0_0_1px_rgba(15,81,50,0.15)]"
                }`}
              >
                {banner.messages.map((message) => (
                  <p key={`${message.event}:${message.text}`}>
                    <span className="font-extrabold uppercase">{message.event}</span> — {message.text}
                  </p>
                ))}
              </div>
            ))}

            {/* Possession pad, turnover and block. Formats that do not track
                possession hide the whole group — the state behind it stays
                mounted (halftime still flips possession internally, without
                logging a turnover), so only the operator surface disappears. */}
            {matchStarted && capabilities.possession && !isSecondaryScorekeeper && (
              <div className="w-full border-t border-slate-200 pt-2">
                <div className="space-y-2">
                  <div
                    ref={possessionPadRef}
                    role="group"
                    aria-label="Select possession team"
                    className="relative flex w-full items-stretch rounded-2xl bg-[#b1b1b1] p-1 text-base font-semibold"
                    style={{ touchAction: "pan-y" }}
                    onPointerDown={handlePossessionPadPointerDown}
                    onPointerMove={handlePossessionPadPointerMove}
                    onPointerUp={handlePossessionPadPointerUp}
                    onPointerLeave={handlePossessionPadPointerLeave}
                    onPointerCancel={handlePossessionPadPointerCancel}
                  >
                    {/* Thin grey dividers either side of the middle section,
                        the same height as the green slider. */}
                    <span className="pointer-events-none absolute bottom-1 left-[40%] top-1 z-10 w-px bg-slate-500" aria-hidden="true" />
                    <span className="pointer-events-none absolute bottom-1 left-[60%] top-1 z-10 w-px bg-slate-500" aria-hidden="true" />
                    {currentPossessionTeam && (
                      <div
                        className="pointer-events-none absolute bottom-1 top-1 w-[calc(40%-8px)] rounded-xl bg-[#0f5132] transition-[left] duration-300 ease-in-out"
                        // 4px short of its section's edges on every side, the
                        // same as the channel's top and bottom.
                        style={{ left: currentPossessionTeam === "B" ? "calc(60% + 4px)" : "4px" }}
                        aria-hidden="true"
                      />
                    )}
                    <button
                      type="button"
                      className={`relative z-10 basis-2/5 rounded-2xl px-3 py-3 text-center transition-colors duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb] ${
                        currentPossessionTeam === "A" ? "text-white" : "text-slate-700"
                      }`}
                      aria-pressed={possessionTeam === "A"}
                      tabIndex={-1}
                    >
                      {displayTeamAShort}
                    </button>
                    {/* Size containment: the middle never sets the slider's height (the
                        team buttons do), and the arrow and word scale to fill
                        the space it has. */}
                    <span className="relative z-10 flex basis-1/5 select-none flex-col items-center justify-center overflow-hidden text-center font-semibold text-slate-600 [container-type:size]">
                      {/* The arrow fills the space the word leaves; the word
                          keeps its own fixed size. */}
                      <span className="flex min-h-0 w-full flex-1 items-center justify-center [container-type:size]" aria-hidden="true">
                        <span className="text-[min(120cqh,90cqw)] leading-none">⇄</span>
                      </span>
                      <span className="mt-1 text-xs leading-none">Possession</span>
                    </span>
                    <button
                      type="button"
                      className={`relative z-10 basis-2/5 rounded-2xl px-3 py-3 text-center transition-colors duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb] ${
                        currentPossessionTeam === "B" ? "text-white" : "text-slate-700"
                      }`}
                      aria-pressed={possessionTeam === "B"}
                      tabIndex={-1}
                    >
                      {displayTeamBShort}
                    </button>
                  </div>
                  <p className="text-center text-base font-semibold text-slate-900">
                    {possessionLeader === "Contested"
                      ? "Contested: tap the team that has the disc"
                      : `${possessionLeader} control`}
                  </p>
                </div>
              </div>
            )}

            {(consoleError || previewBannerGallery) && (
              <p className="rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {consoleError || "Preview: an example error message (for instance, an entry that could not be saved)."}
              </p>
            )}

            <div className="space-y-2 border-t border-slate-200 pt-2">
              <div className="space-y-2">
                {isSecondaryScorekeeper ? (
                  // The score line alone: the teams are named here because the
                  // add score buttons that name them are hidden.
                  <div className="flex flex-col items-center gap-1 py-1">
                    {!isRuleB && nextAbbaDescriptor ? (
                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#0f5132] text-[1.375rem] font-extrabold leading-none tracking-tighter text-white">
                        {nextAbbaDescriptor}
                      </span>
                    ) : null}
                    <p className="text-3xl font-semibold tabular-nums text-[#0f5132]">
                      {displayTeamAShort} {score.a} - {score.b} {displayTeamBShort}
                    </p>
                  </div>
                ) : !matchStarted ? (
                  <>
                    {!isStartMatchReady && (
                      <p
                        role="alert"
                        className="rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900"
                      >
                        Match needs to be initialised in the Setup panel
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={handleStartMatch}
                      disabled={!isStartMatchReady}
                      className={`w-full rounded-full px-3 py-2 text-sm font-semibold transition ${
                        isStartMatchReady
                          ? "bg-[#0f5132] text-white hover:bg-[#0a3b24]"
                          : "bg-slate-300 text-slate-600"
                      } disabled:cursor-not-allowed`}
                    >
                      Start match
                    </button>
                  </>
                ) : (
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openScoreModal("A")}
                        className="w-full rounded-full bg-[#0f5132] px-3 py-2 text-center text-base font-semibold text-white transition hover:bg-[#0a3b24]"
                      >
                        Score {displayTeamAShort}
                      </button>
                      <div className="px-1 text-center text-xs font-semibold uppercase tracking-wide text-[#0f5132]/80">
                        {isRuleB ? (
                          <div
                            role="group"
                            aria-label="Gender line for this point"
                            className="mx-auto flex w-fit justify-center gap-1 rounded-full border-2 border-[#0f5132] p-0.5"
                          >
                            {["M", "F"].map((line) => {
                              const selected = pendingGenderLine === line;
                              return (
                                <button
                                  key={line}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => setPendingGenderLine(selected ? null : line)}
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
                        ) : null}
                        {isRuleB ? null : nextAbbaDescriptor ? (
                          <div className="flex justify-center">
                            <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#0f5132] text-[1.375rem] font-extrabold leading-none tracking-tighter text-white">
                              {nextAbbaDescriptor}
                            </span>
                          </div>
                        ) : null}
                        {/* Each score keeps room for two digits, so the line does
                            not shift when a team reaches 10. */}
                        <p className="whitespace-nowrap text-2xl font-semibold tabular-nums text-[#0f5132]">
                          <span className="inline-block w-[2ch] text-right">{score.a}</span> -{" "}
                          <span className="inline-block w-[2ch] text-left">{score.b}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openScoreModal("B")}
                        className="w-full rounded-full bg-[#0f5132] px-3 py-2 text-center text-base font-semibold text-white transition hover:bg-[#0a3b24]"
                      >
                        Score {displayTeamBShort}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
            </div>
            {isDesktop && (
              <PointSummaryPanel
                points={pointSummary}
                teamAShort={displayTeamAShort}
                teamBShort={displayTeamBShort}
              />
            )}
          </div>

          <div className="space-y-2">
            {/* Between the score and the log (on PC: above the log). */}
            <ScorekeeperRoleBar scoring={scoring} part="notPrimary" />
            <div className="space-y-2 rounded-xl border border-[#0f5132]/40 bg-white p-1.5">
              {matchEventsError && (
                <p className="text-xs text-rose-600">{matchEventsError}</p>
              )}
              <div className="space-y-1.5">
                {logsLoading ? (
                  <div className="rounded-2xl border border-dashed border-[#0f5132]/30 px-3 py-2 text-center text-xs text-slate-500">
                    Syncing logs...
                  </div>
                ) : logs.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[#0f5132]/30 px-3 py-2 text-center text-xs text-slate-500">
                    No match events captured yet. Use the buttons above to log an event.
                  </div>
                ) : (
                  dedupedLogs.map((log) => {
                    const chronologicalIndex = chronologicalIndexById.get(log.id) ?? -1;
                    const logRef = log.id ?? log.optimisticId ?? null;
                    return renderMatchEventCard(log, { chronologicalIndex, logRef });
                  })
                )}
                {!isSecondaryScorekeeper && (
                  <button
                    type="button"
                    onClick={() => setEndMatchModalOpen(true)}
                    disabled={!canEndMatch}
                    className="sc-button-danger block w-full rounded-full px-4 py-3 text-center text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {scrimmage
                      ? "End scrimmage"
                      : capabilities.spiritScores
                        ? "End match and proceed to spirit scores"
                        : "End match"}
                  </button>
                )}
                {pendingEntries.length > 0 && (
                  <PendingSyncPanel pendingEntries={pendingEntries} online={online} />
                )}
              </div>
            </div>
          </div>
          {isDesktop && (
            <DesktopRosterPanel
              teamName={safeTeamBName}
              players={sortedRosters.teamB}
              stats={matchPlayerStats}
              loading={rostersLoading}
              error={rostersError}
            />
          )}
        </div>

            {!isDesktop && (
            <details
              open={rostersOpen}
              onToggle={(event) => setRostersOpen(event.currentTarget.open)}
              className="group rounded-xl border border-[#0f5132]/30 bg-white p-2 text-[#0f5132]"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-2 py-1 text-sm font-semibold marker:hidden">
                <span>Team rosters</span>
                <span className="text-lg leading-none transition group-open:rotate-180" aria-hidden="true">
                  v
                </span>
              </summary>
              <div className="mt-2 space-y-2">
                {rostersError && (
                  <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                    {rostersError}
                  </p>
                )}
                {/* Compact: each team's players in two columns, as on the
                    captain page: captain, spirit captain, then the rest, each
                    alphabetical, "Name #7". A long name wraps and its row
                    grows, the cell beside it with it. */}
                <div className="grid gap-3 border-t border-[#0f5132]/20 pt-2 md:grid-cols-2 md:gap-6">
                  <div className="w-full space-y-1">
                    <h3 className="text-center text-base font-semibold text-[#0f5132]">
                      {safeTeamAName} Players
                    </h3>
                    <div className="grid grid-cols-2 gap-x-3 text-sm text-[#0f5132]">
                      {rostersLoading ? (
                        <p className="col-span-2 text-xs">Loading roster...</p>
                      ) : sortedRosters.teamA.length === 0 ? (
                        <p className="col-span-2 text-xs text-slate-500">No players assigned.</p>
                      ) : (
                        [...sortedRosters.teamA].sort(comparePlayersCaptainFirst).map((player) => (
                          <RosterPanelRow key={player.id} player={player} />
                        ))
                      )}
                    </div>
                  </div>
                  <div className="w-full space-y-1">
                    <h3 className="text-center text-base font-semibold text-[#0f5132]">
                      {safeTeamBName} Players
                    </h3>
                    <div className="grid grid-cols-2 gap-x-3 text-sm text-[#0f5132]">
                      {rostersLoading ? (
                        <p className="col-span-2 text-xs">Loading roster...</p>
                      ) : sortedRosters.teamB.length === 0 ? (
                        <p className="col-span-2 text-xs text-slate-500">No players assigned.</p>
                      ) : (
                        [...sortedRosters.teamB].sort(comparePlayersCaptainFirst).map((player) => (
                          <RosterPanelRow key={player.id} player={player} />
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </details>
            )}

          </section>
        ) : consoleOpening ? (
          <section className="rounded-xl border border-slate-200 bg-white p-6 text-center">
            <p className="text-sm font-semibold text-[#0f5132]">Opening console...</p>
            <p className="mt-1 text-xs text-slate-500">Loading the match, rosters and log.</p>
          </section>
        ) : (
          /* The menu is the landing page now. Reaching the console without a
             match means setup is open over this, or the operator dismissed it —
             so this is a backdrop with one way back, not a second menu. */
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-6 text-center">
            <p className="text-sm font-semibold text-[#0f5132]">
              {initialising ? "Initialising..." : "No match set up yet"}
            </p>
            {consoleError ? (
              <p className="text-sm text-rose-600">{consoleError}</p>
            ) : (
              <p className="text-xs text-slate-500">
                {format.name} — {format.tagline.toLowerCase()}.
              </p>
            )}
            <button
              type="button"
              onClick={() => setSetupModalOpen(true)}
              disabled={initialising}
              className="inline-flex h-12 w-full items-center justify-center rounded-full bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-60"
            >
              Match setup
            </button>
            <Link
              to={scrimmage ? scrimmage.exitPath || "/" : MODULAR_SCOREKEEPER_MENU_PATH}
              className="inline-flex h-12 w-full items-center justify-center rounded-full border border-[#0f5132]/40 px-4 text-sm font-semibold text-[#0f5132] transition hover:bg-[#ecfdf3]"
            >
              {scrimmage ? "Exit" : "Back to score keeper menu"}
            </Link>
      </section>
      )}
    </main>

      <ScorekeeperPopups
        resume={{
          candidate: resumeCandidate,
          handled: resumeHandled,
          busy: resumeBusy,
          error: resumeError,
          onResume: handleResumeSession,
          onDiscard: handleDiscardResume,
        }}
        setup={{
          open: setupModalOpen,
          title: scrimmage ? "Scrimmage setup" : format.setupModalTitle,
          format: format.key,
          onClose: () => setSetupModalOpen(false),
          // The menu is the landing page now, so "back" is a navigation, not a
          // search-param flip onto a second in-page menu.
          onBack: scrimmage
            ? null
            : () => {
                setSetupModalOpen(false);
                navigate(MODULAR_SCOREKEEPER_MENU_PATH);
              },
          scrimmageFields: scrimmage?.renderSetupFields
            ? scrimmage.renderSetupFields({ rules, setRules: actions.setRulesWithCouplings })
            : null,
          submitLabel: scrimmage ? (consoleReady ? "Confirm and continue" : "Confirm setup") : null,
          scoringNotice: data.setupScoringNotice,
          showAdminLink: !scrimmage,
          onSubmit: async (event) => {
            if (scrimmage) {
              scrimmage.beforeSetupSubmit?.();
              if (consoleReady) {
                // A scrimmage already under way: keep its log, take the new
                // details (rules, teams, rosters) and carry on.
                event?.preventDefault?.();
                if (actions.handleSaveSettings()) setSettingsSavedAt(Date.now());
                const fresh = await scrimmage.backend.getMatchById(activeMatch?.id);
                if (fresh) setActiveMatch(fresh);
                setSetupModalOpen(false);
                return;
              }
            }
            // Persist the rules for this match first so initialise runs against saved settings.
            if (actions.handleSaveSettings()) {
              setSettingsSavedAt(Date.now());
            }
            await handleInitialiseMatch(event);
            // Setup succeeded -> normalise the URL so the console shows.
            if (!scrimmage) goToConsole();
          },
          onResetSettings: () => {
            actions.handleResetSettings();
            setSettingsSavedAt(null);
          },
          settingsSavedAt,
          events,
          eventsLoading,
          eventsError,
          selectedEventId,
          onSelectEvent: setSelectedEventId,
          onSelectMatch: setSelectedMatchId,
          matches,
          matchesLoading,
          matchesError,
          selectedMatchId,
          // The setup Refresh button: fresh event and match lists from the
          // server (each falls back to the cache when there is no signal).
          onRefreshMatches: () => {
            void loadEvents({ forceRefresh: true });
            return loadMatches(undefined, { forceRefresh: true });
          },
          rules,
          // Flags the edit so event defaults can't quietly reclaim it
          // mid-session, and applies the format's rule couplings — the modal
          // edits fields directly rather than going through handleRuleChange.
          setRules: actions.setRulesWithCouplings,
          setupForm,
          setSetupForm,
          teamAId,
          teamBId,
          displayTeamA,
          displayTeamB,
          isAbbaEnabled,
          initialising,
          selectedMatch,
          // The setup modal gates its own submit on the form being filled in,
          // not on the match already being initialised.
          isStartMatchReady: isSetupFormComplete,
          error: consoleError,
        }}
        possession={{
          open: possessionModalOpen,
          onClose: resetPossessionModalState,
          pendingTeam: pendingPossessionTeam,
          displayTeamA,
          displayTeamB,
          result: possessionResult,
          onResultChange: setPossessionResult,
          // A format without block tracking gets the incompletion-only form
          // rather than an option that logs an event it does not support.
          allowBlock: capabilities.block,
          activeActorOptions,
          actorId: possessionActorId,
          onActorSelect: handlePossessionActorSelect,
          renderPlayerGridLabel,
          editRef: possessionEditRef,
          onOpenDelete: openPossessionDeleteModal,
        }}
        possessionDelete={{
          open: possessionDeleteModalOpen,
          onClose: closePossessionDeleteModal,
          onDelete: handlePossessionDelete,
        }}
        endMatch={{
          open: endMatchModalOpen,
          busy: endMatchBusy,
          onClose: () => setEndMatchModalOpen(false),
          onConfirm: confirmEndMatch,
          spiritScores: capabilities.spiritScores,
          onOpenReport: scrimmage
            ? () => {
                setEndMatchModalOpen(false);
                scrimmage.onOpenReport?.();
              }
            : null,
        }}
        time={{
          open: timeModalOpen,
          onClose: () => setTimeModalOpen(false),
          stoppageActive,
          halftimeBreakActive,
          halftimeDisabled: halftimeButtonDisabled,
          halftimeTypeLabel,
          // Shows that the break was started manually (it still ends on time).
          halftimeManualClosureRequired: halftimeTriggerType === "manual",
          onHalfTime: handleHalfTimeTrigger,
          onForceEndHalftime: handleForceEndHalftime,
          onTimeout: handleTimeoutTrigger,
          remainingTimeouts,
          displayTeamA,
          displayTeamB,
          displayTeamAShort,
          displayTeamBShort,
          halfRemainingLabel,
          onGameStoppage: handleGameStoppage,
          timerRunning,
          onToggleTimer: handleToggleTimer,
        }}
        score={{
          state: scoreModalState,
          onClose: closeScoreModal,
          onSubmit: handleScoreModalSubmit,
          onDelete: handleDeleteLog,
          isFormValid: isScoreFormValid,
          scorerAssistClash,
          form: scoreForm,
          setForm: setScoreForm,
          rosterOptions: rosterOptionsForModal,
          renderPlayerGridLabel,
          displayTeamA,
          displayTeamB,
          isRuleB,
          genderLine: pendingGenderLine,
          setGenderLine: setPendingGenderLine,
        }}
        simpleEvent={{
          state: simpleEventEditState,
          setState: setSimpleEventEditState,
          onClose: closeSimpleEventModal,
          onSubmit: handleSimpleEventSubmit,
          onDelete: handleSimpleEventDelete,
          displayTeamA,
          displayTeamB,
        }}
      />
    </ScorekeeperShell>
  );
}

function RosterPanelRow({ player }) {
  const tags = [];
  if (player?.is_captain) tags.push({ label: "C", title: "Captain" });
  if (player?.is_spirit_captain) tags.push({ label: "SC", title: "Spirit captain" });
  return (
    <p className="min-w-0 break-words border-b border-[#0f5132]/10 py-0.5">
      {tags.map((tag) => (
        <span
          key={tag.label}
          title={tag.title}
          className="mr-1 inline-flex items-center rounded-full bg-[#0f5132] px-1.5 align-middle text-xs font-semibold uppercase leading-[1.35] tracking-wide text-white"
        >
          {tag.label}
        </span>
      ))}
      {formatPlayerLabel(player)}
    </p>
  );
}

function PendingSyncPanel({ pendingEntries, online }) {
  const [expanded, setExpanded] = useState(false);
  const count = pendingEntries.length;
  const eventCodeCounts = pendingEntries.reduce((acc, entry) => {
    const code = entry?.payload?.eventCode || entry?.eventCode || "event";
    acc[code] = (acc[code] || 0) + 1;
    return acc;
  }, {});
  const summary = Object.entries(eventCodeCounts)
    .map(([code, n]) => `${n} ${code.toLowerCase().replace(/_/g, " ")}`)
    .join(", ");

  return (
    <div className="rounded-2xl border border-[#0f5132]/30 bg-white/90 p-2 text-sm text-[#0f5132]">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-base font-semibold text-[#0f5132]">
          Pending sync ({count})
        </h4>
        <span className="rounded-full border border-[#0f5132]/30 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-[#0f5132]">
          {online ? "Online" : "Offline"}
        </span>
      </div>
      <p className="mt-1 text-xs text-[#0f5132]/80">
        {summary || `${count} event${count !== 1 ? "s" : ""}`} queued — will send automatically when online.
      </p>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="mt-2 text-xs font-semibold text-[#0f5132] underline underline-offset-2 transition hover:text-[#083b24]"
      >
        {expanded ? "Hide details" : "Show details"}
      </button>
      {expanded && (
        <pre className="mt-2 max-h-48 overflow-y-auto rounded-xl bg-[#ecfdf3] p-3 text-xs text-[#0f5132]">
          {JSON.stringify(pendingEntries, null, 2)}
        </pre>
      )}
    </div>
  );
}

function SecondaryTimerProgressBar({ anchorRef, totalSeconds, running, tone }) {
  const [pct, setPct] = useState(1);
  const rafRef = useRef(null);

  useEffect(() => {
    if (!running || !totalSeconds || totalSeconds <= 0) return undefined;
    const tick = () => {
      const anchor = anchorRef?.current;
      if (anchor?.anchorTimestamp) {
        const elapsedSec = (Date.now() - anchor.anchorTimestamp) / 1000;
        const remaining = Math.max(0, (anchor.baseSeconds ?? totalSeconds) - elapsedSec);
        setPct(Math.max(0, Math.min(1, remaining / totalSeconds)));
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [running, totalSeconds, anchorRef]);

  if (!running || !totalSeconds || totalSeconds <= 0) return null;

  // Same tone the panel background reads, so the bar and the panel escalate
  // together instead of each applying its own second thresholds.
  const barColor =
    tone === PHASE_TONES.URGENT
      ? "bg-[#ef4444]"
      : tone === PHASE_TONES.WARNING
        ? "bg-[#f59e0b]"
        : "bg-[#16a34a]";

  return (
    <div className="mt-2 h-3 w-full overflow-hidden rounded-full bg-slate-300 ring-2 ring-slate-500">
      <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct * 100}%` }} />
    </div>
  );
}

function SecondaryTimerDescription({ kind, label, rules, running, elapsedSeconds }) {
  const title = running ? getSecondaryTimerTitle(kind) : null;
  const activePhase = running ? getActiveSecondaryTimerPhase(kind, rules, elapsedSeconds) : null;

  // A kind with no configured phases (or an idle timer) falls back to the plain
  // label, which is all there is to say about it.
  if (!title) {
    return (
      <span className="text-xs font-semibold uppercase tracking-wide">
        {label || "Inter point"}
      </span>
    );
  }

  return (
    <div className="w-full text-center text-xs font-semibold leading-tight">
      <p className="text-center text-slate-900">{title}</p>
      {activePhase && <p>{activePhase.text}</p>}
    </div>
  );
}
