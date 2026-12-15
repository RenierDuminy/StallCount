// The OpenAPI 3.1 description of the public API, served without a key at
// /api/v1/openapi.json, and the data licence.
//
// Built here, in code, so the word lists (statuses, spirit categories) come
// from vocab.js and cannot drift from what the API sends. The guide page
// (src/pages/ApiPage.jsx) imports PUBLIC_API_ENDPOINTS and DATA_LICENCE from
// this module, so this file must not import anything that only runs on a
// server (http.js imports node:crypto; keep it out).
//
// KEEP IN STEP with the routes in resources.js and the fields in serialise.js:
// a new route needs an entry in ENDPOINTS, a new field a property below. Every
// object lists all its properties as required, because the API sends null for
// an unknown value instead of leaving the field out.

import { SITE_ORIGIN } from "../calendarFeed.js";
import { PUBLIC_MATCH_STATUSES, PUBLIC_SPIRIT_CATEGORIES, SPIRIT_SCALE_MAX } from "./vocab.js";

export const OPENAPI_PATH = "/api/v1/openapi.json";
export const OPENAPI_URL = `${SITE_ORIGIN}${OPENAPI_PATH}`;
export const API_GUIDE_URL = `${SITE_ORIGIN}/user/api`;
export const SOURCE_REPOSITORY_URL = "https://github.com/RenierDuminy/StallCount";

/**
 * The data is licensed CC BY 4.0: free to use, share and adapt, for any
 * purpose, as long as the source is credited. The licensor is "StallCount"
 * (the project), not a company, so the licence outlives any change of owner.
 * The code is Apache 2.0 (LICENSE); this covers the data only.
 */
export const DATA_LICENCE = Object.freeze({
  id: "CC-BY-4.0",
  name: "Creative Commons Attribution 4.0 International",
  url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: `Data from StallCount (${SITE_ORIGIN}), licensed under CC BY 4.0.`,
});

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const nullableRef = (name, description) => ({ anyOf: [ref(name), { type: "null" }], ...(description ? { description } : {}) });
const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const nstr = (description, extra = {}) => ({ type: ["string", "null"], description, ...extra });
const int = (description, extra = {}) => ({ type: "integer", description, ...extra });
const nint = (description, extra = {}) => ({ type: ["integer", "null"], description, ...extra });
const nnum = (description) => ({ type: ["number", "null"], description });
const bool = (description) => ({ type: "boolean", description });
const uuid = (description) => str(description, { format: "uuid" });
const nuuid = (description) => nstr(description, { format: "uuid" });
const list = (items, description) => ({ type: "array", items, ...(description ? { description } : {}) });
const oneWord = (values, description) => ({ type: "string", enum: values, description });
const nOneWord = (values, description) => ({ type: ["string", "null"], enum: [...values, null], description });
const object = (properties, description) => ({
  type: "object",
  ...(description ? { description } : {}),
  properties,
  required: Object.keys(properties),
});

const MATCH_STATUSES = [...PUBLIC_MATCH_STATUSES];
const MATCH_STATUS_FILTERS = MATCH_STATUSES.filter((status) => status !== "unknown");
const EVENT_STATUSES = ["upcoming", "live", "finished", "cancelled"];
const EVENT_TYPES = ["league", "tournament", "season", "other"];
const BRACKET_TYPES = ["single_elimination", "double_elimination", "play_in", "placement", "swiss", "other"];
const SOURCE_TYPES = ["pool_rank", "winner", "loser", "swiss", "swiss_rank", "bye", "team", "other"];
const SIDES = ["team_a", "team_b"];
const SPIRIT_KEYS = PUBLIC_SPIRIT_CATEGORIES.map((category) => category.key);

const STAT_LINE = {
  goals: int("Goals scored, Callahans included."),
  assists: int("Assists."),
  blocks: int("Blocks (Ds), Callahans included."),
  turnovers: int("Turnovers thrown."),
  callahans: int("Callahan goals."),
};

