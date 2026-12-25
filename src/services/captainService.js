import { supabase } from "./supabaseClient";
import { invalidateCachedQueries } from "../utils/queryCache";
import { describeError, fromSupabaseError, isNetworkError, isOffline } from "../utils/errorMessages";
import { selectAllRowsForIds } from "./fetchAllRows";
import { isConcludedStatus } from "../constants/statusCodes";
import { dedupeSpiritRows } from "../utils/spirit";

/**
 * Captain portal data access.
 *
 * Reads go straight to the tables (public RLS allows them). Both writes go
 * through SECURITY DEFINER functions (see
 * supabase/migrations/20261007000000_captain_match_confirmation.sql) because
 * captains hold no match permissions and RLS would reject a direct insert. The
 * functions — not this file — enforce team access and the confirmation lock;
 * the helpers below only mirror those rules so the UI can explain them.
 *
 * Deliberately uncached: a captain confirms and immediately expects to see the
 * other side's state, and the lists are one team's fixtures in one event.
 */

const CAPTAIN_MATCH_FIELDS = `
  id,
  event_id,
  division_id,
  pool_id,
  start_time,
  status,
  score_a,
  score_b,
  captains_confirmed,
  confirmed_at,
  team_a_confirmed_at,
  team_b_confirmed_at,
  venue:venues!matches_venue_id_fkey (id, name),
  team_a:teams!matches_team_a_fkey (id, name, short_name),
  team_b:teams!matches_team_b_fkey (id, name, short_name)
`;

const SPIRIT_FIELDS =
  "id, match_id, rated_team_id, rules_knowledge, fouls_contact, self_control, positive_attitude, communication, total, comments, submitted_by, submitted_at, is_final";

/** Every match `teamId` plays in `eventId`, kick-off order. */
export async function getTeamMatchesForEvent(eventId, teamId) {
  if (!eventId || !teamId) return [];

  const { data, error } = await supabase
    .from("matches")
    .select(CAPTAIN_MATCH_FIELDS)
    .eq("event_id", eventId)
    .or(`team_a.eq.${teamId},team_b.eq.${teamId}`)
    .order("start_time", { ascending: true, nullsFirst: false });

  if (error) {
    throw fromSupabaseError(error, "Unable to load your team's matches.");
  }
  return data ?? [];
}

/**
 * Latest final spirit row per (match, rated team) for the given matches, as a
 * Map keyed `${matchId}:${ratedTeamId}`. Collapsing duplicates the same way as
 * the public spirit tables keeps the portal showing what those pages count.
 */
export async function getSpiritScoresForMatches(matchIds) {
  const ids = (matchIds || []).filter(Boolean);
  if (!ids.length) return new Map();

  const read = (fields) =>
    selectAllRowsForIds(ids, (chunk) =>
      supabase
        .from("spirit_scores")
        .select(fields)
        .in("match_id", chunk)
        .eq("is_final", true)
        .order("id", { ascending: true })
    );

  let { data, error } = await read(SPIRIT_FIELDS);
  // `submitted_by` only labels a score entered from another account. If the
  // API may not read that column, read without it rather than fail the portal.
  if (error && /submitted_by|permission denied|42501/i.test(`${error.message || ""} ${error.code || ""}`)) {
    ({ data, error } = await read(SPIRIT_FIELDS.replace("submitted_by, ", "")));
  }

  if (error) {
    throw fromSupabaseError(error, "Unable to load spirit scores.");
  }

  const byKey = new Map();
  dedupeSpiritRows(data ?? []).forEach((row) => {
    byKey.set(`${row.match_id}:${row.rated_team_id}`, row);
  });
  return byKey;
}

/**
 * A failure worded for a captain. The captain functions raise their own
 * sentences (code P0001, e.g. a locked score), which are shown as they are; a
 * permission refusal and a lost connection get plain words; anything else
 * goes through describeError, which never shows a bare driver message.
 */
