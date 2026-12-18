// Primary and secondary scorekeepers on the match open in the console
// (TODO §25; rules in docs/scorekeeper-roles.sql), and the live channel that
// keeps every device's log current.
//
// Roles, for the signed-in user on this match:
//   primary    adds, corrects and deletes entries (the first to open it, or
//              whoever took over last)
//   secondary  corrects entries only, and may take over
//   staff      not the primary, but a tournament director, field assistant
//              or admin, whom the rules do not bind
//   null       not known (the SQL is not applied, the scrimmage console, not
//              signed in, or not reached yet): the console behaves as it
//              always did, and the database is the last word.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { displayProfileName } from "../../utils/profilePrivacy";

export const SCORING_ROLES = Object.freeze({
  PRIMARY: "primary",
  SECONDARY: "secondary",
  STAFF: "staff",
});

// The heartbeat (join_match_scoring) also tells this device who is primary.
const HEARTBEAT_MS = 60_000;
// A full re-read now and then, in case a live change was missed.
const RESYNC_MS = 3 * 60_000;
// Seen this recently counts as "on the match now" (a missed heartbeat or two).
const PRESENT_WITHIN_MS = 150_000;

function isPageVisible() {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function isOnline() {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

// As the tournament director's crew list names people (displayProfileName,
// same fallback): the profile's name if it has one, a name that is an email
// cut at the @, never the email itself.
export function scorekeeperName(entry) {
  return displayProfileName({ fullName: entry?.name || "" }, "Unnamed user");
}

/**
 * @param {object} options
 * @param {object} options.backend       the console's backend
 * @param {string|null} options.matchId  the match open in the console, or null
 * @param {string|null} options.userId   the signed-in user
 * @param {(change: object) => void} options.onLogChange  a log row changed live
 * @param {() => void} options.onResync  re-read the log (after a dropped channel, and now and then)
 */
export function useMatchScoringRole({ backend, matchId, userId, onLogChange, onResync }) {
  const [info, setInfo] = useState({ matchId: null, supported: false, primaryId: null, isStaff: false });
  const [scorekeepers, setScorekeepers] = useState({ matchId: null, list: [] });
  const [handover, setHandover] = useState(null);
  const [takingOver, setTakingOver] = useState(false);
  const [takeOverError, setTakeOverError] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  const callbacksRef = useRef({ onLogChange, onResync });
  useEffect(() => {
    callbacksRef.current = { onLogChange, onResync };
  }, [onLogChange, onResync]);

  // The last primary this device knew of, per match, to notice a takeover.
  const knownPrimaryRef = useRef({ matchId: null, primaryId: null });

  const notePrimary = useCallback(
    (targetMatchId, primaryId) => {
      const known = knownPrimaryRef.current;
      if (
        known.matchId === targetMatchId &&
        known.primaryId === userId &&
        primaryId &&
        primaryId !== userId
      ) {
        setHandover({ matchId: targetMatchId, byUserId: primaryId, at: new Date().toISOString() });
      }
      if (primaryId === userId) {
        setHandover(null);
      }
      knownPrimaryRef.current = { matchId: targetMatchId, primaryId: primaryId ?? null };
    },
    [userId]
  );

  const loadScorekeepers = useCallback(
    async (targetMatchId) => {
      if (!targetMatchId || !backend?.getMatchScorekeepers) return;
      try {
        const list = await backend.getMatchScorekeepers(targetMatchId);
        if (Array.isArray(list)) setScorekeepers({ matchId: targetMatchId, list });
      } catch (err) {
        console.warn("[Scoring] Could not load the scorekeepers:", err);
      }
    },
    [backend]
  );

  /**
   * Opens the match for scoring and learns who is primary. Also the heartbeat.
   * Returns `{ supported, primaryId, isStaff }`, or null when it failed
   * (offline, or no access): callers then keep the console's old behaviour.
   */
  const join = useCallback(
    async (targetMatchId) => {
      if (!targetMatchId || !userId || !backend?.joinMatchScoring) return null;
      try {
        const result = await backend.joinMatchScoring(targetMatchId);
        setInfo({ matchId: targetMatchId, ...result });
        if (result?.supported) {
          notePrimary(targetMatchId, result.primaryId);
          await loadScorekeepers(targetMatchId);
        }
        setNow(Date.now());
        return result;
      } catch (err) {
        console.warn("[Scoring] Could not join scoring:", err);
        return null;
      }
    },
    [backend, userId, notePrimary, loadScorekeepers]
  );

  // Join on open, then keep the heartbeat while the page is visible and online.
  // A database without the scorekeeper rules is not asked again until reload.
  useEffect(() => {
    if (!matchId || !userId || !backend || backend.local) return undefined;
    let supported = true;
    const run = async () => {
      const result = await join(matchId);
      if (result && result.supported === false) supported = false;
    };
    void run();
    const beat = () => {
      if (supported && isPageVisible() && isOnline()) void run();
    };
    const interval = setInterval(beat, HEARTBEAT_MS);
    const handleVisible = () => {
      if (isPageVisible()) beat();
    };
    window.addEventListener("online", beat);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener("online", beat);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [matchId, userId, backend, join]);

  // Live changes to the log and the match row. A dropped channel is reopened
  // with back-off and the log re-read once it is back; the log is also re-read
  // every few minutes in case a change was missed.
  useEffect(() => {
    if (!matchId || !backend?.subscribeMatchScoring || backend.local) return undefined;
    let closed = false;
    let unsubscribe = null;
    let retryTimer = null;
    let attempts = 0;
    let dropped = false;

    const open = () => {
      unsubscribe = backend.subscribeMatchScoring(matchId, {
        onLogUpsert: (row) => callbacksRef.current.onLogChange?.({ type: "upsert", row }),
        onLogDelete: (id) => callbacksRef.current.onLogChange?.({ type: "delete", id }),
        onMatchUpdate: (row) => {
          if (!row || !Object.prototype.hasOwnProperty.call(row, "scorekeeper")) return;
          const primaryId = row.scorekeeper ?? null;
          setInfo((prev) => (prev.matchId === matchId ? { ...prev, primaryId } : prev));
          if (knownPrimaryRef.current.primaryId !== primaryId) {
            notePrimary(matchId, primaryId);
            void loadScorekeepers(matchId);
          }
        },
        onStatus: (status) => {
          if (closed) return;
          if (status === "SUBSCRIBED") {
            attempts = 0;
            if (dropped) {
              dropped = false;
              callbacksRef.current.onResync?.();
            }
            return;
          }
          if (status !== "CHANNEL_ERROR" && status !== "TIMED_OUT" && status !== "CLOSED") return;
          if (retryTimer) return;
          dropped = true;
          const delay = Math.min(30_000, 2_000 * 2 ** attempts);
          attempts += 1;
          // Set before closing: closing reports CLOSED again, which must not
          // schedule a second reopen.
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!closed) open();
          }, delay);
          const close = unsubscribe;
          unsubscribe = null;
          close?.();
        },
      });
    };
    open();

    const resync = setInterval(() => {
      if (isPageVisible() && isOnline()) callbacksRef.current.onResync?.();
    }, RESYNC_MS);

    return () => {
      closed = true;
      clearInterval(resync);
      if (retryTimer) clearTimeout(retryTimer);
      unsubscribe?.();
    };
  }, [backend, matchId, notePrimary, loadScorekeepers]);

  const takeOver = useCallback(async () => {
    if (!matchId || !backend?.takeOverScoring) return false;
    setTakingOver(true);
    setTakeOverError(null);
    try {
      await backend.takeOverScoring(matchId);
      await join(matchId);
      setHandover(null);
      return true;
    } catch (err) {
      setTakeOverError(err?.message || "Could not take over scoring. Check your signal and try again.");
      return false;
    } finally {
      setTakingOver(false);
    }
  }, [backend, matchId, join]);

  const dismissHandover = useCallback(() => setHandover(null), []);

  return useMemo(() => {
    const known = Boolean(info.supported) && info.matchId === matchId && Boolean(matchId) && Boolean(userId);
    const primaryId = known ? info.primaryId : null;
    let role = null;
    if (known) {
      if (!primaryId || primaryId === userId) role = SCORING_ROLES.PRIMARY;
      else if (info.isStaff) role = SCORING_ROLES.STAFF;
      else role = SCORING_ROLES.SECONDARY;
    }
    const list = known && scorekeepers.matchId === matchId ? scorekeepers.list : [];
    const primaryEntry = list.find((entry) => entry.userId === primaryId) || null;
    const nameOf = (id) => {
      const entry = list.find((item) => item.userId === id);
      return entry ? scorekeeperName(entry) : "Another scorekeeper";
    };
    const othersPresent = list.filter((entry) => {
      if (entry.isYou || entry.userId === userId) return false;
      const seen = Date.parse(entry.lastSeenAt);
      return Number.isFinite(seen) && now - seen <= PRESENT_WITHIN_MS;
    });
    const canAddEntries = role !== SCORING_ROLES.SECONDARY;
    return {
      supported: known,
      role,
      canAddEntries,
      canDeleteEntries: canAddEntries,
      primaryId,
      primaryName: primaryId ? nameOf(primaryId) : null,
      primarySince: primaryEntry?.primarySince || null,
      scorekeepers: list,
      othersPresent,
      handover:
        handover && handover.matchId === matchId
          ? { ...handover, byName: nameOf(handover.byUserId) }
          : null,
      dismissHandover,
      takeOver,
      takingOver,
      takeOverError,
      join,
      refreshScorekeepers: () => loadScorekeepers(matchId),
    };
  }, [
    info,
    matchId,
    userId,
    scorekeepers,
    handover,
    now,
    dismissHandover,
    takeOver,
    takingOver,
    takeOverError,
    join,
    loadScorekeepers,
  ]);
}