const spiritScores = (description) =>
  object(
    Object.fromEntries(
      PUBLIC_SPIRIT_CATEGORIES.map(({ key, label }) => [key, nnum(`${label}, 0 to ${SPIRIT_SCALE_MAX}.`)]),
    ),
    description,
  );

const SCHEMAS = {
  Meta: object({
    api_version: str("The API version that produced the response."),
    generated_at: str("When the response was produced.", { format: "date-time" }),
    next_cursor: nstr(
      "Null when the list is complete. If it holds a value, more results follow: repeat the request with `cursor` set to it.",
    ),
    licence: object(
      {
        id: str("SPDX identifier of the data licence."),
        url: str("The licence's legal text.", { format: "uri" }),
        attribution: str("Text to show beside the data, crediting StallCount."),
      },
      "The data licence. Credit StallCount wherever the data is shown.",
    ),
  }),
  Error: object({
    error: object({
      code: str("A stable code to act on, such as `invalid_api_key` or `rate_limited`."),
      message: str("A sentence for people; its wording may change."),
    }),
  }),
  Event: object({
    id: uuid("Never changes."),
    slug: nstr("The event's address on StallCount; usable in place of the id. Does not change when the event is renamed."),
    name: nstr("Event name."),
    type: oneWord(EVENT_TYPES, "Kind of event."),
    status: oneWord(EVENT_STATUSES, "An event whose end date has passed is finished."),
    start_date: nstr("YYYY-MM-DD.", { format: "date" }),
    end_date: nstr("YYYY-MM-DD.", { format: "date" }),
    location: nstr("Where the event is held, in words."),
    url: nstr("The event's page on StallCount.", { format: "uri" }),
  }),
  Division: object({ id: uuid("Division id."), name: nstr("Division name, such as Open or Mixed.") }),
  Pool: object({ id: uuid("Pool id."), name: nstr("Pool name.") }),
  TeamRef: object({
    id: uuid("Never changes."),
    name: nstr("Team name."),
    short_name: nstr("Short name for tight spaces."),
  }),
  TeamColours: object(
    {
      primary: nstr("Hex colour, such as #1a7f37."),
      secondary: nstr("Hex colour."),
      accent: nstr("Hex colour."),
    },
    "The team's colours.",
  ),
  TeamDetail: object({
    id: uuid("Never changes."),
    name: nstr("Team name."),
    short_name: nstr("Short name for tight spaces."),
    colours: nullableRef("TeamColours", "Null when the team has set none."),
    url: str("The team's page on StallCount.", { format: "uri" }),
  }),
  Venue: object({
    id: uuid("Venue id."),
    name: nstr("Venue name."),
    city: nstr("City."),
    address: nstr("Address or directions."),
    latitude: nnum("Decimal degrees."),
    longitude: nnum("Decimal degrees."),
  }),
  Player: object({
    id: uuid("Never changes."),
    name: nstr("Player name."),
    jersey_number: nint("Jersey number."),
    gender: nOneWord(["male", "female"], "Null when not recorded."),
  }),
  Match: object({
    id: uuid("Never changes."),
    event_id: nuuid("The event."),
    division_id: nuuid("The division."),
    pool_id: nuuid("The pool, for pool games; null for playoff and crossover games."),
    round_name: nstr("The playoff game's name, such as Semifinal 1; null for pool games."),
    status: oneWord(MATCH_STATUSES, "Match status. `unknown` covers a status this version does not describe."),
    start_time: nstr("Scheduled start, UTC.", { format: "date-time" }),
    team_a: nullableRef("TeamRef", "Null while a playoff slot is still to be decided."),
    team_b: nullableRef("TeamRef", "Null while a playoff slot is still to be decided."),
    score_a: nint("Null for a forfeit, which carries no score."),
    score_b: nint("Null for a forfeit, which carries no score."),
    winner: nOneWord(SIDES, "Who won a finished or forfeited match; null otherwise, or for a draw."),
    forfeited_by: nOneWord(SIDES, "For a forfeit, the side that forfeited."),
    result_confirmed: bool("True once both captains have confirmed the result."),
    venue: nullableRef("Venue"),
    stream: {
      anyOf: [
        object({ provider: nstr("Such as youtube."), url: str("Stream or replay address.", { format: "uri" }) }),
        { type: "null" },
      ],
      description: "Live stream or replay, when the match has one.",
    },
    updated_at: nstr("When the match last changed.", { format: "date-time" }),
    url: str("The match's page on StallCount.", { format: "uri" }),
  }),
  StatLine: object(STAT_LINE),
  StandingRow: object({
    rank: int("Position in the pool."),
    team: ref("TeamRef"),
    played: nint("Games played; null in a Swiss draw."),
    wins: int("Wins."),
    losses: int("Losses."),
    goal_difference: int("Goals scored minus conceded (a forfeit counts no goals)."),
  }),
  FinalRow: object({
    place: nint("Final place."),
    tied: bool("True when the place is shared."),
    team: ref("TeamRef"),
    played: nint("Games played."),
    wins: int("Wins."),
    losses: int("Losses."),
    goal_difference: int("Goals scored minus conceded."),
  }),
  Standings: object({
    event: ref("Event"),
    divisions: list(
      object({
        division: ref("Division"),
        pools: list(
          object({
            pool: ref("Pool"),
            format: oneWord(["round_robin", "swiss"], "How the pool is played."),
            rows: list(ref("StandingRow"), "Ranked as on the event page, WFDF tie-breaks included."),
          }),
          "Empty once a division without playoffs has its final table.",
        ),
        final: {
          anyOf: [
            object({
              scope: oneWord(["playoffs", "all_games"], "Whether places come from the playoffs or from every game."),
              rows: list(ref("FinalRow")),
            }),
            { type: "null" },
          ],
          description: "Final placings, once they are known.",
        },
      }),
    ),
  }),
  BracketSource: object(
    {
      type: oneWord(SOURCE_TYPES, "Where the team comes from."),
      label: str("The same wording as the bracket on StallCount, such as Winner of Semifinal 1."),
    },
    "Where a slot's team comes from.",
  ),
  BracketLink: object({
    game_id: uuid("The game the team moves on to."),
    side: oneWord(SIDES, "The slot it takes there."),
  }),
  BracketGame: object({
    id: uuid("Game id."),
    name: nstr("Such as Semifinal 1."),
    position: int("Order within the round, from the top."),
    source_a: nullableRef("BracketSource"),
    source_b: nullableRef("BracketSource"),
    match: nullableRef("Match", "The match played for this game, once linked."),
    winner_to: nullableRef("BracketLink", "Where the winner goes next."),
    loser_to: nullableRef("BracketLink", "Where the loser goes next."),
    note: nstr("A note from the draw, such as Not needed this round."),
  }),
  Bracket: object({
    id: uuid("Bracket id."),
    name: nstr("Bracket name."),
    type: oneWord(BRACKET_TYPES, "Bracket format."),
    rounds: list(object({ round: int("Round number, from 1."), games: list(ref("BracketGame")) })),
  }),
  RosterPlayer: object({
    id: uuid("Never changes."),
    name: nstr("Player name."),
    jersey_number: nint("Jersey number."),
    gender: nOneWord(["male", "female"], "Null when not recorded."),
    captain: bool("Team captain."),
    spirit_captain: bool("Spirit captain."),
  }),
  Roster: object({ team: ref("TeamRef"), players: list(ref("RosterPlayer"), "Alphabetical by name.") }),
  PlayerStatsRow: object({
    player: ref("Player"),
    team: nullableRef("TeamRef"),
    matches_played: int("Matches with a recorded statistic."),
    ...STAT_LINE,
  }),
  SpiritCategory: object({
    key: oneWord(SPIRIT_KEYS, "Stable key used in score objects."),
    label: str("The WFDF category name."),
  }),
  SpiritRanking: object({
    scale_max: int("Highest score per category.", { enum: [SPIRIT_SCALE_MAX] }),
    categories: list(ref("SpiritCategory"), "In WFDF order."),
    divisions: list(
      object({
        division: ref("Division"),
        teams: list(
          object({
            team: ref("TeamRef"),
            games: int("Games with a final spirit score received."),
            averages: spiritScores("Average received per category, to 2 decimals; null with no scores."),
            average_total: nnum("Average total received; null with no scores."),
          }),
          "Highest average first.",
        ),
      }),
    ),
  }),
};

