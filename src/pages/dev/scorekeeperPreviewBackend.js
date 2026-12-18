// Dev server only. A fake backend for the scorekeeper console preview: a real
// finished match (Long Donkeys v Ghost, Mixed Nationals 2026), read once from
// the database and replayed in memory as if it were under way now, with the
// primary / secondary rules of docs/scorekeeper-roles.sql acted out as each
// scenario asks. Offers every member SUPABASE_SCOREKEEPER_BACKEND offers
// (scorekeeperBackend.js); after the first read it never touches Supabase or
// the real offline queue.
import { SUPABASE_SCOREKEEPER_BACKEND } from "../scorekeeper/scorekeeperBackend";
import { SAM_ID, SAM_PROFILE_NAMES } from "./scorekeeperPreviewScenarios";

// Long Donkeys v Ghost, Mixed Nationals 2026 (finished 15-11).
export const PREVIEW_EXAMPLE_MATCH_ID = "3b17376e-7177-4a40-9bf9-7512459a42b1";
// The preview shows the match after this many points (11-7, second half).
const PREVIEW_POINTS_PLAYED = 18;
// The last of those points was scored this long ago.
const PREVIEW_LAST_POINT_SECONDS_AGO = 25;

const SCORING_CODES = new Set(["score", "callahan"]);
const EXTRA_NAMES = ["Naledi Mokoena", "pieter.botha@gmail.com", "", "Ayesha Khan"];

// Every frame reads the same match: keep it for the browser tab, so a gallery
// of frames (and Reload all) reads the database once.
const SOURCE_CACHE_KEY = `scorekeeper-preview:source:${PREVIEW_EXAMPLE_MATCH_ID}`;

/**
 * Reads the example match, its rosters, the log and the event types through
 * the real read services. Player names come from the database, never from
 * this file.
 */
export async function loadScorekeeperPreviewSource() {
  try {
    const cached = window.sessionStorage.getItem(SOURCE_CACHE_KEY);
    if (cached) return JSON.parse(cached);
  } catch {
    // storage unavailable or unreadable: read the database
  }
  const source = await readScorekeeperPreviewSource();
  try {
    window.sessionStorage.setItem(SOURCE_CACHE_KEY, JSON.stringify(source));
  } catch {
    // storage full or unavailable: the next frame reads again
  }
  return source;
}

async function readScorekeeperPreviewSource() {
  const backend = SUPABASE_SCOREKEEPER_BACKEND;
  const match = await backend.getMatchById(PREVIEW_EXAMPLE_MATCH_ID);
  if (!match?.team_a?.id || !match?.team_b?.id) {
    throw new Error("The example match (Long Donkeys v Ghost, Mixed Nationals 2026) could not be read.");
  }
  const [playersA, playersB, definitions, logs] = await Promise.all([
    backend.getPlayersByTeam(match.team_a.id, match.event_id),
    backend.getPlayersByTeam(match.team_b.id, match.event_id),
    backend.getMatchEventDefinitions(),
    backend.getMatchLogs(match.id),
  ]);
  return {
    match,
    players: { [match.team_a.id]: playersA || [], [match.team_b.id]: playersB || [] },
    definitions: definitions || [],
    logs: logs || [],
  };
}

const refusal = (message, hint) => {
  const error = new Error(message);
  error.code = "42501";
  error.hint = hint;
  return error;
};

