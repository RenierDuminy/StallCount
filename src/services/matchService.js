import { supabase } from "./supabaseClient";
import { getCachedQuery, invalidateCachedQueries } from "../utils/queryCache";
import { selectAllRows, selectAllRowsForIds } from "./fetchAllRows";
import { fromSupabaseError } from "../utils/errorMessages";
import {
  ALL_STATUS_CODES,
  CLOSED_STATUSES,
  CONCLUDED_STATUSES,
  IN_PROGRESS_STATUSES,
  MATCH_STATUS,
  PENDING_STATUSES,
} from "../constants/statusCodes";

const RECENT_MATCHES_CACHE_TTL_MS = 15 * 1000;
const OPEN_MATCHES_CACHE_TTL_MS = 15 * 1000;
const EVENT_MATCHES_CACHE_TTL_MS = 60 * 1000;
const MATCH_IDS_CACHE_TTL_MS = 30 * 1000;

// Event statuses that mean "this event is over". `events.Status` is a FK to
// match_status(code), so events and matches share one status vocabulary and the
// match-level CLOSED_STATUSES applies unchanged.
//
// Stale fixtures on wrapped-up events are a permanent fact of life: a league
// gets marked `completed` while unplayed matches are still sitting in
// `scheduled`. Excluding them in SQL rather than in JS matters because the
// exclusion has to happen BEFORE `limit` — otherwise dead rows sort to the
// front (they are older) and eat the whole result window, and the caller is
// left filtering an already-truncated page down to almost nothing.

// PostgREST list literal, e.g. `(completed,finished,...)`.
const CLOSED_EVENT_STATUS_LIST = `(${CLOSED_STATUSES.join(",")})`;

// Exclude closed events, but keep events whose status is unset.
//
// The `Status.is.null` arm is load-bearing: SQL evaluates `NULL NOT IN (...)`
// to NULL, which filters the row OUT. Without it, a single event created with
// no status would silently vanish from every open-match surface. Keeping the
// filter exclusion-based means only a KNOWN-closed event hides its matches —
// anything unset or unrecognised still shows, because wrongly hiding a live
// match is far worse than briefly showing a stale one.
// Note: no surrounding parentheses — supabase-js adds them when building the
// logic tree, and pre-wrapping produces `((...))`, which PostgREST rejects.
const OPEN_EVENT_FILTER = `Status.is.null,Status.not.in.${CLOSED_EVENT_STATUS_LIST}`;

const MATCH_FIELDS = `
  id,
  event_id,
  division_id,
  pool_id,
  start_time,
  confirmed_at,
  captains_confirmed,
  status,
  score_a,
  score_b,
  scorekeeper,
  starting_team_id,
  abba_pattern,
  venue_id,
  venue:venues!matches_venue_id_fkey (id, name, city, location, latitude, longitude),
  event:events!matches_event_id_fkey (id, name, rules, status:Status),
  team_a:teams!matches_team_a_fkey (id, name, short_name),
  team_b:teams!matches_team_b_fkey (id, name, short_name),
  media_link,
  media_provider,
  media_url,
  media_status,
  has_media
`;

export async function getRecentMatches(limit = 4, options = {}) {
  return getCachedQuery(
    `matches:recent:${limit}`,
    async () => {
      const { data, error } = await supabase
        .from("matches")
        .select(MATCH_FIELDS)
        .order("start_time", { ascending: false })
        .limit(limit);

      if (error) {
        throw fromSupabaseError(error, "Failed to load matches");
      }

      return data ?? [];
    },
    { ttlMs: RECENT_MATCHES_CACHE_TTL_MS, forceRefresh: Boolean(options.forceRefresh) },
  );
}

// Same shape as MATCH_FIELDS, but the event embed is an INNER join so that
// `event.Status` can be filtered on. Only getOpenMatches needs this; every
// other read keeps the LEFT join so a match with no event still comes back.
const MATCH_FIELDS_WITH_REQUIRED_EVENT = MATCH_FIELDS.replace(
  "event:events!matches_event_id_fkey (",
  "event:events!matches_event_id_fkey!inner (",
);