// Detail objects repeat their base object's fields, flat (no allOf), so every
// tool reads them the same way.
SCHEMAS.MatchDetail = object({
  ...SCHEMAS.Match.properties,
  event: nullableRef("Event"),
  player_stats: list(
    object({ player: ref("Player"), team: nullableRef("TeamRef"), ...STAT_LINE }),
    "Per-player statistics for this match, alphabetical by name.",
  ),
  spirit: object({
    scale_max: int("Highest score per category.", { enum: [SPIRIT_SCALE_MAX] }),
    categories: list(ref("SpiritCategory"), "In WFDF order."),
    scores: list(
      object({
        rated_team: oneWord(SIDES, "The side that received the score."),
        team: nullableRef("TeamRef"),
        scores: spiritScores("Score received per category."),
        total: nnum("Total received."),
      }),
      "Final spirit scores received by each team.",
    ),
  }),
});
SCHEMAS.Team = object({
  ...SCHEMAS.TeamDetail.properties,
  events: list(object({ event: ref("Event"), divisions: list(ref("Division")) }), "Newest first."),
});
SCHEMAS.PlayerDetail = object({
  ...SCHEMAS.Player.properties,
  career: object({ matches_played: int("Matches with a recorded statistic."), ...STAT_LINE }),
  events: list(
    object({
      event: ref("Event"),
      teams: list(ref("TeamRef")),
      matches_played: int("Matches with a recorded statistic."),
      ...STAT_LINE,
    }),
    "Newest first.",
  ),
});
SCHEMAS.EventDetail = object({
  ...SCHEMAS.Event.properties,
  venues: list(ref("Venue")),
  divisions: list(
    object({
      ...SCHEMAS.Division.properties,
      pools: list(
        object({
          ...SCHEMAS.Pool.properties,
          teams: list(object({ seed: nint("Seed in the pool."), team: ref("TeamDetail") }), "By seed."),
        }),
      ),
    }),
  ),
});

