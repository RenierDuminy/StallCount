import { supabase } from "./supabaseClient";
import { selectAllRowsForIds } from "./fetchAllRows";
import { fromSupabaseError } from "../utils/errorMessages";
import { sortPlayersByName } from "../utils/playerList";

/**
 * Match MVPs (docs/match-mvps.sql, applied by hand).
 *
 * Each team names the opponent's MVP(s), like the spirit score it gives. One
 * `match_mvps` row per award; `team_id` is the team the award is FOR. Which
 * awards an event uses is `events.rules.mvp.mode`:
 *   "none"                 no MVPs (also when the key is missing)
 *   "per_team"             one MVP per team (category "open")
 *   "per_team_by_gender"   a male and a female MVP per team
 * or, with mode "none" and `rules.mvp.spiritMvp` true, a Spirit MVP only (any
 * gender; docs/match-mvps-spirit.sql). The four settings are exclusive (user's
 * decision, 2026-12-18). A player may hold the Spirit MVP and a
 * playing MVP in the same match. The database refuses a category the event's mode does not use, a player not
 * on that team's roster for the event, and a male/female pick of the other
 * gender (a player with no gender on file is accepted for either).
 */

export const MVP_MODES = {
  NONE: "none",
  PER_TEAM: "per_team",
  PER_TEAM_BY_GENDER: "per_team_by_gender",
};

// `option` is the short name on the popup's option buttons, `badge` the
// letter in the MVP list (MvpAwards).
const CATEGORIES_BY_MODE = {
  [MVP_MODES.PER_TEAM]: [{ key: "open", label: "MVP", option: "MVP", badge: "★", gender: null }],
  [MVP_MODES.PER_TEAM_BY_GENDER]: [
    { key: "male", label: "Male MVP", option: "Male", badge: "M", gender: "M" },
    { key: "female", label: "Female MVP", option: "Female", badge: "F", gender: "F" },
  ],
};
const SPIRIT_CATEGORY = { key: "spirit", label: "Spirit MVP", option: "Spirit", badge: "S", gender: null };

const CATEGORY_LABELS = { open: "MVP", male: "Male MVP", female: "Female MVP", spirit: "Spirit MVP" };

/** Display order of awards, wherever they are listed. */
export const MVP_CATEGORY_ORDER = ["open", "male", "female", "spirit"];

/**
 * The event's MVP setting, read from its rules: `{ mode, spirit }`. Keep in
 * step with match_mvps_validate (docs/match-mvps-spirit.sql) and the wizard's
 * convertLegacyMvpRules.
 */
export function getMvpConfig(rules) {
  const stored = rules?.mvp || {};
  const mode = CATEGORIES_BY_MODE[stored.mode] ? stored.mode : MVP_MODES.NONE;
  // A playing MVP wins: spiritMvp counts only when there is none.
  const spirit = mode === MVP_MODES.NONE && stored.spiritMvp === true;
  return { mode, spirit };
}

/** The awards an event uses, in display order. Empty when MVPs are off. */
export function getMvpCategories(config) {
  const base = CATEGORIES_BY_MODE[config?.mode] || [];
  return config?.spirit ? [...base, SPIRIT_CATEGORY] : base;
}

export function mvpCategoryLabel(category) {
  return CATEGORY_LABELS[category] || "MVP";
}

/** Whether a player may be picked for a category (unknown gender: either). */
export function playerFitsCategory(player, category) {
  if (!category?.gender) return true;
  return !player?.gender_code || player.gender_code === category.gender;
}

/** The event's MVP setting (`{ mode, spirit }`), read fresh. */
export async function getEventMvpConfig(eventId) {
  if (!eventId) return getMvpConfig(null);
  const { data, error } = await supabase.from("events").select("rules").eq("id", eventId).maybeSingle();
  if (error) {
    throw fromSupabaseError(error, "Unable to load the event's MVP setting.");
  }
  return getMvpConfig(data?.rules);
}

/**
 * A team's roster for an event, as MVP candidates: { id, name, jersey_number,
 * gender_code }, alphabetical (the house order for player lists).
 */