export function describeCaptainError(error, action) {
  if (isOffline() || isNetworkError(error)) {
    return describeError(error, { action });
  }
  const code = error?.code ? String(error.code) : "";
  const message = String(error?.message || "").trim();
  if (code === "P0001" && message) return message;
  if (code === "42501" || /row-level security|permission denied/i.test(message)) {
    return "You don't have captain access for this team. Ask your tournament director to check your access.";
  }
  return describeError(error, { action });
}

function invalidateAfterCaptainWrite(match) {
  if (match?.event_id) {
    invalidateCachedQueries(`matches:event:${match.event_id}`);
    invalidateCachedQueries(`spirit-scores:event:${match.event_id}`);
  }
  invalidateCachedQueries("matches:recent");
  invalidateCachedQueries("teams:matches");
}

/**
 * Save the spirit score `actingTeamId` gives its opponent. Updates the existing
 * row if there is one, so "add" and "update" are the same call.
 *
 * @param {object} match  needs `id` and `event_id`
 * @param {string} actingTeamId  the captain's own team
 * @param {{rules_knowledge:number, fouls_contact:number, self_control:number,
 *          positive_attitude:number, communication:number, comments?:string}} scores
 */
export async function saveCaptainSpiritScore(match, actingTeamId, scores) {
  const { data, error } = await supabase.rpc("captain_save_spirit_score", {
    target_match_id: match.id,
    acting_team_id: actingTeamId,
    p_rules_knowledge: scores.rules_knowledge,
    p_fouls_contact: scores.fouls_contact,
    p_self_control: scores.self_control,
    p_positive_attitude: scores.positive_attitude,
    p_communication: scores.communication,
    p_comments: scores.comments ?? null,
  });

  if (error) {
    throw fromSupabaseError(error, "Unable to save the spirit score.");
  }
  invalidateAfterCaptainWrite(match);
  return data;
}

/** Confirm the result on behalf of `actingTeamId`. Returns the new confirmation state. */
export async function confirmMatchResult(match, actingTeamId) {
  const { data, error } = await supabase.rpc("captain_confirm_match_result", {
    target_match_id: match.id,
    acting_team_id: actingTeamId,
  });

  if (error) {
    throw fromSupabaseError(error, "Unable to confirm the result.");
  }
  invalidateAfterCaptainWrite(match);
  return Array.isArray(data) ? data[0] ?? null : data;
}

/**
 * Whether either captain has confirmed this match's result, which freezes the
 * spirit score that side gave. Read fresh (uncached) right before an official
 * submits spirit scores on /spirit-scores, so a confirmed captain's score is
 * not overwritten. Returns null when the read fails, and callers then carry
 * on as before rather than block the form.
 */
export async function getMatchConfirmationState(matchId) {
  if (!matchId) return null;
  try {
    const { data, error } = await supabase
      .from("matches")
      .select("captains_confirmed, confirmed_at, team_a_confirmed_at, team_b_confirmed_at")
      .eq("id", matchId)
      .maybeSingle();
    if (error || !data) return null;
    const legacy = data.captains_confirmed ? data.confirmed_at || true : null;
    return {
      teamAConfirmed: Boolean(data.team_a_confirmed_at || legacy),
      teamBConfirmed: Boolean(data.team_b_confirmed_at || legacy),
    };
  } catch {
    return null;
  }
}

/** Which side of the match `teamId` is on: "a", "b", or null. */
export function teamSideOf(match, teamId) {
  if (!match || !teamId) return null;
  if (String(match.team_a?.id) === String(teamId)) return "a";
  if (String(match.team_b?.id) === String(teamId)) return "b";
  return null;
}

/**
 * Everything the portal needs to render one match from `teamId`'s point of
 * view. Mirrors the checks in the SQL functions; the server stays authoritative.
 */