// ---------------------------------------------------------------------------
// Parameters and endpoints
// ---------------------------------------------------------------------------

const PARAMETERS = {
  event: {
    name: "event",
    in: "path",
    required: true,
    description: "The event's id, or the slug from its StallCount address (such as mixed-nationals-2026).",
    schema: { type: "string" },
  },
  matchId: { name: "id", in: "path", required: true, description: "Match id.", schema: { type: "string", format: "uuid" } },
  teamId: { name: "id", in: "path", required: true, description: "Team id.", schema: { type: "string", format: "uuid" } },
  playerId: { name: "id", in: "path", required: true, description: "Player id.", schema: { type: "string", format: "uuid" } },
  division: { name: "division", in: "query", description: "Only this division (id).", schema: { type: "string", format: "uuid" } },
  team: { name: "team", in: "query", description: "Only this team (id).", schema: { type: "string", format: "uuid" } },
  eventStatus: { name: "status", in: "query", description: "Only events with this status.", schema: { type: "string", enum: EVENT_STATUSES } },
  matchStatus: { name: "status", in: "query", description: "Only matches with this status.", schema: { type: "string", enum: MATCH_STATUS_FILTERS } },
  updatedSince: {
    name: "updated_since",
    in: "query",
    description: "Only matches changed at or after this time (ISO 8601). For cheap polling.",
    schema: { type: "string", format: "date-time" },
  },
};

/**
 * Every endpoint. `params` names PARAMETERS entries; `query` is what the guide
 * page shows as its parameters. Order is the order shown.
 */