// Live and halftime matches are read on their own, so they can never be pushed
// out by the limit. In one query ordered by start time, a busy morning's
// pending fixtures (up to 12 hours old) filled every slot and the home page
// featured "Up next" while a match was live. Live first, then pending by start.
const IN_PROGRESS_MATCH_LIMIT = 24;

export async function getOpenMatches(limit = 12, options = {}) {
  return getCachedQuery(
    `matches:open:${limit}`,
    async () => {
      const [inProgress, pending] = await Promise.all([
        supabase
          .from("matches")
          .select(MATCH_FIELDS_WITH_REQUIRED_EVENT)
          .in("status", IN_PROGRESS_STATUSES)
          // Applied in SQL so closed-event fixtures never consume the `limit`.
          .or(OPEN_EVENT_FILTER, { referencedTable: "event" })
          .order("start_time", { ascending: true })
          .limit(IN_PROGRESS_MATCH_LIMIT),
        supabase
          .from("matches")
          .select(MATCH_FIELDS_WITH_REQUIRED_EVENT)
          // Canonical codes only ("ready"/"pending" were never valid codes).
          .in("status", PENDING_STATUSES)
          .or(OPEN_EVENT_FILTER, { referencedTable: "event" })
          // A pending fixture whose start is over 12 hours past was never marked
          // played; leave it out here so it cannot use up the limit (the home page
          // would drop it anyway).
          .or(`start_time.is.null,start_time.gte.${new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString()}`)
          .order("start_time", { ascending: true })
          .limit(limit),
      ]);

      if (inProgress.error) {
        throw fromSupabaseError(inProgress.error, "Failed to load open matches");
      }
      if (pending.error) {
        throw fromSupabaseError(pending.error, "Failed to load open matches");
      }

      return [...(inProgress.data ?? []), ...(pending.data ?? [])];
    },
    { ttlMs: OPEN_MATCHES_CACHE_TTL_MS, forceRefresh: Boolean(options.forceRefresh) },
  );
}

export async function getMatchesByEvent(eventId, limit = 24, options = {}) {
  const { includeFinished = true, forceRefresh = false } = options;

  return getCachedQuery(
    `matches:event:${eventId}:limit=${limit}:includeFinished=${includeFinished}`,
    async () => {
      const buildQuery = () => {
        let query = supabase
          .from("matches")
          .select(MATCH_FIELDS)
          .eq("event_id", eventId)
          .order("start_time", { ascending: true })
          // Unique tie-break, so paging cannot repeat or skip a match.
          .order("id", { ascending: true });

        // Exclude every closed status, not just the concluded ones. Forfeits and
        // cancellations are the oldest rows, so leaving them to a client-side
        // filter let them fill the limit window and push the newest fixtures out.
        if (!includeFinished) {
          query = query.not("status", "in", `(${CLOSED_STATUSES.join(",")})`);
        }
        return query;
      };

      // `limit = null` fetches every row, paged past Supabase's 1000-row cap;
      // every page that shows an event's results or standings passes it, so a
      // big event is never cut short.
      const { data, error } =
        limit != null ? await buildQuery().limit(limit) : await selectAllRows(buildQuery);

      if (error) {
        throw fromSupabaseError(error, "Failed to load matches for event");
      }

      return data ?? [];
    },
    forceRefresh ? { ttlMs: 0, staleWhileRevalidate: false } : { ttlMs: EVENT_MATCHES_CACHE_TTL_MS },
  );
}

export async function getRecentMatchesWithMedia(limit = 5, options = {}) {
  return getCachedQuery(
    `matches:recent-with-media:${limit}`,
    async () => {
      const { data, error } = await supabase
        .from("matches")
        .select(MATCH_FIELDS)
        .or("has_media.eq.true,media_url.not.is.null,media_link.not.is.null")
        .order("start_time", { ascending: false })
        .limit(limit);

      if (error) {
        throw fromSupabaseError(error, "Failed to load recent matches with media");
      }

      return data ?? [];
    },
    { ttlMs: RECENT_MATCHES_CACHE_TTL_MS, forceRefresh: Boolean(options.forceRefresh) },
  );
}