export function describeCaptainMatch(match, teamId, spiritByKey, currentUserId = null) {
  const side = teamSideOf(match, teamId);
  const own = side === "a" ? match.team_a : match.team_b;
  const opponent = side === "a" ? match.team_b : match.team_a;
  const ownScore = side === "a" ? match.score_a : match.score_b;
  const opponentScore = side === "a" ? match.score_b : match.score_a;

  // Matches confirmed before per-team confirmation existed carry only
  // captains_confirmed + confirmed_at: both sides read as confirmed then, the
  // same rule as the TD match editor (getTeamConfirmations).
  const legacyConfirmedAt = match.captains_confirmed ? match.confirmed_at || null : null;
  const ownConfirmedAt =
    (side === "a" ? match.team_a_confirmed_at : match.team_b_confirmed_at) || legacyConfirmedAt;
  const opponentConfirmedAt =
    (side === "a" ? match.team_b_confirmed_at : match.team_a_confirmed_at) || legacyConfirmedAt;
  const fullyConfirmed = Boolean(match.captains_confirmed);

  const spiritGiven = opponent?.id ? spiritByKey?.get(`${match.id}:${opponent.id}`) ?? null : null;
  const spiritReceived = own?.id ? spiritByKey?.get(`${match.id}:${own.id}`) ?? null : null;

  const concluded = isConcludedStatus(match.status);
  const locked = fullyConfirmed || Boolean(ownConfirmedAt);

  let confirmBlocker = null;
  if (locked) confirmBlocker = null;
  else if (!opponent?.id) confirmBlocker = "Opponent not set yet";
  else if (!concluded) confirmBlocker = "Match not completed yet";
  else if (!spiritGiven) confirmBlocker = "Give your spirit score first";

  return {
    side,
    own,
    opponent,
    ownScore: Number.isFinite(ownScore) ? ownScore : 0,
    opponentScore: Number.isFinite(opponentScore) ? opponentScore : 0,
    ownConfirmedAt,
    opponentConfirmedAt,
    fullyConfirmed,
    concluded,
    locked,
    spiritGiven,
    // The score "given" was entered from another account (match officials on
    // /spirit-scores, or a team-mate), so the captain knows it is not theirs.
    spiritGivenByOther: Boolean(
      spiritGiven?.submitted_by && currentUserId && String(spiritGiven.submitted_by) !== String(currentUserId),
    ),
    spiritReceived,
    canEditSpirit: !locked && Boolean(opponent?.id),
    canConfirm: !locked && !confirmBlocker,
    confirmBlocker,
  };
}

/*
 * Team crew: captains add their own extra captains and scorekeepers
 * (docs/captain-crew.sql). Accounts are never listed: a captain pastes a full
 * name or an email and gets found / ambiguous / not found.
 */

/** Look up one account by exact full name or email. Returns { status, userId, fullName }. */
export async function findCrewAccount(eventId, teamId, query) {
  const { data, error } = await supabase.rpc("captain_find_account", {
    p_event_id: eventId,
    p_team_id: teamId,
    p_query: query,
  });
  if (error) throw fromSupabaseError(error, "Unable to check that account.");
  const row = Array.isArray(data) ? data[0] : data;
  return {
    status: row?.status || "not_found",
    userId: row?.user_id || null,
    fullName: row?.full_name || "",
  };
}

/** The team's captains and the scorekeepers its captains added. */
export async function getTeamCrew(eventId, teamId) {
  const { data, error } = await supabase.rpc("captain_list_crew", {
    p_event_id: eventId,
    p_team_id: teamId,
  });
  if (error) throw fromSupabaseError(error, "Unable to load your team's captains and scorekeepers.");
  return (data || []).map((row) => ({
    role: row.role,
    userId: row.user_id,
    fullName: row.full_name || "",
    isSelf: Boolean(row.is_self),
  }));
}

/** role: "captain" | "scorekeeper" */
export async function addTeamCrew(eventId, teamId, userId, role) {
  const { error } = await supabase.rpc("captain_add_crew", {
    p_event_id: eventId,
    p_team_id: teamId,
    p_user_id: userId,
    p_role: role,
  });
  if (error) throw fromSupabaseError(error, "Unable to add them.");
}

export async function removeTeamCrew(eventId, teamId, userId, role) {
  const { error } = await supabase.rpc("captain_remove_crew", {
    p_event_id: eventId,
    p_team_id: teamId,
    p_user_id: userId,
    p_role: role,
  });
  if (error) throw fromSupabaseError(error, "Unable to remove them.");
}