export const PUBLIC_API_ENDPOINTS = Object.freeze([
  { path: "/events", tag: "Events", operationId: "listEvents", params: ["eventStatus"], data: list(ref("Event"), "Newest first."), summary: "List events", description: "All events, newest first." },
  { path: "/events/{event}", tag: "Events", operationId: "getEvent", params: ["event"], data: ref("EventDetail"), summary: "Get an event", description: "One event with its venues, divisions, pools and teams." },
  { path: "/events/{event}/matches", tag: "Events", operationId: "listEventMatches", params: ["event", "division", "team", "matchStatus", "updatedSince"], data: list(ref("Match"), "By start time."), summary: "List an event's matches", description: "Every match in the event, with scores, status, venue and stream link." },
  { path: "/events/{event}/standings", tag: "Events", operationId: "getEventStandings", params: ["event", "division"], data: ref("Standings"), summary: "Get standings", description: "Pool tables and final placings, ranked exactly as on the event page." },
  { path: "/events/{event}/brackets", tag: "Events", operationId: "listEventBrackets", params: ["event"], data: list(ref("Bracket")), summary: "List playoff brackets", description: "Playoff brackets: games, where each team comes from, and results." },
  { path: "/events/{event}/rosters", tag: "Events", operationId: "listEventRosters", params: ["event", "team"], data: list(ref("Roster"), "Alphabetical by team."), summary: "List rosters", description: "Each team's players for the event, with captains marked." },
  { path: "/events/{event}/player-stats", tag: "Events", operationId: "listEventPlayerStats", params: ["event", "division", "team"], data: list(ref("PlayerStatsRow"), "Alphabetical by player."), summary: "List player statistics", description: "Goals, assists, blocks, turnovers and Callahans per player for the event." },
  { path: "/events/{event}/spirit", tag: "Events", operationId: "getEventSpirit", params: ["event", "division"], data: ref("SpiritRanking"), summary: "Get the spirit ranking", description: "Spirit of the Game ranking per division, from final scores only." },
  { path: "/matches/{id}", tag: "Matches", operationId: "getMatch", params: ["matchId"], data: ref("MatchDetail"), summary: "Get a match", description: "One match with per-player statistics and final spirit scores." },
  { path: "/teams/{id}", tag: "Teams", operationId: "getTeam", params: ["teamId"], data: ref("Team"), summary: "Get a team", description: "One team with its colours and the events it has played." },
  { path: "/players/{id}", tag: "Players", operationId: "getPlayer", params: ["playerId"], data: ref("PlayerDetail"), summary: "Get a player", description: "One player with career and per-event statistics." },
].map((endpoint) => ({
  ...endpoint,
  query: endpoint.params
    .map((key) => PARAMETERS[key])
    .filter((parameter) => parameter.in === "query")
    .map((parameter) => parameter.name),
})));

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

const DESCRIPTION = `Read-only access to StallCount's ultimate frisbee data: events, matches, standings, playoff brackets, rosters, player statistics and Spirit of the Game scores. Free to use, for club websites, apps, fantasy leagues and anyone else in the community.

## Keys
Every endpoint needs a free API key, sent in the \`X-Api-Key\` header. Create one with a free StallCount account at ${API_GUIDE_URL}. Keep it on your server: a key in a web page's own code can be read by anyone.

## Limits and caching
60 requests a minute and 10,000 a day per key (the day runs in UTC); over a limit the answer is 429 with \`Retry-After\` in seconds. Answers are cached for each key, from about 15 seconds for live matches to an hour or more for finished events, and a cached answer does not count against the limits. Every response has an \`ETag\`: send it back in \`If-None-Match\` for a 304 when nothing changed.

## Conventions
Every response is \`{ "data": ..., "meta": ... }\`. Ids are UUIDs and never change. Times are ISO 8601 in UTC. A value that is not known is null, never left out. Today every list is complete in one response; if \`meta.next_cursor\` is ever not null, repeat the request with \`cursor\` set to it for the next page.

## Versions
This is version 1. Within it, fields and words in word lists (such as a status) may be added, but nothing is renamed or removed: ignore fields you do not recognise, and treat an unknown word as you would \`unknown\` or \`other\`. A change that would break existing code becomes version 2, and version 1 keeps running for at least six months after that.

## Licence and attribution
The data is licensed under ${DATA_LICENCE.name} (CC BY 4.0, ${DATA_LICENCE.url}). You may use, share and adapt it for any purpose, as long as you credit StallCount clearly wherever you show it, for example: "${DATA_LICENCE.attribution}" Link to StallCount where you can; events, teams and matches carry a \`url\` for this. The licence does not grant privacy or publicity rights: use players' names and statistics in line with the privacy law that applies to you. StallCount's source code is open under the Apache License 2.0 (${SOURCE_REPOSITORY_URL}).`;

