// Database rows -> public API objects.
//
// Every object the API returns is built here from an explicit list of fields,
// never by passing a row through. A column added to the database later (or a
// sensitive one such as player.birthday, matches.scorekeeper or
// spirit_scores.comments) therefore cannot leak: it is not public until a line
// here names it.

import { SITE_ORIGIN } from "../calendarFeed.js";
import { getForfeitWinnerSide } from "../standings.js";
import { toForfeitedBy, toPublicEventStatus, toPublicEventType, toPublicGender, toPublicMatchStatus } from "./vocab.js";

const text = (value) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || null;
};

const integer = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
};

const timestamp = (value) => {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

const dateOnly = (value) => {
  const raw = typeof value === "string" ? value.slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
};

const HEX_COLOUR = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;
const colour = (value) => (typeof value === "string" && HEX_COLOUR.test(value.trim()) ? value.trim() : null);

// ---------------------------------------------------------------------------
// Events, divisions, pools
// ---------------------------------------------------------------------------

export function toPublicEvent(event) {
  if (!event) return null;
  const slug = text(event.slug);
  return {
    id: event.id,
    slug,
    name: text(event.name),
    type: toPublicEventType(event.type),
    status: toPublicEventStatus(event),
    start_date: dateOnly(event.start_date),
    end_date: dateOnly(event.end_date),
    location: text(event.location),
    url: slug ? `${SITE_ORIGIN}/events/${slug}` : null,
  };
}

export const toPublicDivision = (division) =>
  division ? { id: division.id, name: text(division.name) } : null;

export const toPublicPool = (pool) => (pool ? { id: pool.id, name: text(pool.name) } : null);

// ---------------------------------------------------------------------------
// Teams, venues, players
// ---------------------------------------------------------------------------

export function toPublicTeam(team) {
  if (!team?.id) return null;
  return { id: team.id, name: text(team.name), short_name: text(team.short_name ?? team.shortName) };
}

/** A team with its colours, for team and event detail. */
export function toPublicTeamDetail(team) {
  const base = toPublicTeam(team);
  if (!base) return null;
  const attributes = team.attributes && typeof team.attributes === "object" ? team.attributes : {};
  const colours = {
    primary: colour(attributes.primaryColor),
    secondary: colour(attributes.secondaryColor),
    accent: colour(attributes.accentColor),
  };
  return {
    ...base,
    colours: Object.values(colours).some(Boolean) ? colours : null,
    url: `${SITE_ORIGIN}/teams/${team.id}`,
  };
}

export function toPublicVenue(venue) {
  if (!venue?.id) return null;
  const latitude = Number(venue.latitude);
  const longitude = Number(venue.longitude);
  return {
    id: venue.id,
    name: text(venue.name),
    city: text(venue.city),
    address: text(venue.location),
    latitude: venue.latitude === null || venue.latitude === undefined || !Number.isFinite(latitude) ? null : latitude,
    longitude:
      venue.longitude === null || venue.longitude === undefined || !Number.isFinite(longitude) ? null : longitude,
  };
}

export function toPublicPlayer(player) {
  if (!player?.id) return null;
  return {
    id: player.id,
    name: text(player.name),
    jersey_number: integer(player.jersey_number),
    gender: toPublicGender(player.gender_code),
  };
}

// ---------------------------------------------------------------------------
// Matches
// ---------------------------------------------------------------------------

/** "team_a" | "team_b" | null: who won, for a finished or forfeited match. */
function getWinner(match, status) {
  if (status === "forfeit") {
    const side = getForfeitWinnerSide(match);
    return side === "a" ? "team_a" : side === "b" ? "team_b" : null;
  }
  if (status !== "finished") return null;
  const a = integer(match.score_a);
  const b = integer(match.score_b);
  if (a === null || b === null || a === b) return null;
  return a > b ? "team_a" : "team_b";
}

/**
 * `roundName` is the bracket game's name ("Semifinal 1") when the match is a
 * playoff game. A forfeit carries no score (WFDF A7.3.5), so its scores are
 * null and `winner` / `forfeited_by` say what happened.
 */
export function toPublicMatch(match, { roundName = null } = {}) {
  if (!match) return null;
  const status = toPublicMatchStatus(match.status);
  const forfeit = status === "forfeit";
  const streamUrl = text(match.media_url);
  return {
    id: match.id,
    event_id: match.event_id ?? null,
    division_id: match.division_id ?? null,
    pool_id: match.pool_id ?? null,
    round_name: text(roundName),
    status,
    start_time: timestamp(match.start_time),
    team_a: toPublicTeam(match.team_a),
    team_b: toPublicTeam(match.team_b),
    score_a: forfeit ? null : integer(match.score_a),
    score_b: forfeit ? null : integer(match.score_b),
    winner: getWinner(match, status),
    forfeited_by: forfeit ? toForfeitedBy(match.status) : null,
    result_confirmed: Boolean(match.captains_confirmed),
    venue: toPublicVenue(match.venue),
    stream: streamUrl ? { provider: text(match.media_provider), url: streamUrl } : null,
    updated_at: timestamp(match.updated_at),
    url: `${SITE_ORIGIN}/matches/${match.id}`,
  };
}

// ---------------------------------------------------------------------------
// Player statistics
// ---------------------------------------------------------------------------

export const EMPTY_STAT_LINE = Object.freeze({ goals: 0, assists: 0, blocks: 0, turnovers: 0, callahans: 0 });

export function toPublicStatLine(row) {
  return {
    goals: integer(row?.goals) ?? 0,
    assists: integer(row?.assists) ?? 0,
    blocks: integer(row?.blocks) ?? 0,
    turnovers: integer(row?.turnovers) ?? 0,
    callahans: integer(row?.callahans) ?? 0,
  };
}

export function addStatLines(total, line) {
  return {
    goals: total.goals + line.goals,
    assists: total.assists + line.assists,
    blocks: total.blocks + line.blocks,
    turnovers: total.turnovers + line.turnovers,
    callahans: total.callahans + line.callahans,
  };
}

// ---------------------------------------------------------------------------
// Bracket sources
// ---------------------------------------------------------------------------

const lower = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");

/**
 * Where a bracket slot's team comes from, as `{ type, label }`. The label is
 * the wording the playoff pages use. KEEP IN STEP with formatSourceLabel in
 * src/pages/playoff/bracketFormat.js (that module imports app constants, so it
 * cannot be loaded here).
 */
export function toPublicSource(source, lookups) {
  if (!source || typeof source !== "object") return null;
  const type = lower(source.type);
  const nodeName = (id) => {
    const node = lookups.nodeById.get(id);
    return node ? text(node.name) || `Round ${node.round ?? "?"} game ${node.position ?? "?"}` : "game";
  };

  if (type === "pool_rank") {
    const pool = lookups.poolById.get(source.poolId || source.pool_id);
    const division = lookups.divisionById.get(source.divisionId || source.division_id);
    const name = pool?.name || division?.name || "Standings";
    return { type: "pool_rank", label: `${name} #${source.rank || source.seed || "?"}` };
  }
  if (type === "winner" || type === "match_winner") {
    return { type: "winner", label: `Winner of ${nodeName(source.nodeId || source.node_id)}` };
  }
  if (type === "loser" || type === "match_loser") {
    return { type: "loser", label: `Loser of ${nodeName(source.nodeId || source.node_id)}` };
  }
  if (type === "swiss") {
    const rank = lower(source.side) === "b" ? "lower" : "higher";
    return { type: "swiss", label: `Swiss game ${source.game || "?"} (${rank} ranked)` };
  }
  if (type === "swiss_rank") {
    const bracket = lookups.bracketById.get(source.bracketId || source.bracket_id);
    return { type: "swiss_rank", label: `${bracket?.name || "Swiss draw"} #${source.rank || "?"}` };
  }
  if (type === "swiss_bye" || type === "bye") {
    return { type: "bye", label: "Bye" };
  }
  if (type === "static_team") {
    const team = lookups.teamById.get(source.teamId || source.team_id);
    return { type: "team", label: team?.name || "Chosen team" };
  }
  return { type: "other", label: "To be decided" };
}