export async function getRecentFinalMatches(limit = 16, options = {}) {
  return getCachedQuery(
    `matches:recent-finals:${limit}`,
    async () => {
      const { data, error } = await supabase
        .from("matches")
        .select(MATCH_FIELDS)
        .in("status", CONCLUDED_STATUSES)
        .order("start_time", { ascending: false })
        .limit(limit);

      if (error) {
        throw fromSupabaseError(error, "Failed to load recent final matches");
      }

      return data ?? [];
    },
    { ttlMs: RECENT_MATCHES_CACHE_TTL_MS, forceRefresh: Boolean(options.forceRefresh) },
  );
}

export async function getMatchById(matchId) {
  const { data, error } = await supabase
    .from("matches")
    .select(MATCH_FIELDS)
    .eq("id", matchId)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to load match");
  }

  return data || null;
}

export async function createMatch(payload = {}) {
  if (!payload.eventId) {
    throw new Error("Event ID is required to create a match.");
  }

  const insertPayload = {
    event_id: payload.eventId,
    division_id: payload.divisionId || null,
    pool_id: payload.poolId || null,
    venue_id: payload.venueId || null,
    team_a: payload.teamAId || null,
    team_b: payload.teamBId || null,
    starting_team_id: payload.startingTeamId || null,
    abba_pattern:
      typeof payload.abbaPattern === "string" && payload.abbaPattern.trim()
        ? payload.abbaPattern.trim()
        : null,
    status:
      typeof payload.status === "string" && payload.status.trim()
        ? payload.status.trim()
        : "scheduled",
    start_time: payload.startTime || null,
    score_a: Number.isInteger(payload.scoreA) ? payload.scoreA : 0,
    score_b: Number.isInteger(payload.scoreB) ? payload.scoreB : 0,
    captains_confirmed: Boolean(payload.captainsConfirmed),
    confirmed_at: payload.confirmedAt || null,
    team_a_confirmed_at: payload.teamAConfirmedAt || null,
    team_a_confirmed_by: payload.teamAConfirmedBy || null,
    team_b_confirmed_at: payload.teamBConfirmedAt || null,
    team_b_confirmed_by: payload.teamBConfirmedBy || null,
    scorekeeper: payload.scorekeeperId || null,
  };

  if (payload.mediaLink) {
    insertPayload.media_link = payload.mediaLink;
  }

  const { data, error } = await supabase
    .from("matches")
    .insert(insertPayload)
    .select(MATCH_FIELDS)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to create match");
  }

  // INSERT is gated by `match_insert` the same way UPDATE is by `match_update`,
  // and a rejected insert likewise returns no error and no row.
  if (!data) {
    throw new Error(
      "Create match did not apply. You may not have permission to create " +
        "matches in this event.",
    );
  }

  if (data.event_id) {
    invalidateCachedQueries(`matches:event:${data.event_id}`);
  }
  invalidateCachedQueries("matches:open");
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:recent-finals");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");

  return data;
}