const errorResponse = (description) => ({
  description,
  content: { "application/json": { schema: ref("Error") } },
});

function buildOperation(endpoint) {
  return {
    get: {
      tags: [endpoint.tag],
      operationId: endpoint.operationId,
      summary: endpoint.summary,
      description: endpoint.description,
      parameters: endpoint.params.map((key) => ({ $ref: `#/components/parameters/${key}` })),
      responses: {
        200: {
          description: "Success.",
          headers: {
            ETag: { $ref: "#/components/headers/ETag" },
            "X-RateLimit-Limit": { $ref: "#/components/headers/RateLimitLimit" },
          },
          content: {
            "application/json": {
              schema: object({ data: endpoint.data, meta: ref("Meta") }),
            },
          },
        },
        304: { description: "Not modified since the ETag sent in If-None-Match." },
        400: { $ref: "#/components/responses/BadRequest" },
        401: { $ref: "#/components/responses/Unauthorised" },
        404: { $ref: "#/components/responses/NotFound" },
        429: { $ref: "#/components/responses/TooManyRequests" },
        503: { $ref: "#/components/responses/Unavailable" },
      },
    },
  };
}

export const OPENAPI_DOCUMENT = Object.freeze({
  openapi: "3.1.0",
  info: {
    title: "StallCount API",
    version: "1",
    summary: "Free, read-only ultimate frisbee results, standings and statistics.",
    description: DESCRIPTION,
    contact: { name: "StallCount", url: SOURCE_REPOSITORY_URL },
    license: { name: "CC BY 4.0 (the data)", identifier: DATA_LICENCE.id },
  },
  externalDocs: { description: "Guide and API keys (free StallCount account)", url: API_GUIDE_URL },
  servers: [{ url: `${SITE_ORIGIN}/api/v1` }],
  security: [{ ApiKey: [] }],
  tags: [
    { name: "Events", description: "Events and everything played in them." },
    { name: "Matches", description: "Single matches." },
    { name: "Teams", description: "Teams across events." },
    { name: "Players", description: "Players across events." },
  ],
  paths: Object.fromEntries(PUBLIC_API_ENDPOINTS.map((endpoint) => [endpoint.path, buildOperation(endpoint)])),
  components: {
    securitySchemes: {
      ApiKey: {
        type: "apiKey",
        in: "header",
        name: "X-Api-Key",
        description: `Free. Create one at ${API_GUIDE_URL}.`,
      },
    },
    parameters: PARAMETERS,
    headers: {
      ETag: { description: "Send back in If-None-Match to get 304 when unchanged.", schema: { type: "string" } },
      RateLimitLimit: { description: "Requests allowed a minute.", schema: { type: "integer" } },
      RetryAfter: { description: "Seconds to wait before trying again.", schema: { type: "integer" } },
    },
    responses: {
      BadRequest: errorResponse("A query parameter is wrong or not accepted here (`invalid_parameter`, `unknown_parameter`)."),
      Unauthorised: errorResponse("No key, or a wrong or cancelled key (`missing_api_key`, `invalid_api_key`, `revoked_api_key`)."),
      NotFound: errorResponse("No such event, match, team, player or endpoint (`not_found`)."),
      TooManyRequests: {
        ...errorResponse("Over a limit (`rate_limited`, `daily_limit_reached`)."),
        headers: { "Retry-After": { $ref: "#/components/headers/RetryAfter" } },
      },
      Unavailable: errorResponse("A temporary problem; try again shortly (`unavailable`)."),
    },
    schemas: SCHEMAS,
  },
});
