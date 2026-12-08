// The public API's vocabulary: the words integrators see for statuses, spirit
// categories and genders. The database keeps its own codes (`completed`,
// `canceled`, `forfeit_teamA`, `self_control`, `W` ...); only this file maps
// them, so a database change is absorbed here and the v1 contract stays fixed.
//
// Adding a value is fine within v1. Renaming or removing one is a v2 change.

import { SPIRIT_DIMENSIONS, SPIRIT_MAX_SCORE } from "../../../src/utils/spirit.js";

// ---------------------------------------------------------------------------
// Match status
// ---------------------------------------------------------------------------

export const PUBLIC_MATCH_STATUSES = Object.freeze([
  "scheduled",
  "live",
  "halftime",
  "finished",
  "forfeit",
  "cancelled",
  "postponed",
  "unknown",
]);

const MATCH_STATUS_MAP = new Map([
  ["scheduled", "scheduled"],
  // Set while the scorekeeper's console is being set up, just before the start.
  ["initialized", "scheduled"],
  ["live", "live"],
  ["halftime", "halftime"],
  ["finished", "finished"],
  ["completed", "finished"],
  ["canceled", "cancelled"],
  ["cancelled", "cancelled"],
  ["postponed", "postponed"],
  ["forfeit", "forfeit"],
  ["forfeit_teama", "forfeit"],
  ["forfeit_teamb", "forfeit"],
]);

const normalise = (value) => (value ?? "").toString().trim().toLowerCase();

export function toPublicMatchStatus(status) {
  return MATCH_STATUS_MAP.get(normalise(status)) || "unknown";
}

/**
 * The side that forfeited ("team_a" / "team_b"), or null. `forfeit_teamA` /
 * `forfeit_teamB` name the team that forfeited; a plain `forfeit` names nobody.
 */
export function toForfeitedBy(status) {
  const code = normalise(status);
  if (code === "forfeit_teama") return "team_a";
  if (code === "forfeit_teamb") return "team_b";
  return null;
}

/** Database codes behind each public status, for filtering in queries. */
export function databaseCodesFor(publicStatus) {
  const codes = [];
  MATCH_STATUS_MAP.forEach((value, key) => {
    if (value !== publicStatus) return;
    // The database stores the camel-case forfeit codes.
    if (key === "forfeit_teama") codes.push("forfeit_teamA");
    else if (key === "forfeit_teamb") codes.push("forfeit_teamB");
    else codes.push(key);
  });
  return codes;
}

// ---------------------------------------------------------------------------
// Event status
// ---------------------------------------------------------------------------

const todayDateKey = () => new Date().toISOString().slice(0, 10);

/**
 * "upcoming" | "live" | "finished" | "cancelled". An event whose end date has
 * passed counts as finished even before the nightly status job moves it, as
 * isPastEvent does on the event page (src/utils/eventStandings.js).
 */
export function toPublicEventStatus(event) {
  const code = normalise(event?.Status ?? event?.status);
  if (code === "canceled" || code === "cancelled") return "cancelled";
  if (code === "completed" || code === "finished") return "finished";
  const end = typeof event?.end_date === "string" ? event.end_date.slice(0, 10) : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(end) && end < todayDateKey()) return "finished";
  if (code === "live") return "live";
  return "upcoming";
}

export const isFinishedEvent = (event) => {
  const status = toPublicEventStatus(event);
  return status === "finished" || status === "cancelled";
};

// ---------------------------------------------------------------------------
// Spirit
// ---------------------------------------------------------------------------

// Public key per spirit_scores column. Two columns do not match the category
// they hold (see SPIRIT_DIMENSIONS): `self_control` is Fair-mindedness and
// `positive_attitude` is Positive attitude & self-control. Never derive a
// public key or label from a column name.
const PUBLIC_SPIRIT_KEY_BY_COLUMN = Object.freeze({
  rules_knowledge: "rules_knowledge_and_use",
  fouls_contact: "fouls_and_body_contact",
  self_control: "fair_mindedness",
  positive_attitude: "positive_attitude_and_self_control",
  communication: "communication",
});

export const PUBLIC_SPIRIT_CATEGORIES = Object.freeze(
  SPIRIT_DIMENSIONS.map((dimension) => ({
    column: dimension.key,
    key: PUBLIC_SPIRIT_KEY_BY_COLUMN[dimension.key],
    label: dimension.label,
  })),
);

export const SPIRIT_SCALE_MAX = SPIRIT_MAX_SCORE;

/** { publicKey: value } from an object keyed by spirit_scores column. */
export function toPublicSpiritCategories(byColumn, round = null) {
  const result = {};
  PUBLIC_SPIRIT_CATEGORIES.forEach(({ column, key }) => {
    const value = byColumn?.[column];
    result[key] =
      typeof value === "number" && Number.isFinite(value)
        ? round === null
          ? value
          : Number(value.toFixed(round))
        : null;
  });
  return result;
}

// ---------------------------------------------------------------------------
// Gender
// ---------------------------------------------------------------------------

const GENDER_MAP = new Map([
  ["m", "male"],
  ["w", "female"],
  ["f", "female"],
]);

export function toPublicGender(code) {
  return GENDER_MAP.get(normalise(code)) || null;
}

// ---------------------------------------------------------------------------
// Other
// ---------------------------------------------------------------------------

const EVENT_TYPES = new Set(["league", "tournament", "season"]);
export const toPublicEventType = (type) => (EVENT_TYPES.has(normalise(type)) ? normalise(type) : "other");

const BRACKET_TYPES = new Map([
  ["single_elim", "single_elimination"],
  ["double_elim", "double_elimination"],
  ["play_in", "play_in"],
  ["placement", "placement"],
  ["swiss", "swiss"],
]);
export const toPublicBracketType = (type) => BRACKET_TYPES.get(normalise(type)) || "other";