export async function updateMatch(matchId, payload = {}) {
  if (!matchId) {
    throw new Error("Match ID is required to update a match.");
  }

  const updatePayload = {};

  if ("divisionId" in payload) updatePayload.division_id = payload.divisionId || null;
  if ("poolId" in payload) updatePayload.pool_id = payload.poolId || null;
  if ("venueId" in payload) updatePayload.venue_id = payload.venueId || null;
  if ("startTime" in payload) updatePayload.start_time = payload.startTime || null;
  if ("teamAId" in payload) updatePayload.team_a = payload.teamAId || null;
  if ("teamBId" in payload) updatePayload.team_b = payload.teamBId || null;
  if ("scoreA" in payload) updatePayload.score_a = payload.scoreA;
  if ("scoreB" in payload) updatePayload.score_b = payload.scoreB;
  if ("captainsConfirmed" in payload) updatePayload.captains_confirmed = Boolean(payload.captainsConfirmed);
  if ("confirmedAt" in payload) updatePayload.confirmed_at = payload.confirmedAt || null;
  // Per-team captain confirmations (captain portal). captains_confirmed is
  // derived from these by the caller, so pass all of them together.
  if ("teamAConfirmedAt" in payload) updatePayload.team_a_confirmed_at = payload.teamAConfirmedAt || null;
  if ("teamAConfirmedBy" in payload) updatePayload.team_a_confirmed_by = payload.teamAConfirmedBy || null;
  if ("teamBConfirmedAt" in payload) updatePayload.team_b_confirmed_at = payload.teamBConfirmedAt || null;
  if ("teamBConfirmedBy" in payload) updatePayload.team_b_confirmed_by = payload.teamBConfirmedBy || null;
  if ("scorekeeperId" in payload) updatePayload.scorekeeper = payload.scorekeeperId || null;
  if ("startingTeamId" in payload) updatePayload.starting_team_id = payload.startingTeamId || null;
  if ("abbaPattern" in payload) updatePayload.abba_pattern = payload.abbaPattern || null;
  if ("mediaLink" in payload) updatePayload.media_link = payload.mediaLink ?? null;
  if ("status" in payload) {
    updatePayload.status =
      typeof payload.status === "string" && payload.status.trim()
        ? payload.status.trim()
        : "scheduled";
  }

  const { data, error } = await supabase
    .from("matches")
    .update(updatePayload)
    .eq("id", matchId)
    .select(MATCH_FIELDS)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to update match");
  }

  const applied = assertWriteApplied(data, matchId, "Update match");

  if (applied.event_id) {
    invalidateCachedQueries(`matches:event:${applied.event_id}`);
  }
  invalidateCachedQueries("matches:open");
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");

  return applied;
}

export async function deleteMatch(matchId) {
  if (!matchId) {
    throw new Error("Match ID is required to delete a match.");
  }

  const { data: existing, error: loadError } = await supabase
    .from("matches")
    .select("id, event_id")
    .eq("id", matchId)
    .maybeSingle();

  if (loadError) {
    throw new Error(loadError.message || "Failed to load match before deletion");
  }

  const { error } = await supabase.from("matches").delete().eq("id", matchId);

  if (error) {
    throw fromSupabaseError(error, "Failed to delete match");
  }

  if (existing?.event_id) {
    invalidateCachedQueries(`matches:event:${existing.event_id}`);
  }
  invalidateCachedQueries("matches:open");
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:recent-finals");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");

  return existing || null;
}

// Accepts the canonical codes. The match_status lookup table's "Initialized"
// row was renamed to lowercase "initialized" — any write of the old
// capitalised literal now violates the FK, so always fall back to the
// MATCH_STATUS constant rather than a hardcoded string.
const MATCH_STATUS_CODES = new Set(ALL_STATUS_CODES);

/**
 * A write that matched no rows is almost always RLS, not a missing match.
 *
 * `matches` has a permissive `SELECT ... USING (true)` policy but gates UPDATE
 * behind `match_update` / `has_event_permission('match_update', event_id)`.
 * Postgres does not error when an UPDATE's USING clause excludes the row — it
 * simply updates nothing, so PostgREST returns no error and no row. Returning
 * `null` (or, worse, re-reading the untouched row and returning that) turns a
 * rejected write into what looks like a successful one: the caller sees a
 * perfectly good match record that still holds its old values.
 */
function assertWriteApplied(data, matchId, action) {
  if (data) return data;
  throw new Error(
    `${action} did not apply to match ${matchId}. The match may not exist, or your ` +
      "role may be missing the match_update permission for this event " +
      "(a role can hold match_insert for scoring without also holding match_update).",
  );
}

