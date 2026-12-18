// Primary and secondary scorekeepers (TODO §25; SQL in
// docs/scorekeeper-roles.sql, applied by hand). The console reaches these
// through its backend (scorekeeperBackend.js), never directly.
//
// Until that SQL is applied the three functions do not exist: every call here
// then reports `supported: false`, and the console behaves as it always did
// (everyone may add entries; the database decides nothing new).
import { supabase } from "./supabaseClient";
import { fromSupabaseError } from "../utils/errorMessages";

function isMissingFunction(error) {
  const code = String(error?.code || "");
  if (code === "PGRST202" || code === "42883") return true;
  return /could not find the function|function .* does not exist/i.test(String(error?.message || ""));
}

/**
 * Opens the match for scoring (and is the heartbeat while it stays open).
 * The first person to open a match with no scorekeeper becomes its primary.
 * Returns `{ supported, primaryId, isStaff }`.
 */
export async function joinMatchScoring(matchId) {
  const { data, error } = await supabase.rpc("join_match_scoring", { p_match_id: matchId });
  if (error) {
    if (isMissingFunction(error)) return { supported: false, primaryId: null, isStaff: false };
    throw fromSupabaseError(error, "Failed to join scoring");
  }
  return {
    supported: true,
    primaryId: data?.primary ?? null,
    isStaff: Boolean(data?.staff),
  };
}

/**
 * Who is primary on the match and whether the rules bind the signed-in user,
 * without joining it (the setup page, before initialising). Same shape as
 * `joinMatchScoring`.
 */
export async function getMatchScoringRole(matchId) {
  const { data, error } = await supabase.rpc("get_match_scoring_role", { p_match_id: matchId });
  if (error) {
    if (isMissingFunction(error)) return { supported: false, primaryId: null, isStaff: false };
    throw fromSupabaseError(error, "Failed to read the scoring role");
  }
  return { supported: true, primaryId: data?.primary ?? null, isStaff: Boolean(data?.staff) };
}

/** Makes the signed-in user the primary scorekeeper of the match. */
export async function takeOverScoring(matchId) {
  const { error } = await supabase.rpc("take_over_scoring", { p_match_id: matchId });
  if (error) throw fromSupabaseError(error, "Failed to take over scoring");
}

/**
 * Everyone who has had the match open in the console, primary first:
 * `{ userId, name, isPrimary, isYou, joinedAt, lastSeenAt, primarySince,
 * tookOverFrom, entries }`. Null when the SQL is not applied.
 */
export async function getMatchScorekeepers(matchId) {
  const { data, error } = await supabase.rpc("get_match_scorekeepers", { p_match_id: matchId });
  if (error) {
    if (isMissingFunction(error)) return null;
    throw fromSupabaseError(error, "Failed to load scorekeepers");
  }
  return (data || []).map((row) => ({
    userId: row.user_id,
    name: row.full_name || null,
    isPrimary: Boolean(row.is_primary),
    isYou: Boolean(row.is_you),
    joinedAt: row.joined_at || null,
    lastSeenAt: row.last_seen_at || null,
    primarySince: row.primary_since || null,
    tookOverFrom: row.took_over_from || null,
    entries: Number(row.entries) || 0,
  }));
}

let channelGeneration = 0;

/**
 * Live changes to one match while it is open in the console: its log rows
 * and its match row. Handlers get the raw table rows (no embeds):
 *   onLogUpsert(row)    an inserted or changed match_logs row of this match
 *   onLogDelete(id)     a deleted match_logs row (any match: deletes carry
 *                       only the id, so the caller checks it is one of its own)
 *   onMatchUpdate(row)  the match row after a change
 *   onStatus(status)    the channel status ("SUBSCRIBED", "CHANNEL_ERROR", ...)
 * Returns a function that closes the channel.
 */
export function subscribeMatchScoring(matchId, handlers = {}) {
  if (!matchId) return () => {};
  channelGeneration += 1;
  const channel = supabase
    // Named per call, so a resubscribe is never handed the old channel.
    .channel(`scorekeeper:match:${matchId}:${channelGeneration}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "match_logs", filter: `match_id=eq.${matchId}` },
      (payload) => {
        if (payload?.new) handlers.onLogUpsert?.(payload.new);
      }
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "match_logs", filter: `match_id=eq.${matchId}` },
      (payload) => {
        if (payload?.new) handlers.onLogUpsert?.(payload.new);
      }
    )
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "match_logs" }, (payload) => {
      const id = payload?.old?.id;
      if (id) handlers.onLogDelete?.(id);
    })
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "matches", filter: `id=eq.${matchId}` },
      (payload) => {
        if (payload?.new) handlers.onMatchUpdate?.(payload.new);
      }
    )
    .subscribe((status) => {
      handlers.onStatus?.(status);
    });
  return () => {
    try {
      supabase.removeChannel(channel);
    } catch (err) {
      console.error("[Scoring] Failed to close the match channel:", err);
    }
  };
}