export async function getMvpCandidates(eventId, teamId) {
  if (!eventId || !teamId) return [];
  const { data, error } = await supabase
    .from("team_roster")
    .select("player:player(id, name, jersey_number, gender_code)")
    .eq("event_id", eventId)
    .eq("team_id", teamId);
  if (error) {
    throw fromSupabaseError(error, "Unable to load the roster.");
  }
  return sortPlayersByName((data ?? []).map((row) => row.player).filter(Boolean));
}

/**
 * The MVPs of the given matches, as a Map keyed `${matchId}:${teamId}` (the
 * team the awards are for) whose value maps category → { player_id, player }.
 * Empty when the table does not exist yet (SQL not applied).
 */
export async function getMatchMvps(matchIds) {
  const ids = (matchIds || []).filter(Boolean);
  const byKey = new Map();
  if (!ids.length) return byKey;

  const { data, error } = await selectAllRowsForIds(ids, (chunk) =>
    supabase
      .from("match_mvps")
      .select("id, match_id, team_id, category, player_id, submitted_at, player:player(id, name, jersey_number)")
      .in("match_id", chunk)
      .order("id", { ascending: true }),
  );

  if (error) {
    if (isMissingTable(error)) return byKey;
    throw fromSupabaseError(error, "Unable to load MVPs.");
  }

  (data ?? []).forEach((row) => {
    const key = `${row.match_id}:${row.team_id}`;
    if (!byKey.has(key)) byKey.set(key, {});
    byKey.get(key)[row.category] = row;
  });
  return byKey;
}

/** `{ category: playerId }` for one team's awards in a getMatchMvps result. */
export function mvpSelection(mvpsByKey, matchId, teamId) {
  const awards = mvpsByKey?.get(`${matchId}:${teamId}`) || {};
  return Object.fromEntries(Object.entries(awards).map(([category, row]) => [category, row.player_id]));
}

function isMissingTable(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /42P01|PGRST205|match_mvps/i.test(text) && /does not exist|could not find|schema cache/i.test(text);
}

/**
 * Captain path: replace the MVPs `actingTeamId` gives its opponent.
 * `selection` is `{ category: playerId }`; a blank pick clears that award.
 */
export async function saveCaptainMatchMvps(match, actingTeamId, selection) {
  const awards = Object.entries(selection || {})
    .filter(([, playerId]) => playerId)
    .map(([category, playerId]) => ({ category, player_id: playerId }));

  const { data, error } = await supabase.rpc("captain_save_match_mvps", {
    target_match_id: match.id,
    acting_team_id: actingTeamId,
    p_awards: awards,
  });
  if (error) {
    throw fromSupabaseError(error, "Unable to save the MVPs.");
  }
  return data;
}

/**
 * Match officials' path (/spirit-scores): set the awards for one team.
 * `selection` is `{ category: playerId }` over every category the event uses;
 * a blank pick removes that award. Every write is read back, because a write
 * refused by RLS otherwise succeeds with no rows.
 */
export async function saveOfficialMatchMvps(matchId, teamId, selection, { submittedBy = null } = {}) {
  const entries = Object.entries(selection || {});
  const cleared = entries.filter(([, playerId]) => !playerId).map(([category]) => category);
  const chosen = entries.filter(([, playerId]) => playerId);

  if (cleared.length) {
    const { error } = await supabase
      .from("match_mvps")
      .delete()
      .eq("match_id", matchId)
      .eq("team_id", teamId)
      .in("category", cleared);
    if (error) throw fromSupabaseError(error, "Unable to clear the MVP.");
  }

  if (chosen.length) {
    const rows = chosen.map(([category, playerId]) => ({
      match_id: matchId,
      team_id: teamId,
      category,
      player_id: playerId,
      submitted_by: submittedBy,
      submitted_at: new Date().toISOString(),
    }));
    const { data, error } = await supabase
      .from("match_mvps")
      .upsert(rows, { onConflict: "match_id,team_id,category" })
      .select("id");
    if (error) throw fromSupabaseError(error, "Unable to save the MVPs.");
    if ((data ?? []).length !== rows.length) {
      throw new Error("MVPs were not saved: you may not have permission to change them.");
    }
  }
}