export async function initialiseMatch(matchId, payload) {
  const desiredStatus = MATCH_STATUS_CODES.has(payload.status)
    ? payload.status
    : MATCH_STATUS.INITIALIZED;

  const updatePayload = {
    start_time: payload.start_time,
    starting_team_id: payload.starting_team_id,
    abba_pattern: payload.abba_pattern,
    status: desiredStatus,
  };

  if (payload.scorekeeper) {
    updatePayload.scorekeeper = payload.scorekeeper;
  }

  const { data, error } = await supabase
    .from("matches")
    .update(updatePayload)
    .eq("id", matchId)
    .select(MATCH_FIELDS)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to initialise match");
  }

  // No re-read fallback here. It previously returned getMatchById(matchId) when
  // the update matched nothing — but SELECT is world-readable while UPDATE is
  // not, so that path reliably succeeded and handed back the *un-initialised*
  // row. The console then opened on a match that was never written.
  const applied = assertWriteApplied(data, matchId, "Initialise match");

  if (applied.event_id) {
    invalidateCachedQueries(`matches:event:${applied.event_id}`);
  }
  invalidateCachedQueries("matches:open");
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");
  return applied;
}

export async function updateMatchStatus(matchId, nextStatus = "finished") {
  const status = MATCH_STATUS_CODES.has(nextStatus) ? nextStatus : "finished";
  const { data, error } = await supabase
    .from("matches")
    .update({ status })
    .eq("id", matchId)
    .select(MATCH_FIELDS)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to update match status");
  }

  const applied = assertWriteApplied(data, matchId, "Update match status");

  if (applied.event_id) {
    invalidateCachedQueries(`matches:event:${applied.event_id}`);
  }
  invalidateCachedQueries("matches:open");
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");

  return applied;
}

export async function updateMatchParticipants(matchId, payload = {}) {
  if (!matchId) {
    throw new Error("Match ID is required to update participants.");
  }

  const updatePayload = {
    team_a: payload.teamAId || null,
    team_b: payload.teamBId || null,
  };

  const { data, error } = await supabase
    .from("matches")
    .update(updatePayload)
    .eq("id", matchId)
    .select(MATCH_FIELDS)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to update match participants");
  }

  const applied = assertWriteApplied(data, matchId, "Update match participants");

  if (applied.event_id) {
    invalidateCachedQueries(`matches:event:${applied.event_id}`);
  }
  invalidateCachedQueries("matches:open");
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");

  return applied;
}

export async function updateMatchMediaLink(matchId, mediaPayload) {
  if (!matchId) {
    throw new Error("Match ID is required to update media link.");
  }

  const { data, error } = await supabase
    .from("matches")
    .update({ media_link: mediaPayload ?? null })
    .eq("id", matchId)
    .select(MATCH_FIELDS)
    .maybeSingle();

  if (error) {
    throw fromSupabaseError(error, "Failed to update match media link");
  }

  const applied = assertWriteApplied(data, matchId, "Update match media link");

  if (applied.event_id) {
    invalidateCachedQueries(`matches:event:${applied.event_id}`);
  }
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("matches:recent-with-media");
  invalidateCachedQueries("matches:ids");
  invalidateCachedQueries("teams:matches");

  return applied;
}

export async function getMatchesByIds(ids = []) {
  const uniqueIds = Array.from(
    new Set(
      (ids || [])
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter((id) => id.length > 0),
    ),
  );

  if (!uniqueIds.length) {
    return [];
  }

  return getCachedQuery(
    `matches:ids:${uniqueIds.join(",")}`,
    async () => {
      const { data, error } = await selectAllRowsForIds(uniqueIds, (chunk) =>
        supabase.from("matches").select(MATCH_FIELDS).in("id", chunk).order("id", { ascending: true })
      );

      if (error) {
        throw fromSupabaseError(error, "Failed to load matches by id");
      }

      const rows = data ?? [];
      const lookup = new Map(rows.map((row) => [row.id, row]));
      return uniqueIds.map((id) => lookup.get(id)).filter(Boolean);
    },
    { ttlMs: MATCH_IDS_CACHE_TTL_MS },
  );
}

