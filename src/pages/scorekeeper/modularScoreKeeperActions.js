import { useRef } from "react";
import { useNavigate } from "react-router-dom";
import { describeError } from "../../utils/errorMessages";
import {
  MATCH_STATUS,
  getInitialisedStatusFor,
  isConcludedStatus,
} from "../../constants/statusCodes";
import {
  MATCH_LOG_EVENT_CODES,
  createMatchLogOptimisticId,
} from "../../services/matchLogService";
import { SECONDARY_TIMER_KINDS } from "./secondaryTimerPhases";
import {
  findHalftimeSetOffByScore,
  isLatestEntry,
  isScoringCode,
  ruleBLineOfEntry,
} from "./matchLogReplay";
import {
  DEFAULT_DURATION,
  DEFAULT_SECONDARY_LABEL,
  DEFAULT_TIMEOUT_SECONDS,
  DEFAULT_INTERPOINT_SECONDS,
  HALFTIME_SCORE_THRESHOLD,
  CALAHAN_ASSIST_VALUE,
  SCORE_NA_PLAYER_VALUE,
  MODULAR_SCOREKEEPER_MENU_PATH,
} from "./scorekeeperConstants";

export function useScoreKeeperActions(controller) {
  const navigate = useNavigate();
  // Where writes go: the database, or this device for a scrimmage
  // (scorekeeperBackend.js).
  const backend = controller.backend;
  const DB_WRITES_DISABLED = false;
  const scoreSubmitInFlightRef = useRef(false);
  const submittedScoreKeysRef = useRef(new Set());

  // Log references are identities (server id / optimistic id), never positions.
  // `logs` is insertion-ordered while the UI renders newest-first, so a positional
  // index from the view would resolve to the wrong entry.
  function resolveLogRef(ref) {
    const logs = Array.isArray(controller.logs) ? controller.logs : [];
    if (ref === null || ref === undefined) return { log: null, index: -1 };
    // The shared event cards fall back to a positional `editIndex` for the legacy
    // consoles. This console always passes an identity, so a number here is that
    // fallback leaking through — resolving it as an id would match whichever entry
    // happens to carry that value and edit or delete the wrong point.
    if (typeof ref === "number") {
      if (import.meta.env?.DEV) {
        console.error(
          "[ScoreKeeper] Log reference arrived as a position, not an identity. Refusing to resolve it.",
          ref,
        );
      }
      return { log: null, index: -1 };
    }
    const key = typeof ref === "object" ? ref.id ?? ref.optimisticId ?? null : ref;
    if (key === null || key === undefined) return { log: null, index: -1 };
    const index = logs.findIndex(
      (entry) => entry && (entry.id === key || (entry.optimisticId && entry.optimisticId === key))
    );
    return { log: index >= 0 ? logs[index] : null, index };
  }

  function cancelSecondaryHoldReset() {
    if (controller.secondaryResetRef.current) {
      clearTimeout(controller.secondaryResetRef.current);
      controller.secondaryResetRef.current = null;
    }
  }

  function startSecondaryHoldReset() {
    cancelSecondaryHoldReset();
    controller.secondaryResetRef.current = setTimeout(() => {
      handleSecondaryReset();
      controller.secondaryResetTriggeredRef.current = true;
    }, 3000);
  }

  // A secondary scorekeeper corrects entries but does not add or delete them
  // (useMatchScoringRole). The controls are locked as well; this is the guard
  // behind them. True when refused.
  function refuseIfSecondary(what) {
    if (controller.scoring?.canAddEntries !== false) return false;
    const primary = controller.scoring?.primaryName || "another scorekeeper";
    controller.setConsoleError(
      `Only the primary scorekeeper (${primary}) can ${what}. Take over scoring to do it yourself.`
    );
    return true;
  }

  async function handleInitialiseMatch(event) {
    event.preventDefault();
    if (!controller.selectedMatch) return;
    if (!controller.userId) {
      controller.setConsoleError("You must be signed in to initialise a match.");
      return;
    }
    const isMixedDivision = (controller.rules.division || "").toLowerCase() === "mixed";
    const isAbbaEnabled = isMixedDivision;
    if (!controller.setupForm.startingTeamId) {
      controller.setConsoleError("Select a pulling team before initialising the match.");
      return;
    }
    if (isAbbaEnabled && !["male", "female", "rule_b"].includes(controller.setupForm.abbaPattern)) {
      controller.setConsoleError("Select a gender line rule before initialising the match.");
      return;
    }
    const normalizedStatus = (controller.selectedMatch.status || "").toLowerCase();
    if (isConcludedStatus(normalizedStatus)) {
      controller.setConsoleError("This match is finished and cannot be initialised.");
      return;
    }

    controller.setInitialising(true);
    controller.setConsoleError(null);
    try {
      // Promote from any not-yet-started status. Echoing the raw value back
      // left `postponed` (an openable status) unchanged, so the match stayed
      // postponed everywhere downstream, and re-wrote a legacy capitalised
      // `Initialized` verbatim, which fails the match_status FK.
      const nextStatus = getInitialisedStatusFor(normalizedStatus);
      // Open the match for scoring first: the first person to open it becomes
      // its primary scorekeeper. When someone else already is, their set-up
      // stands and they stay primary, so only the status is sent (the database
      // would keep their set-up anyway, except for staff, who must not take
      // the match over by opening it). Null (no scorekeeper rules in the
      // database, or offline) keeps the old behaviour.
      const scoringJoin = await controller.scoring?.join?.(controller.selectedMatch.id);
      const ownedByOther = Boolean(
        scoringJoin?.supported &&
          scoringJoin.primaryId &&
          scoringJoin.primaryId !== controller.userId
      );
      const payload = ownedByOther
        ? { status: nextStatus }
        : {
            start_time: controller.setupForm.startTime
              ? new Date(controller.setupForm.startTime).toISOString()
              : new Date().toISOString(),
            starting_team_id: controller.setupForm.startingTeamId,
            abba_pattern: isAbbaEnabled ? controller.setupForm.abbaPattern : "none",
            status: nextStatus,
            scorekeeper: controller.userId,
          };

      const updated = await backend.initialiseMatch(controller.selectedMatch.id, payload);

      // Capture the configured rules as this match's override so they survive
      // reloads instead of being re-derived from the event defaults.
      controller.persistMatchRules?.(updated.id);

      controller.setActiveMatch(updated);
      controller.setSelectedMatchId(updated.id);
      controller.setMatches((prev) => prev.map((match) => (match.id === updated.id ? updated : match)));

      const rosterPromise = (async () => {
        const teamA = updated.team_a?.id || null;
        const teamB = updated.team_b?.id || null;
        if (!teamA && !teamB) {
          controller.setRosters({ teamA: [], teamB: [] });
          return;
        }
        controller.setRostersLoading(true);
        controller.setRostersError(null);
        try {
          const rosterEventId =
            updated.event_id || updated.event?.id || controller.selectedEventId || null;
          const rosterData = await controller.fetchRostersForTeams(teamA, teamB, rosterEventId);
          controller.setRosters(rosterData);
        } catch (err) {
          controller.setRostersError(describeError(err, { action: "Load rosters" }));
        } finally {
          controller.setRostersLoading(false);
        }
      })();

      await Promise.all([
        rosterPromise,
        controller.loadMatchEventDefinitions(),
        controller.refreshMatchLogs(updated.id),
      ]);

      await controller.loadMatches(undefined, { preferredMatchId: updated.id });

      controller.setSetupModalOpen(false);
    } catch (err) {
      controller.setConsoleError(describeError(err, { action: "Initialise match" }));
    } finally {
      controller.setInitialising(false);
    }
  }

  // Starts the game clock: at kick-off, and when a stoppage ends. There is no
  // pause; the clock only stops for a logged stoppage (handleGameStoppage).
  function handleToggleTimer() {
    if (!controller.consoleReady || controller.timerRunning) return;
    // Once the match is under way, resume from where the clock stopped, even at
    // or below 00:00: a stoppage in overtime must not reload the full time cap.
    const base = controller.matchStarted
      ? controller.getPrimaryRemainingSeconds()
      : controller.timerSeconds > 0
        ? controller.timerSeconds
        : controller.matchDuration * 60;
    controller.commitPrimaryTimerState(base, true);
  }

  function normalizeSecondaryLabel(input) {
    if (typeof input !== "string") return null;
    const trimmed = input.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function handleSecondaryToggle(label) {
    if (controller.secondaryResetTriggeredRef.current) {
      controller.secondaryResetTriggeredRef.current = false;
      cancelSecondaryHoldReset();
      return;
    }
    cancelSecondaryHoldReset();
    if (!controller.consoleReady) return;
    const overrideLabel = normalizeSecondaryLabel(label);
    const resolvedLabel = overrideLabel || controller.secondaryLabel || DEFAULT_SECONDARY_LABEL;
    if (!controller.secondaryRunning && controller.secondarySeconds === 0) {
      controller.startSecondaryTimer(
        controller.rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
        resolvedLabel
      );
      return;
    }
    if (overrideLabel) {
      controller.setSecondaryLabel(overrideLabel);
    }
    if (controller.secondaryRunning) {
      const remaining = controller.getSecondaryRemainingSeconds();
      controller.commitSecondaryTimerState(remaining, false);
      return;
    }
    const base =
      controller.secondarySeconds > 0
        ? controller.secondarySeconds
        : controller.rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS;
    controller.commitSecondaryTimerState(base, true);
  }

  function handleSecondaryReset() {
    const fallback = Number.isFinite(controller.secondaryTotalSeconds)
      ? controller.secondaryTotalSeconds
      : controller.rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS;
    controller.commitSecondaryTimerState(fallback, false);
    controller.setSecondaryTotalSeconds(fallback);
    controller.setSecondaryFlashActive(false);
    controller.setSecondaryFlashPulse(false);
  }

  async function handleStartMatch() {
    if (!controller.consoleReady) return;
    if (refuseIfSecondary("start the match")) return;
    controller.setConsoleError(null);
    const matchToStart = controller.activeMatch || controller.selectedMatch || null;
    if (matchToStart?.id) {
      const optimisticMatch = { ...matchToStart, status: "live" };
      controller.setActiveMatch(optimisticMatch);
      controller.setMatches((prev) =>
        prev.map((match) => (match.id === optimisticMatch.id ? { ...match, status: "live" } : match))
      );
      // No status write: the database sets `live` when the `match_start` row
      // below lands (recompute_match_from_log), queued like any entry offline.
    }
    if (!controller.timerRunning) {
      handleToggleTimer();
    }
    controller.setMatchStarted(true);
    controller.setTimerLabel("Game time");
    void logMatchStartEvent();
    // The pulling team gives the disc away, so the other side opens on offence.
    const receivingTeam = controller.firstHalfReceivingTeamKey;
    if (receivingTeam) {
      void controller.updatePossession(receivingTeam, { logTurnover: false });
    }
  }

  async function logMatchStartEvent() {
    if (!controller.activeMatch?.id) return;
    const eventTypeId = await controller.resolveEventTypeIdLocal(MATCH_LOG_EVENT_CODES.MATCH_START);
    if (!eventTypeId) {
      controller.setConsoleError(
        "Missing `match_start` event type in match_events. Please add it in Supabase."
      );
      return;
    }
    const pullTeamId = controller.startingTeamId || null;
    const teamKey =
      pullTeamId === controller.teamAId ? "A" : pullTeamId === controller.teamBId ? "B" : null;
    const timestamp = new Date().toISOString();
    const optimisticId = createMatchLogOptimisticId();
    controller.appendLocalLog({
      team: teamKey,
      timestamp,
      scorerId: null,
      assistId: null,
      totals: controller.score,
      eventDescription: controller.describeEvent(eventTypeId),
      eventCode: MATCH_LOG_EVENT_CODES.MATCH_START,
      optimisticId,
    });
    const entry = {
      matchId: controller.activeMatch.id,
      eventTypeId,
      eventCode: MATCH_LOG_EVENT_CODES.MATCH_START,
      teamId: teamKey ? pullTeamId : null,
      createdAt: timestamp,
      abbaLine: null,
      optimisticId,
    };
    controller.recordPendingEntry(entry);
  }

  async function logMatchEndEvent() {
    if (!controller.activeMatch?.id) return;
    await controller.logSimpleEvent(MATCH_LOG_EVENT_CODES.MATCH_END);
  }

  async function handleAddScore(team, scorerId = null, assistId = null, options = {}) {
    if (!controller.consoleReady || !controller.activeMatch?.id) return;
    if (refuseIfSecondary("add a score")) return;
    const { isCalahan = false, timestamp: providedTimestamp = null } = options;
    const eventCode = isCalahan ? MATCH_LOG_EVENT_CODES.CALAHAN : MATCH_LOG_EVENT_CODES.SCORE;
    const eventTypeId = await controller.resolveEventTypeIdLocal(eventCode);
    if (!eventTypeId) {
      controller.setConsoleError(
        "Missing `score` event type in match_events. Please add it in Supabase before logging."
      );
      return;
    }
    const targetTeamId = team === "A" ? controller.teamAId : controller.teamBId;
    if (!targetTeamId) {
      controller.setConsoleError("Missing team mapping for this match.");
      return;
    }

    const nextTotals = {
      a: controller.score.a + (team === "A" ? 1 : 0),
      b: controller.score.b + (team === "B" ? 1 : 0),
    };
    controller.setScore(nextTotals);

    const timestamp = providedTimestamp || new Date().toISOString();
    const optimisticId = createMatchLogOptimisticId();
    const appended = controller.appendLocalLog({
      team,
      timestamp,
      scorerId,
      assistId,
      totals: nextTotals,
      eventDescription: controller.describeEvent(eventTypeId),
      eventCode,
      optimisticId,
    });
    const entry = {
      matchId: controller.activeMatch.id,
      eventTypeId,
      eventCode,
      teamId: targetTeamId,
      team,
      scorerId,
      assistId,
      createdAt: timestamp,
      abbaLine: appended.abbaLine,
      optimisticId,
    };

    controller.recordPendingEntry(entry);
    syncActiveMatchScore(nextTotals);
    const receivingTeam = team === "A" ? "B" : "A";
    if (receivingTeam) {
      void controller.updatePossession(receivingTeam, { logTurnover: false });
    }
    // The halftime time cap has no target of its own: once armed it fires on
    // this score whatever the score is.
    const halftimeTarget =
      controller.rules.halftimeScoreThreshold ?? HALFTIME_SCORE_THRESHOLD;
    const reachedHalftimeScore =
      Math.max(nextTotals.a, nextTotals.b) >= halftimeTarget;
    let halftimeStarted = false;
    if (
      !controller.halftimeTriggered &&
      (reachedHalftimeScore || controller.halftimeTimeCapArmed)
    ) {
      const halftimeTriggerType = controller.halftimeTimeCapArmed ? "timeCap" : "pointCap";
      halftimeStarted = Boolean(await controller.triggerHalftime(halftimeTriggerType));
    }
    if (!halftimeStarted) {
      controller.startSecondaryTimer(
        controller.rules.interPointSeconds ||
          controller.rules.interPointTimeoutAddsSeconds ||
          controller.rules.timeoutSeconds ||
          DEFAULT_INTERPOINT_SECONDS,
        "Inter point",
        SECONDARY_TIMER_KINDS.INTER_POINT
      );
    }
  }

  // The console shows its own count at once; the published score is not
  // written from here. The database recounts it from match_logs on every log
  // write (recompute_match_from_log), so the log rows are the only write.
  function syncActiveMatchScore(nextScore) {
    controller.setActiveMatch((prev) =>
      prev
        ? {
            ...prev,
            score_a: nextScore.a,
            score_b: nextScore.b,
          }
        : prev
    );
  }

  function handleSaveSettings() {
    const saved = controller.persistMatchRules?.();
    if (saved === false) {
      controller.setConsoleError(
        "Couldn't save these settings on this device. Check your browser storage settings."
      );
      return false;
    }
    controller.setConsoleError(null);
    return true;
  }

  function handleResetSettings() {
    controller.resetMatchRules?.();
  }

  /**
   * Apply the format's rule couplings to a pending rules change.
   *
   * A coupling keeps a value the operator cannot see in step with one they can,
   * so a hidden field does not silently hold a stale default. The coupling is
   * currently off in every format; the machinery stays because a format that
   * hides a field will need it. Written as a pure function of
   * (previous, next) so both entry points share it: `handleRuleChange` and the
   * setup modal, which calls `setRules` directly.
   */
  function applyRuleCouplings(nextRules, changedFields) {
    const flags = controller.format?.flags || {};
    const coupled = { ...nextRules };
    if (
      flags.coupleInterPointPullDeadline &&
      changedFields.has("interPointPullDeadlineSeconds")
    ) {
      coupled.interPointSeconds = coupled.interPointPullDeadlineSeconds;
    }
    return coupled;
  }

  /**
   * `setRules` for the setup modal, which edits fields directly rather than
   * going through `handleRuleChange`. Diffs against the previous rules so the
   * couplings above fire for whatever the operator actually changed.
   */
  function setRulesWithCouplings(updater) {
    controller.markRulesManuallyEdited?.();
    controller.setRules((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      const changedFields = new Set(
        Object.keys(next).filter((key) => next[key] !== prev[key])
      );
      if (changedFields.size === 0) return next;
      const coupled = applyRuleCouplings(next, changedFields);
      if (changedFields.has("matchDuration")) {
        controller.commitPrimaryTimerState((coupled.matchDuration || DEFAULT_DURATION) * 60, false);
      }
      if (changedFields.has("timeoutSeconds")) {
        const nextTimeout = coupled.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS;
        controller.commitSecondaryTimerState(nextTimeout, false);
        controller.setSecondaryTotalSeconds(nextTimeout);
      }
      return coupled;
    });
  }

  function handleRuleChange(field, value) {
    if (typeof controller.markRulesManuallyEdited === "function") {
      controller.markRulesManuallyEdited();
    }
    controller.setRules((prev) =>
      applyRuleCouplings({ ...prev, [field]: value }, new Set([field]))
    );
    if (field === "matchDuration") {
      controller.commitPrimaryTimerState((value || DEFAULT_DURATION) * 60, false);
    }
    if (field === "timeoutSeconds") {
      const nextTimeout = value || DEFAULT_TIMEOUT_SECONDS;
      controller.commitSecondaryTimerState(nextTimeout, false);
      controller.setSecondaryTotalSeconds(nextTimeout);
    }
  }

  function openScoreModal(team, mode = "add", logRef = null) {
    controller.setScoreModalState({
      open: true,
      team,
      mode,
      logRef,
      openedAt: mode === "add" ? new Date().toISOString() : null,
    });
    if (mode === "edit" && logRef !== null) {
      const { log } = resolveLogRef(logRef);
      controller.setScoreForm({
        scorerId:
          log?.scorerId === null || log?.scorerId === undefined ? SCORE_NA_PLAYER_VALUE : log?.scorerId,
        assistId:
          log?.eventCode === MATCH_LOG_EVENT_CODES.CALAHAN
            ? CALAHAN_ASSIST_VALUE
            : log?.assistId === null || log?.assistId === undefined
              ? SCORE_NA_PLAYER_VALUE
              : log?.assistId,
      });
    } else {
      controller.setScoreForm({ scorerId: SCORE_NA_PLAYER_VALUE, assistId: SCORE_NA_PLAYER_VALUE });
    }
  }

  function closeScoreModal() {
    controller.setScoreModalState({
      open: false,
      team: null,
      mode: "add",
      logRef: null,
      openedAt: null,
    });
    controller.setScoreForm({ scorerId: "", assistId: "" });
  }

  async function handleScoreModalSubmit(event) {
    event.preventDefault();
    if (scoreSubmitInFlightRef.current) return;
    if (!controller.scoreModalState.team) return;
    if (!controller.scoreForm.scorerId || !controller.scoreForm.assistId) {
      return;
    }
    if (
      controller.isRuleB &&
      controller.scoreModalState.mode !== "edit" &&
      !controller.pendingGenderLine
    ) {
      controller.setConsoleError("Choose the gender line (M or F) for this point.");
      return;
    }
    if (
      controller.scoreForm.assistId !== CALAHAN_ASSIST_VALUE &&
      controller.scoreForm.assistId !== SCORE_NA_PLAYER_VALUE &&
      controller.scoreForm.assistId === controller.scoreForm.scorerId
    ) {
      controller.setConsoleError("Scorer and assist must be different players.");
      return;
    }
    const isCalahan = controller.scoreForm.assistId === CALAHAN_ASSIST_VALUE;
    const normalizedScorerId =
      controller.scoreForm.scorerId === SCORE_NA_PLAYER_VALUE
        ? null
        : controller.scoreForm.scorerId || null;
    const normalizedAssistSelection =
      controller.scoreForm.assistId === SCORE_NA_PLAYER_VALUE
        ? null
        : controller.scoreForm.assistId || null;
    const normalizedAssistId = isCalahan ? null : normalizedAssistSelection;

    scoreSubmitInFlightRef.current = true;
    try {
      if (controller.scoreModalState.mode === "edit" && controller.scoreModalState.logRef !== null) {
        await handleUpdateLog(controller.scoreModalState.logRef, {
          scorerId: normalizedScorerId,
          assistId: normalizedAssistId || null,
          eventCode: isCalahan ? MATCH_LOG_EVENT_CODES.CALAHAN : MATCH_LOG_EVENT_CODES.SCORE,
        });
      } else {
        const submittedTimestamp =
          controller.scoreModalState.openedAt || new Date().toISOString();
        // `openedAt` is stamped once per modal open, so re-submitting the same
        // opened modal (double tap, slow network) must not add a second point.
        const submissionKey = `${controller.activeMatch?.id || ""}:${
          controller.scoreModalState.team
        }:${submittedTimestamp}`;
        if (submittedScoreKeysRef.current.has(submissionKey)) {
          closeScoreModal();
          return;
        }
        submittedScoreKeysRef.current.add(submissionKey);
        try {
          await handleAddScore(
            controller.scoreModalState.team,
            normalizedScorerId,
            normalizedAssistId || null,
            { isCalahan, timestamp: submittedTimestamp }
          );
        } catch (err) {
          submittedScoreKeysRef.current.delete(submissionKey);
          throw err;
        }
      }

      closeScoreModal();
    } finally {
      scoreSubmitInFlightRef.current = false;
    }
  }

  async function handleUpdateLog(logRef, updates) {
    if (logRef === null || logRef === undefined) return;
    const { log: targetLog } = resolveLogRef(logRef);
    if (!targetLog?.id) return;

    try {
      const payload = {};
      if (Object.prototype.hasOwnProperty.call(updates, "teamKey")) {
        const teamId =
          updates.teamKey === "B"
            ? controller.teamBId
            : updates.teamKey === "A"
              ? controller.teamAId
              : null;
        payload.teamId = teamId ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(updates, "scorerId")) {
        payload.actorId =
          Object.prototype.hasOwnProperty.call(updates, "scorerId") && updates.scorerId !== undefined
            ? updates.scorerId
            : targetLog.scorerId ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(updates, "assistId")) {
        payload.secondaryActorId =
          Object.prototype.hasOwnProperty.call(updates, "assistId") && updates.assistId !== undefined
            ? updates.assistId
            : targetLog.assistId ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(updates, "eventCode") && updates.eventCode) {
        payload.eventTypeCode = updates.eventCode;
      }
      if (Object.prototype.hasOwnProperty.call(updates, "eventTypeId")) {
        payload.eventTypeId = updates.eventTypeId ?? null;
      }
      const isUuid =
        typeof targetLog.id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          targetLog.id
        );
      if (isUuid) {
        await backend.updateMatchLogEntry(targetLog.id, payload);
      } else {
        const matchId = controller.matchLogMatchId;
        if (!matchId) {
          throw new Error("Match log is still syncing. Please try again.");
        }
        // Prefer the optimistic id: it is unique per entry, whereas a timestamp
        // can be shared by several events recorded in the same millisecond.
        if (targetLog.optimisticId) {
          await backend.updateMatchLogEntryByOptimisticId(matchId, targetLog.optimisticId, payload);
        } else {
          const createdAt = targetLog.timestamp;
          if (!createdAt) {
            throw new Error("Match log is still syncing. Please try again.");
          }
          await backend.updateMatchLogEntryByTimestamp(matchId, createdAt, payload);
        }
      }
      const totals = await controller.refreshMatchLogs(controller.matchLogMatchId);
      if (totals) {
        syncActiveMatchScore(totals);
      }
    } catch (err) {
      controller.setConsoleError(describeError(err, { action: "Update log entry" }));
    }
  }

  async function handleDeleteLog(logRef) {
    if (logRef === null || logRef === undefined) return;
    if (refuseIfSecondary("delete entries")) return;
    const { log: targetLog, index } = resolveLogRef(logRef);
    if (!targetLog) return;

    try {
      const timeoutCodes = new Set([
        MATCH_LOG_EVENT_CODES.TIMEOUT_START,
        MATCH_LOG_EVENT_CODES.TIMEOUT_END,
      ]);
      const halftimeCodes = new Set([
        MATCH_LOG_EVENT_CODES.HALFTIME_START,
        MATCH_LOG_EVENT_CODES.HALFTIME_END,
      ]);
      const isTimeoutLog = timeoutCodes.has(targetLog.eventCode);
      const isHalftimeLog = halftimeCodes.has(targetLog.eventCode);
      const logs = controller.logs;

      const findPair = (startCode, endCode, restrictTeam) => {
        if (targetLog.eventCode === startCode) {
          for (let i = index + 1; i < logs.length; i += 1) {
            const candidate = logs[i];
            if (!candidate) continue;
            if (candidate.eventCode !== endCode) continue;
            if (restrictTeam && candidate.team !== targetLog.team) continue;
            return candidate;
          }
        } else if (targetLog.eventCode === endCode) {
          for (let i = index - 1; i >= 0; i -= 1) {
            const candidate = logs[i];
            if (!candidate) continue;
            if (candidate.eventCode !== startCode) continue;
            if (restrictTeam && candidate.team !== targetLog.team) continue;
            return candidate;
          }
        }
        return null;
      };

      let pairedLog = null;
      if (isTimeoutLog) {
        pairedLog = findPair(
          MATCH_LOG_EVENT_CODES.TIMEOUT_START,
          MATCH_LOG_EVENT_CODES.TIMEOUT_END,
          Boolean(targetLog.team)
        );
      } else if (isHalftimeLog) {
        pairedLog = findPair(
          MATCH_LOG_EVENT_CODES.HALFTIME_START,
          MATCH_LOG_EVENT_CODES.HALFTIME_END,
          false
        );
      }

      const logsToDelete = [targetLog];
      if (pairedLog && pairedLog !== targetLog) {
        logsToDelete.push(pairedLog);
      }

      // A score that set off halftime takes the halftime with it, so the console
      // is back where it was before the wrong point: no break, and the automatic
      // triggers re-armed for the correct point. Only for a break still running
      // that was started automatically (see `findHalftimeSetOffByScore`).
      const halftimeSetOff = findHalftimeSetOffByScore(logs, targetLog, {
        triggerType: controller.halftimeTriggerType,
      });
      if (halftimeSetOff) {
        logsToDelete.push(halftimeSetOff);
      }

      // Deleting the latest entry when it is a score (typically a point that
      // was disputed and does not count) means the point is still being played,
      // so the inter-point countdown that score started must go. Otherwise it
      // keeps running, and the next score starts another one on top of it.
      // Read before the delete, while the score is still in the log.
      const clearsInterPointTimer =
        !halftimeSetOff &&
        isScoringCode(targetLog.eventCode) &&
        isLatestEntry(logs, targetLog) &&
        controller.secondaryKind === SECONDARY_TIMER_KINDS.INTER_POINT;

      const serverIds = new Set();
      const localIds = new Set();
      const optimisticIds = new Set();
      logsToDelete.forEach((log) => {
        if (!log) return;
        const id = log.id;
        const isLocal =
          log.isOptimistic ||
          (typeof id === "string" && id.startsWith("local-"));
        if (isLocal) {
          if (id) {
            localIds.add(id);
          }
          if (log.optimisticId) {
            optimisticIds.add(log.optimisticId);
          }
        } else if (id) {
          serverIds.add(id);
        }
      });

      if (localIds.size > 0 || optimisticIds.size > 0) {
        const queueIdsToRemove = Array.isArray(controller.pendingEntries)
          ? controller.pendingEntries
              .filter((entry) => {
                if (entry?.kind !== "match_log") return false;
                if (localIds.has(entry.id)) return true;
                if (entry.optimisticId && optimisticIds.has(entry.optimisticId)) return true;
                if (entry.payload?.optimisticId && optimisticIds.has(entry.payload.optimisticId)) {
                  return true;
                }
                return false;
              })
              .map((entry) => entry.id)
          : [];
        // Published to the ref as well as the state: guards downstream of this
        // delete read the ref, which must not still contain what was removed.
        controller.setLogsAndRef?.((prev) =>
          prev.filter((entry) => {
            if (localIds.has(entry.id)) return false;
            if (entry.optimisticId && optimisticIds.has(entry.optimisticId)) return false;
            return true;
          })
        );
        if (typeof controller.setPendingEntries === "function") {
          controller.setPendingEntries((prev) =>
            prev.filter((entry) => {
              if (localIds.has(entry?.id)) return false;
              const optimisticId = entry?.payload?.optimisticId || entry?.optimisticId;
              return !(optimisticId && optimisticIds.has(optimisticId));
            })
          );
        }
        for (const queueId of queueIdsToRemove) {
          await backend.removeOfflineQueueItem(queueId);
        }
      }

      for (const id of serverIds) {
        await backend.deleteMatchLogEntry(id);
      }

      // An optimistic entry may already have been inserted server-side (the write
      // fires immediately when online and only clears on the next refresh). Removing
      // it locally is not enough — look it up by optimistic id and delete the row,
      // otherwise it reappears on refresh and re-inflates the score.
      const matchIdForCleanup = controller.matchLogMatchId;
      if (matchIdForCleanup) {
        for (const optimisticId of optimisticIds) {
          try {
            const existing = await backend.findMatchLogByOptimisticId(matchIdForCleanup, optimisticId);
            if (existing?.id) {
              await backend.deleteMatchLogEntry(existing.id);
            }
          } catch (err) {
            console.error("[ScoreKeeper] Failed to clean up synced optimistic log:", err);
          }
        }
      }
      // The deleted row is gone from the log, so the recount below returns the score
      // without it and publishing that total is what makes the deletion stick.
      const totals = await controller.refreshMatchLogs(controller.matchLogMatchId);
      if (totals) {
        syncActiveMatchScore(totals);
      }
      // Possession, timeouts used and the per-half timeout allowance are replayed
      // from the log whenever it changes (modularScoreKeeperData.js), so the
      // refresh above has already put them back; nothing to patch here.
      if (halftimeSetOff) {
        controller.rearmAutomaticHalftime?.();
      }
      if (clearsInterPointTimer) {
        controller.commitSecondaryTimerState(0, false);
        controller.setSecondaryTotalSeconds(0);
        controller.setSecondaryLabel(DEFAULT_SECONDARY_LABEL);
        controller.setSecondaryKind(null);
        controller.setSecondaryFlashActive(false);
        controller.setSecondaryFlashPulse(false);
      }
      // Rule B: the point was played on a line the operator chose. Give that
      // choice back, so the corrected point goes in on the same line.
      const ruleBLine = controller.isRuleB ? ruleBLineOfEntry(targetLog) : null;
      if (ruleBLine && !controller.pendingGenderLine) {
        controller.setPendingGenderLine?.(ruleBLine);
      }
      if (isHalftimeLog) {
        // Suppress before clearing the flags: the time-cap effect would otherwise see
        // "past the cap, halftime not triggered" and immediately re-add what was deleted.
        // The automatic triggers stay spent for the match either way — deleting a
        // halftime revives the *manual* trigger (and, for a deleted end, the manual
        // force-end), never the checkers that would just re-add what was removed.
        controller.suppressHalftimeTimeCap?.();
        controller.setHalftimeTriggered(false);
        controller.setHalftimeTriggerType("unknown");
        controller.setHalftimeTimeCapArmed(false);
        // A deleted halftime_end puts the match back *inside* the break, so the
        // operator can close it by hand again.
        const deletedEnd = logsToDelete.some(
          (log) => log?.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_END,
        );
        const deletedStart = logsToDelete.some(
          (log) => log?.eventCode === MATCH_LOG_EVENT_CODES.HALFTIME_START,
        );
        controller.setHalftimeBreakActive?.(deletedEnd && !deletedStart);
      }
      closeScoreModal();
    } catch (err) {
      controller.setConsoleError(describeError(err, { action: "Delete log entry" }));
    }
  }

  async function handleTimeoutTrigger(team) {
    if (controller.halftimeBreakActive) {
      controller.setConsoleError("Timeouts cannot be started during halftime.");
      return;
    }
    if (!controller.consoleReady) return;
    const remaining = Math.max(controller.rules.timeoutsTotal - controller.timeoutUsage[team], 0);
    if (remaining === 0) return;
    controller.setTimeoutUsage((prev) => ({ ...prev, [team]: prev[team] + 1 }));
    const timeoutSeconds = controller.rules.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS;
    const interPointTimeoutAddsSeconds =
      controller.rules.interPointTimeoutAddsSeconds || timeoutSeconds;
    const areTimeoutsStacked = Boolean(controller.rules.interPointAreTimeoutsStacked);
    let stackedDuration = timeoutSeconds;
    let timeoutLabel =
      `${team === "A" ? controller.displayTeamA : controller.displayTeamB} timeout`.trim();
    // Which window the timeout was called in decides how it is timed. Read from
    // the timer's kind rather than its label text, so renaming the label cannot
    // change the timing.
    const isInterPointWindow =
      controller.secondaryRunning &&
      controller.secondaryKind === SECONDARY_TIMER_KINDS.INTER_POINT;
    let followUp = null;
    let timeoutKind = SECONDARY_TIMER_KINDS.LIVE_TIMEOUT;

    if (isInterPointWindow) {
      stackedDuration = interPointTimeoutAddsSeconds;
      timeoutLabel = areTimeoutsStacked ? "Inter point timeout" : "Pre-pull timeout";
      timeoutKind = SECONDARY_TIMER_KINDS.PRE_PULL_TIMEOUT;
    } else {
      const defenceCheckMax = controller.rules.inPointDefenceCheckMaxSeconds || 0;
      const offenceSetSeconds = controller.rules.inPointOffenceSetSeconds || 0;
      const withinSeconds =
        controller.rules.inPointDefenceCheckWithinSecondsAfterOffenceSet || 0;
      const followUpSeconds = defenceCheckMax || offenceSetSeconds;
      if (followUpSeconds > 0) {
        const detailParts = [];
        if (offenceSetSeconds > 0) {
          detailParts.push(`offence set ${offenceSetSeconds}s`);
        }
        if (withinSeconds > 0) {
          detailParts.push(`check within ${withinSeconds}s`);
        }
        const labelDetails = detailParts.length ? ` (${detailParts.join(" · ")})` : "";
        followUp = {
          seconds: followUpSeconds,
          label: `Defence check${labelDetails}`,
          kind: SECONDARY_TIMER_KINDS.LIVE_TIMEOUT,
        };
      }
    }

    await controller.startTrackedSecondaryTimer(
      stackedDuration,
      timeoutLabel,
      {
        teamKey: team,
        kind: timeoutKind,
        eventStartCode: MATCH_LOG_EVENT_CODES.TIMEOUT_START,
        eventEndCode: MATCH_LOG_EVENT_CODES.TIMEOUT_END,
        replace: isInterPointWindow && !areTimeoutsStacked,
        followUp,
      }
    );
    if (!controller.stoppageActive) {
      controller.setTimeModalOpen(false);
    }
  }

  async function handleHalfTimeTrigger() {
    await controller.triggerHalftime("manual");
    if (!controller.stoppageActive) {
      controller.setTimeModalOpen(false);
    }
  }

  async function handleForceEndHalftime() {
    const ended = await controller.forceEndHalftime?.();
    if (ended && !controller.stoppageActive) {
      controller.setTimeModalOpen(false);
    }
  }

  async function handleGameStoppage() {
    if (controller.halftimeBreakActive) {
      controller.setConsoleError("Game stoppage cannot start during halftime.");
      return;
    }
    controller.commitPrimaryTimerState(controller.getPrimaryRemainingSeconds(), false);
    controller.commitSecondaryTimerState(controller.getSecondaryRemainingSeconds(), false);
    controller.setSecondaryFlashActive(false);
    controller.setSecondaryFlashPulse(false);
    controller.setSecondaryLabel("Game stoppage");
    controller.setSecondaryKind(SECONDARY_TIMER_KINDS.STOPPAGE);
    controller.setStoppageActive(true);
    await controller.logSimpleEvent(MATCH_LOG_EVENT_CODES.STOPPAGE_START);
  }

  async function handleEndMatchNavigation() {
    if (!controller.canEndMatch || !controller.activeMatch?.id) return;
    if (refuseIfSecondary("end the match")) return;
    try {
      await logMatchEndEvent();
      // The terminal status is a property of the format, not a constant.
      // Competitive ends on `finished`, which the database sets itself when the
      // `match_end` row lands (recompute_match_from_log); spirit scores then
      // write `completed`. Casual has no spirit step, so it writes `completed`
      // here: a status the database never overrides.
      const endStatus = controller.format?.endMatchStatus || MATCH_STATUS.FINISHED;
      const matchIdToEnd = controller.activeMatch.id;
      controller.setActiveMatch((prev) => (prev ? { ...prev, status: endStatus } : prev));
      controller.setMatches((prev) =>
        prev.map((match) => (match.id === matchIdToEnd ? { ...match, status: endStatus } : match))
      );
      if (endStatus !== MATCH_STATUS.FINISHED) {
        const updated = await backend.updateMatchStatus(matchIdToEnd, endStatus);
        if (updated) {
          controller.setActiveMatch(updated);
          controller.setMatches((prev) =>
            prev.map((match) => (match.id === updated.id ? updated : match))
          );
        }
      }
      // Where the operator goes next is a property of the format. Casual play has
      // no spirit score to submit, so handing it to the spirit form would strand
      // the operator on something they cannot complete; it returns to the menu
      // with a completion banner instead.
      // A console that owns what follows (the scrimmage report) says so here.
      if (controller.afterMatchEnd) {
        controller.afterMatchEnd();
      } else if (controller.capabilities?.spiritScores) {
        const spiritParams = new URLSearchParams();
        const spiritMatchId = controller.activeMatch?.id || "";
        const spiritEventId =
          controller.activeMatch?.event_id ||
          controller.activeMatch?.event?.id ||
          controller.selectedEventId ||
          "";
        if (spiritEventId) {
          spiritParams.set("eventId", spiritEventId);
        }
        if (spiritMatchId) {
          spiritParams.set("matchId", spiritMatchId);
        }
        const spiritUrl = spiritParams.toString()
          ? `/spirit-scores?${spiritParams.toString()}`
          : "/spirit-scores";
        navigate(spiritUrl);
      } else {
        // `completed=1` is read once by the menu and stripped, so a refresh or a
        // later visit does not re-announce a match that ended some time ago.
        navigate(`${MODULAR_SCOREKEEPER_MENU_PATH}?completed=1`);
      }
      controller.clearLocalMatchState();
      if (controller.selectedEventId) {
        controller.loadMatches(controller.selectedEventId, {
          preserveSelection: false,
          allowDefaultSelect: false,
        });
      }
    } catch (err) {
      controller.setConsoleError(describeError(err, { action: "End match" }));
    }
  }

  return {
    cancelSecondaryHoldReset,
    startSecondaryHoldReset,
    handleInitialiseMatch,
    handleToggleTimer,
    handleSecondaryToggle,
    handleSecondaryReset,
    handleStartMatch,
    handleAddScore,
    syncActiveMatchScore,
    handleRuleChange,
    setRulesWithCouplings,
    handleSaveSettings,
    handleResetSettings,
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
    logMatchStartEvent,
  };
}