function newId() {
  return globalThis.crypto?.randomUUID?.() || `preview-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * @param {object} scenario  one of SCOREKEEPER_PREVIEW_SCENARIOS
 * @param {string} myId      the signed-in user (the console's own user)
 * @param {number} index     the scenario's position, for a distinct match id
 * @param {object} options   source: from loadScorekeeperPreviewSource();
 *                           samName: a key of SAM_PROFILE_NAMES
 */
export function createScorekeeperPreviewBackend(scenario, myId, index, { source, samName = "name" } = {}) {
  const samProfileName = (SAM_PROFILE_NAMES[samName] || SAM_PROFILE_NAMES.name).value;
  // Its own id per scenario, so nothing a frame stores under a match id
  // (match rules, the queue) is shared with another frame or the real match.
  const matchId = `00000000-0000-4000-8000-${String(900000000000 + index).padStart(12, "0")}`;
  const now = Date.now();
  const at = (secondsAgo) => new Date(now - secondsAgo * 1000).toISOString();

  const DEFINITIONS = source.definitions.map((definition) => ({ ...definition }));
  const BY_ID = new Map(DEFINITIONS.map((definition) => [definition.id, definition]));
  const BY_CODE = new Map(DEFINITIONS.map((definition) => [definition.code, definition]));
  const TEAM_A = { ...source.match.team_a };
  const TEAM_B = { ...source.match.team_b };
  const PLAYERS = structuredClone(source.players);
  const PLAYER_BY_ID = new Map(Object.values(PLAYERS).flat().map((player) => [player.id, player]));
  const event = { ...source.match.event, status: "live" };

  // The real log up to the chosen point, moved so that point was scored just
  // now (the clock, the caps and the countdowns all run from these times).
  const realRows = [...source.logs].sort((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at));
  const kept = [];
  let points = 0;
  for (const row of realRows) {
    const code = row.event?.code || BY_ID.get(row.event_type_id)?.code;
    if (code === "match_end") break;
    kept.push(row);
    if (SCORING_CODES.has(code)) {
      points += 1;
      if (points >= PREVIEW_POINTS_PLAYED) break;
    }
    // A player in the log but no longer on the roster still has a name.
    for (const actor of [row.actor, row.secondary_actor]) {
      if (actor?.id && !PLAYER_BY_ID.has(actor.id)) PLAYER_BY_ID.set(actor.id, { ...actor });
    }
  }
  const lastAt = kept.length ? Date.parse(kept[kept.length - 1].created_at) : now;
  const shift = now - PREVIEW_LAST_POINT_SECONDS_AGO * 1000 - lastAt;
  const moved = (iso) => (iso ? new Date(Date.parse(iso) + shift).toISOString() : iso);

  const state = {
    primaryId: scenario.primary === "me" ? myId : SAM_ID,
    primarySince: moved(kept[0]?.created_at) || at(45 * 60),
    initialised: false,
    handoverStarted: false,
    subscribers: [],
    match: {
      ...structuredClone(source.match),
      id: matchId,
      status: "live",
      start_time: moved(source.match.start_time),
      scorekeeper: null,
      event,
      team_a: TEAM_A,
      team_b: TEAM_B,
    },
    logs: kept.map((row) => ({
      id: row.id,
      match_id: matchId,
      event_type_id: row.event_type_id,
      team_id: row.team_id ?? null,
      actor_id: row.actor_id ?? null,
      secondary_actor_id: row.secondary_actor_id ?? null,
      abba_line: row.abba_line ?? null,
      optimistic_id: null,
      created_at: moved(row.created_at),
    })),
  };
  state.match.scorekeeper = state.primaryId;

  const embed = (row) => ({
    ...row,
    event: { ...BY_ID.get(row.event_type_id) },
    actor: row.actor_id ? { id: row.actor_id, name: PLAYER_BY_ID.get(row.actor_id)?.name || null } : null,
    secondary_actor: row.secondary_actor_id
      ? { id: row.secondary_actor_id, name: PLAYER_BY_ID.get(row.secondary_actor_id)?.name || null }
      : null,
  });
  const emit = (fn) => setTimeout(() => state.subscribers.forEach((handlers) => fn(handlers)), 30);
  const isPrimary = () => state.primaryId === myId;
  const mayAddOrDelete = () => isPrimary() || Boolean(scenario.staff);

  const recount = () => {
    const scoring = new Set([...SCORING_CODES].map((code) => BY_CODE.get(code)?.id).filter(Boolean));
    const points = state.logs.filter((row) => scoring.has(row.event_type_id));
    state.match.score_a = points.filter((row) => row.team_id === TEAM_A.id).length;
    state.match.score_b = points.filter((row) => row.team_id === TEAM_B.id).length;
  };

  const applyUpdates = (row, updates = {}) => {
    if ("teamId" in updates) row.team_id = updates.teamId ?? null;
    if ("actorId" in updates) row.actor_id = updates.actorId ?? null;
    if ("secondaryActorId" in updates) row.secondary_actor_id = updates.secondaryActorId ?? null;
    if (updates.eventTypeCode && BY_CODE.has(updates.eventTypeCode)) row.event_type_id = BY_CODE.get(updates.eventTypeCode).id;
    if ("eventTypeId" in updates && updates.eventTypeId) row.event_type_id = updates.eventTypeId;
    if ("abbaLine" in updates) row.abba_line = updates.abbaLine ?? null;
    if (updates.createdAt) row.created_at = new Date(updates.createdAt).toISOString();
    recount();
    emit((handlers) => handlers.onLogUpsert?.({ ...row }));
    return embed(row);
  };
  recount();

  const scorekeepers = () => {
    const seen = new Date().toISOString();
    const list = [
      {
        userId: myId,
        name: "Thandi Mokoena",
        isPrimary: isPrimary(),
        isYou: true,
        joinedAt: seen,
        lastSeenAt: seen,
        primarySince: isPrimary() ? state.primarySince : null,
        tookOverFrom: null,
        entries: isPrimary() ? state.logs.length : 0,
      },
    ];
    // Made-up people for the takeover list: a name, an email kept as the
    // name, and none, as profiles really are.
    EXTRA_NAMES.slice(0, scenario.extraScorekeepers || 0).forEach((name, n) => {
      list.push({
        userId: `00000000-0000-4000-8000-00000000e${String(n).padStart(3, "0")}`,
        name: name || null,
        isPrimary: false,
        isYou: false,
        joinedAt: at(15 * 60),
        lastSeenAt: at((n + 1) * 4 * 60),
        primarySince: null,
        tookOverFrom: null,
        entries: 0,
      });
    });
    if (scenario.samPresent || state.primaryId === SAM_ID) {
      list.push({
        userId: SAM_ID,
        name: samProfileName || null,
        isPrimary: state.primaryId === SAM_ID,
        isYou: false,
        joinedAt: at(20 * 60),
        // Not on the console now unless the scenario says so.
        lastSeenAt: scenario.samPresent ? seen : at(30 * 60),
        primarySince: state.primaryId === SAM_ID ? state.primarySince : null,
        tookOverFrom: null,
        entries: state.primaryId === SAM_ID ? state.logs.length : 0,
      });
    }
    return list;
  };

  return withNetworkDelay({
    local: false,
    // Read by the console (preview only): draw every banner wording at once.
    showAllBanners: Boolean(scenario.showAllBanners),
    // Its own session key, so a preview never touches a real saved session.
    sessionRuleset: `preview-${scenario.id}`,
    guestUserId: null,
    matchId,
    // What the frame picks on the setup page, as the real match was set up.
    setup: {
      eventId: event.id,
      pullingTeamId: source.match.starting_team_id || TEAM_A.id,
      abbaPattern: source.match.abba_pattern || "male",
    },

    async loadAbbaLines() {
      return [];
    },
    async listEvents() {
      return [event];
    },
    async getMatchesByEvent() {
      return [structuredClone(state.match)];
    },
    async getMatchById() {
      return structuredClone(state.match);
    },
    async getPlayersByTeam(teamId) {
      return structuredClone(PLAYERS[teamId] || []);
    },
    async hydrateVenueLookup() {
      return {};
    },
    async initialiseMatch(id, payload = {}) {
      if (isPrimary() || !state.match.scorekeeper) {
        for (const key of ["start_time", "starting_team_id", "abba_pattern"]) {
          if (payload[key] !== undefined) state.match[key] = payload[key];
        }
      }
      state.match.status = payload.status || state.match.status;
      state.initialised = true;
      return structuredClone(state.match);
    },
    async updateMatchStatus(id, status) {
      state.match.status = status;
      return structuredClone(state.match);
    },
    async getMatchEventDefinitions() {
      return DEFINITIONS.map((definition) => ({ ...definition }));
    },
    async getMatchLogs() {
      return [...state.logs].sort((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at)).map(embed);
    },
    async findMatchLogByOptimisticId(id, optimisticId) {
      const row = state.logs.find((item) => item.optimistic_id === optimisticId);
      return row ? embed(row) : null;
    },
    async createMatchLogEntry(input) {
      if (input.optimisticId) {
        const existing = state.logs.find((item) => item.optimistic_id === input.optimisticId);
        if (existing) return embed(existing);
      }
      if (!mayAddOrDelete()) {
        throw refusal("Only the primary scorekeeper can add entries to this match.", "not_primary_scorekeeper");
      }
      const row = {
        id: newId(),
        match_id: input.matchId || matchId,
        event_type_id: input.eventTypeId || BY_CODE.get(input.eventTypeCode)?.id,
        team_id: input.teamId ?? null,
        actor_id: input.actorId ?? null,
        secondary_actor_id: input.secondaryActorId ?? null,
        abba_line: input.abbaLine ?? null,
        optimistic_id: input.optimisticId ?? null,
        created_at: new Date(input.createdAt || Date.now()).toISOString(),
      };
      state.logs.push(row);
      recount();
      emit((handlers) => handlers.onLogUpsert?.({ ...row }));
      return embed(row);
    },
    async updateMatchLogEntry(logId, updates) {
      const row = state.logs.find((item) => item.id === logId);
      if (!row) throw new Error("Entry not found.");
      return applyUpdates(row, updates);
    },
    async updateMatchLogEntryByOptimisticId(id, optimisticId, updates) {
      const row = state.logs.find((item) => item.optimistic_id === optimisticId);
      if (!row) throw new Error("Entry not found.");
      return applyUpdates(row, updates);
    },
    async updateMatchLogEntryByTimestamp(id, createdAt, updates) {
      const target = Date.parse(createdAt);
      const row = state.logs.find((item) => Date.parse(item.created_at) === target);
      if (!row) throw new Error("Entry not found.");
      return applyUpdates(row, updates);
    },
    async deleteMatchLogEntry(logId) {
      if (!mayAddOrDelete()) {
        throw refusal("Only the primary scorekeeper can delete entries from this match.", "not_primary_scorekeeper");
      }
      state.logs = state.logs.filter((row) => row.id !== logId);
      recount();
      emit((handlers) => handlers.onLogDelete?.(logId));
    },

    // No real queue: nothing is ever stored.
    async enqueueMatchLogEntry() {},
    async listOfflineQueue() {
      // "Every banner" scenario: two entries waiting for a signal, so the
      // pending sync panel shows. They never send.
      if (!scenario.pendingQueue) return [];
      const queued = (eventTypeCode, secondsAgo) => ({
        id: `preview-queued-${eventTypeCode}`,
        kind: "match_log",
        attempts: 1,
        createdAt: at(secondsAgo),
        payload: { matchId: "preview-elsewhere", eventTypeCode, eventCode: eventTypeCode, teamId: TEAM_B.id },
      });
      return [queued("turnover", 12), queued("block", 6)];
    },
    async markOfflineQueueFailure() {},
    async removeOfflineQueueItem() {},
    async processOfflineQueue() {
      return { processed: 0, succeeded: 0, failed: 0, dropped: 0 };
    },

    async joinMatchScoring() {
      if (!state.match.scorekeeper) {
        state.primaryId = myId;
        state.match.scorekeeper = myId;
        state.primarySince = new Date().toISOString();
      }
      return { supported: true, primaryId: state.primaryId, isStaff: Boolean(scenario.staff) };
    },
    async getMatchScoringRole() {
      return { supported: true, primaryId: state.primaryId, isStaff: Boolean(scenario.staff) };
    },
    async takeOverScoring() {
      await new Promise((resolve) => setTimeout(resolve, 600));
      state.primaryId = myId;
      state.match.scorekeeper = myId;
      state.primarySince = new Date().toISOString();
      emit((handlers) => handlers.onMatchUpdate?.({ id: matchId, scorekeeper: myId }));
    },
    async getMatchScorekeepers() {
      return scorekeepers();
    },
    subscribeMatchScoring(id, handlers) {
      state.subscribers.push(handlers);
      setTimeout(() => handlers.onStatus?.("SUBSCRIBED"), 10);
      if (scenario.handoverAfterMs && !state.handoverStarted) {
        state.handoverStarted = true;
        setTimeout(() => {
          state.primaryId = SAM_ID;
          state.match.scorekeeper = SAM_ID;
          state.primarySince = new Date().toISOString();
          emit((h) => h.onMatchUpdate?.({ id: matchId, scorekeeper: SAM_ID }));
        }, scenario.handoverAfterMs);
      }
      return () => {
        state.subscribers = state.subscribers.filter((item) => item !== handlers);
      };
    },
  });
}

// A real database answers after a network round trip, and the console's
// order of events depends on it (an instant answer can land before a render
// the console expects to come first). Every async call waits a little.
const NETWORK_DELAY_MS = 150;

function withNetworkDelay(backend) {
  const delayed = { ...backend };
  for (const [key, value] of Object.entries(backend)) {
    if (typeof value !== "function" || key === "subscribeMatchScoring") continue;
    delayed[key] = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, NETWORK_DELAY_MS));
      return value(...args);
    };
  }
  return delayed;
}
