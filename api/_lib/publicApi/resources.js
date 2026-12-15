// The public API's endpoints. Each handler reads with the anon key (so RLS
// still applies), builds its answer through serialise.js, and says which edge
// cache profile fits it (http.js CACHE_PROFILES).
//
// Results that are computed rather than stored (standings, final placings,
// spirit averages) come from the same modules the website uses, so the API
// can never disagree with the event pages:
//   * standings: src/utils/eventStandings.js (as EventWorkspaceTemplate.jsx)
//   * brackets:  api/_lib/playoffResolve.js loadBrackets
//   * spirit:    src/utils/spirit.js (as EventSpiritPage / MatchesPage)

import { selectAllRows, selectAllRowsForIds } from "../../../src/services/fetchAllRows.js";
import {
  buildFinalStandings,
  buildPoolStandings,
  buildSwissPoolStandings,
  getFinalStandingsModes,
  getPlayoffMatchIds,
  getUnfinishedSwissDivisionIds,
  isCompletedEventStatus,
} from "../../../src/utils/eventStandings.js";
import { sortPlayersByName } from "../../../src/utils/playerList.js";
import { buildSpiritRanking, latestFinalSpiritRows } from "../../../src/utils/spirit.js";
import { loadBrackets } from "../playoffResolve.js";
import {
  ApiError,
  isSlug,
  isUuid,
  notFound,
  oneOf,
  readParams,
  timestampParam,
  uuidParam,
} from "./http.js";
import {
  EMPTY_STAT_LINE,
  addStatLines,
  toPublicDivision,
  toPublicEvent,
  toPublicMatch,
  toPublicPlayer,
  toPublicPool,
  toPublicSource,
  toPublicStatLine,
  toPublicTeam,
  toPublicTeamDetail,
  toPublicVenue,
} from "./serialise.js";
import {
  PUBLIC_MATCH_STATUSES,
  PUBLIC_SPIRIT_CATEGORIES,
  SPIRIT_SCALE_MAX,
  databaseCodesFor,
  isFinishedEvent,
  toPublicBracketType,
  toPublicEventStatus,
  toPublicMatchStatus,
  toPublicSpiritCategories,
} from "./vocab.js";

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

const EVENT_COLUMNS = "id, slug, name, type, start_date, end_date, location, Status";

const MATCH_COLUMNS = `
  id, event_id, division_id, pool_id, status, start_time, score_a, score_b,
  captains_confirmed, media_provider, media_url,
  team_a:teams!matches_team_a_fkey (id, name, short_name),
  team_b:teams!matches_team_b_fkey (id, name, short_name),
  venue:venues!matches_venue_id_fkey (id, name, city, location, latitude, longitude)
`;

const HIERARCHY_SELECT = `
  id,
  divisions:divisions (
    id, name,
    pools:pools (
      id, name,
      teams:pool_teams (seed, team:teams (id, name, short_name, attributes))
    )
  )
`;

function fail(label, error) {
  console.error(`[public-api] ${label}`, error);
  throw new ApiError(502, "upstream_error", "The data could not be read. Please try again shortly.");
}

const isMissingColumn = (error, column) => {
  const message = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return error?.code === "42703" || (message.includes(column) && message.includes("column"));
};

// matches.updated_at arrives with the public API migration. Until it has run,
// reads fall back to the column list without it (updated_at is then null).
let matchesHaveUpdatedAt = true;

async function selectMatches(buildQuery, { needsUpdatedAt = false } = {}) {
  if (matchesHaveUpdatedAt) {
    const result = await selectAllRows(() => buildQuery(`${MATCH_COLUMNS}, updated_at`));
    if (!result.error) return result.data;
    if (!isMissingColumn(result.error, "updated_at")) fail("matches read failed", result.error);
    matchesHaveUpdatedAt = false;
  }
  if (needsUpdatedAt) {
    throw new ApiError(501, "not_available", '"updated_since" is not available yet.');
  }
  const result = await selectAllRows(() => buildQuery(MATCH_COLUMNS));
  if (result.error) fail("matches read failed", result.error);
  return result.data;
}

/** An event by id or slug, or a 404. */
async function loadEvent(db, idOrSlug) {
  const key = String(idOrSlug || "").toLowerCase();
  if (!isUuid(key) && !isSlug(key)) throw notFound("Event");
  const { data, error } = await db
    .from("events")
    .select(EVENT_COLUMNS)
    .eq(isUuid(key) ? "id" : "slug", key)
    .maybeSingle();
  if (error) fail("event read failed", error);
  if (!data) throw notFound("Event");
  return data;
}

async function loadHierarchy(db, eventId) {
  const { data, error } = await db.from("events").select(HIERARCHY_SELECT).eq("id", eventId).maybeSingle();
  if (error) fail("hierarchy read failed", error);
  // The same shape getEventHierarchy (leagueService.ts) gives the event page.
  return {
    id: eventId,
    divisions: (data?.divisions || []).map((division) => ({
      id: division.id,
      name: division.name,
      pools: (division.pools || []).map((pool) => ({
        id: pool.id,
        name: pool.name,
        teams: (pool.teams || []).filter((entry) => entry?.team?.id),
      })),
    })),
  };
}

const loadEventMatches = (db, eventId, extra = (query) => query, options = {}) =>
  selectMatches(
    (columns) =>
      extra(db.from("matches").select(columns).eq("event_id", eventId))
        .order("start_time", { ascending: true, nullsFirst: false })
        .order("id", { ascending: true }),
    options,
  );

/** matchId -> bracket game name ("Semifinal 1") for an event's playoff games. */
async function loadRoundNames(db, eventId) {
  const { data: brackets, error } = await db.from("brackets").select("id").eq("event_id", eventId);
  if (error) fail("brackets read failed", error);
  const ids = (brackets || []).map((row) => row.id);
  if (!ids.length) return new Map();
  const nodes = await selectAllRowsForIds(ids, (chunk) =>
    db.from("bracket_nodes").select("id, match_id, name").in("bracket_id", chunk).order("id"),
  );
  if (nodes.error) fail("bracket nodes read failed", nodes.error);
  return new Map(
    (nodes.data || [])
      .filter((node) => node.match_id && typeof node.name === "string" && node.name.trim())
      .map((node) => [node.match_id, node.name.trim()]),
  );
}

/** "match:player" -> Callahans, from the match log. */
async function loadCallahans(db, { matchIds = null, playerId = null }) {
  const base = () =>
    db
      .from("match_logs")
      .select("id, match_id, actor_id, event:match_events!inner (code)")
      .eq("event.code", "callahan")
      .not("actor_id", "is", null);
  const result = playerId
    ? await selectAllRows(() => base().eq("actor_id", playerId).order("id"))
    : await selectAllRowsForIds(matchIds || [], (chunk) => base().in("match_id", chunk).order("id"));
  if (result.error) fail("callahan read failed", result.error);
  const counts = new Map();
  (result.data || []).forEach((row) => {
    const key = `${row.match_id}:${row.actor_id}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return counts;
}

const STAT_COLUMNS = `
  match_id, player_id, team_id, goals, assists, blocks, turnovers,
  player:player (id, name, jersey_number, gender_code),
  team:teams (id, name, short_name)
`;

const eventCache = (event, open) => (isFinishedEvent(event) ? "finished" : open);

// ---------------------------------------------------------------------------
// GET /events
// ---------------------------------------------------------------------------

async function listEvents(db, _path, query) {
  const params = readParams(query, { status: oneOf(["upcoming", "live", "finished", "cancelled"]) });
  const result = await selectAllRows(() =>
    db.from("events").select(EVENT_COLUMNS).order("start_date", { ascending: false, nullsFirst: false }).order("id"),
  );
  if (result.error) fail("events read failed", result.error);
  const events = (result.data || [])
    .filter((event) => !params.status || toPublicEventStatus(event) === params.status)
    .map(toPublicEvent);
  return { data: events, cache: "standings" };
}

// ---------------------------------------------------------------------------
// GET /events/{event}
// ---------------------------------------------------------------------------

async function getEvent(db, [eventKey], query) {
  readParams(query, {});
  const event = await loadEvent(db, eventKey);
  const [hierarchy, venues] = await Promise.all([
    loadHierarchy(db, event.id),
    db.from("event_venues").select("venue:venues (id, name, city, location, latitude, longitude)").eq("event_id", event.id),
  ]);
  if (venues.error) fail("event venues read failed", venues.error);

  return {
    data: {
      ...toPublicEvent(event),
      venues: (venues.data || []).map((row) => toPublicVenue(row.venue)).filter(Boolean),
      divisions: hierarchy.divisions.map((division) => ({
        ...toPublicDivision(division),
        pools: division.pools.map((pool) => ({
          ...toPublicPool(pool),
          teams: pool.teams
            .map((entry) => ({ seed: Number.isInteger(entry.seed) ? entry.seed : null, team: toPublicTeamDetail(entry.team) }))
            .sort((a, b) => (a.seed ?? Infinity) - (b.seed ?? Infinity) || String(a.team.name).localeCompare(String(b.team.name))),
        })),
      })),
    },
    cache: eventCache(event, "reference"),
  };
}

// ---------------------------------------------------------------------------
// GET /events/{event}/matches
// ---------------------------------------------------------------------------

async function listEventMatches(db, [eventKey], query) {
  const params = readParams(query, {
    division: uuidParam,
    team: uuidParam,
    status: oneOf(PUBLIC_MATCH_STATUSES.filter((status) => status !== "unknown")),
    updated_since: timestampParam,
  });
  const event = await loadEvent(db, eventKey);

  const filter = (q) => {
    let next = q;
    if (params.division) next = next.eq("division_id", params.division);
    if (params.team) next = next.or(`team_a.eq.${params.team},team_b.eq.${params.team}`);
    if (params.status) next = next.in("status", databaseCodesFor(params.status));
    if (params.updated_since) next = next.gte("updated_at", params.updated_since);
    return next;
  };

  const [matches, roundNames] = await Promise.all([
    loadEventMatches(db, event.id, filter, { needsUpdatedAt: Boolean(params.updated_since) }),
    loadRoundNames(db, event.id),
  ]);

  return {
    data: matches.map((match) => toPublicMatch(match, { roundName: roundNames.get(match.id) })),
    cache: eventCache(event, "live"),
  };
}

// ---------------------------------------------------------------------------
// GET /events/{event}/standings
// ---------------------------------------------------------------------------

// `teamById` fills in what a row lacks: the Swiss engine's rows carry no short
// name, so without it the same team read differently in two tables.
const toPublicStandingRow = (row, rank, teamById = new Map()) => ({
  rank,
  team: toPublicTeam({
    id: row.id,
    name: row.name ?? teamById.get(row.id)?.name,
    short_name: row.shortName ?? row.short_name ?? teamById.get(row.id)?.short_name,
  }),
  played: Number.isInteger(row.played) ? row.played : null,
  wins: row.wins ?? 0,
  losses: row.losses ?? 0,
  goal_difference: Number.isFinite(row.scoreDiff) ? row.scoreDiff : 0,
});

async function getEventStandings(db, [eventKey], query) {
  const params = readParams(query, { division: uuidParam });
  const event = await loadEvent(db, eventKey);
  const [eventData, matches] = await Promise.all([loadHierarchy(db, event.id), loadEventMatches(db, event.id)]);
  const brackets = await loadBrackets(db, event.id, matches).catch((error) => fail("brackets read failed", error));

  // The same steps as EventWorkspaceTemplate.jsx.
  const playoffMatchIds = getPlayoffMatchIds(brackets);
  const unfinishedSwissDivisionIds = getUnfinishedSwissDivisionIds(brackets, matches);
  const modeByDivision = getFinalStandingsModes({
    eventData,
    matches,
    playoffMatchIds,
    isEventCompleted: isCompletedEventStatus(event.Status),
    unfinishedSwissDivisionIds,
  });
  const swissByPool = buildSwissPoolStandings({ eventData, matches, brackets });
  const finals = new Map(
    buildFinalStandings({ eventData, matches, brackets, modeByDivision }).map((table) => [table.id, table]),
  );
  const teamById = new Map();
  eventData.divisions.forEach((division) =>
    division.pools.forEach((pool) => pool.teams.forEach((entry) => teamById.set(entry.team.id, entry.team))),
  );
  matches.forEach((match) =>
    [match.team_a, match.team_b].forEach((team) => team?.id && !teamById.has(team.id) && teamById.set(team.id, team)),
  );

  const divisions = eventData.divisions
    .filter((division) => !params.division || division.id === params.division)
    .map((division) => {
      const mode = modeByDivision.get(division.id) || null;
      const final = finals.get(division.id) || null;
      return {
        division: toPublicDivision(division),
        // A division without playoffs gets a full final table once the event
        // is completed, which replaces its pool tables (as on the event page).
        pools:
          mode === "all"
            ? []
            : division.pools.map((pool) => {
                const swiss = swissByPool.get(pool.id) || null;
                const rows = swiss ? swiss.rows : buildPoolStandings(pool, matches, playoffMatchIds);
                return {
                  pool: toPublicPool(pool),
                  format: swiss ? "swiss" : "round_robin",
                  rows: rows.map((row, index) =>
                    toPublicStandingRow(
                      swiss ? { ...row, played: undefined } : row,
                      swiss ? row.rank ?? index + 1 : index + 1,
                      teamById,
                    ),
                  ),
                };
              }),
        final: final
          ? {
              scope: final.mode === "playoffs" ? "playoffs" : "all_games",
              rows: final.rows.map((row) => {
                const rankText = String(row.rank ?? "");
                const { rank: _rank, ...rest } = toPublicStandingRow(row, null, teamById);
                return { place: Number.parseInt(rankText, 10) || null, tied: rankText.endsWith("="), ...rest };
              }),
            }
          : null,
      };
    });

  return { data: { event: toPublicEvent(event), divisions }, cache: eventCache(event, "standings") };
}

// ---------------------------------------------------------------------------
// GET /events/{event}/brackets
// ---------------------------------------------------------------------------

async function getEventBrackets(db, [eventKey], query) {
  readParams(query, {});
  const event = await loadEvent(db, eventKey);
  const [eventData, matches] = await Promise.all([loadHierarchy(db, event.id), loadEventMatches(db, event.id)]);
  const brackets = await loadBrackets(db, event.id, matches).catch((error) => fail("brackets read failed", error));

  const allNodes = brackets.flatMap((bracket) => bracket.nodes || []);
  const teamById = new Map();
  eventData.divisions.forEach((division) =>
    division.pools.forEach((pool) => pool.teams.forEach((entry) => teamById.set(entry.team.id, entry.team))),
  );
  matches.forEach((match) =>
    [match.team_a, match.team_b].forEach((team) => team?.id && teamById.set(team.id, team)),
  );
  const lookups = {
    nodeById: new Map(allNodes.map((node) => [node.id, node])),
    poolById: new Map(eventData.divisions.flatMap((division) => division.pools).map((pool) => [pool.id, pool])),
    divisionById: new Map(eventData.divisions.map((division) => [division.id, division])),
    bracketById: new Map(brackets.map((bracket) => [bracket.id, bracket])),
    teamById,
  };
  const link = (id, side) => (id ? { game_id: id, side: side === "B" || side === "b" ? "team_b" : "team_a" } : null);

  const data = brackets.map((bracket) => {
    const rounds = new Map();
    (bracket.nodes || []).forEach((node) => {
      const round = Number(node.round) || 0;
      if (!rounds.has(round)) rounds.set(round, []);
      rounds.get(round).push({
        id: node.id,
        name: typeof node.name === "string" && node.name.trim() ? node.name.trim() : null,
        position: Number(node.position) || 0,
        source_a: toPublicSource(node.source_a, lookups),
        source_b: toPublicSource(node.source_b, lookups),
        match: node.match ? toPublicMatch(node.match, { roundName: node.name }) : null,
        winner_to: link(node.advance_to_winner, node.advance_to_winner_side),
        loser_to: link(node.advance_to_loser, node.advance_to_loser_side),
        note: typeof node.resolve_note === "string" && node.resolve_note.trim() ? node.resolve_note.trim() : null,
      });
    });
    return {
      id: bracket.id,
      name: bracket.name || null,
      type: toPublicBracketType(bracket.type),
      rounds: [...rounds.keys()]
        .sort((a, b) => a - b)
        .map((round) => ({ round, games: rounds.get(round).sort((a, b) => a.position - b.position) })),
    };
  });

  return { data, cache: eventCache(event, "standings") };
}

// ---------------------------------------------------------------------------
// GET /events/{event}/rosters
// ---------------------------------------------------------------------------

async function getEventRosters(db, [eventKey], query) {
  const params = readParams(query, { team: uuidParam });
  const event = await loadEvent(db, eventKey);
  const result = await selectAllRows(() => {
    let q = db
      .from("team_roster")
      .select(
        "id, team_id, is_captain, is_spirit_captain, team:teams (id, name, short_name), player:player (id, name, jersey_number, gender_code)",
      )
      .eq("event_id", event.id);
    if (params.team) q = q.eq("team_id", params.team);
    return q.order("id");
  });
  if (result.error) fail("roster read failed", result.error);

  const byTeam = new Map();
  (result.data || []).forEach((row) => {
    if (!row.team?.id || !row.player?.id) return;
    if (!byTeam.has(row.team.id)) byTeam.set(row.team.id, { team: toPublicTeam(row.team), players: [] });
    byTeam.get(row.team.id).players.push({
      ...toPublicPlayer(row.player),
      captain: Boolean(row.is_captain),
      spirit_captain: Boolean(row.is_spirit_captain),
    });
  });

  const data = [...byTeam.values()]
    .map((entry) => ({ ...entry, players: sortPlayersByName(entry.players) }))
    .sort((a, b) => String(a.team.name).localeCompare(String(b.team.name)));
  return { data, cache: eventCache(event, "reference") };
}

// ---------------------------------------------------------------------------
// GET /events/{event}/player-stats
// ---------------------------------------------------------------------------

async function getEventPlayerStats(db, [eventKey], query) {
  const params = readParams(query, { division: uuidParam, team: uuidParam });
  const event = await loadEvent(db, eventKey);

  const matchRows = await selectAllRows(() => {
    let q = db.from("matches").select("id").eq("event_id", event.id);
    if (params.division) q = q.eq("division_id", params.division);
    return q.order("id");
  });
  if (matchRows.error) fail("matches read failed", matchRows.error);
  const matchIds = (matchRows.data || []).map((row) => row.id);

  const [stats, callahans] = await Promise.all([
    selectAllRowsForIds(matchIds, (chunk) => {
      let q = db.from("player_match_stats").select(STAT_COLUMNS).in("match_id", chunk);
      if (params.team) q = q.eq("team_id", params.team);
      return q.order("match_id").order("player_id");
    }),
    loadCallahans(db, { matchIds }),
  ]);
  if (stats.error) fail("player stats read failed", stats.error);

  // One row per player per team: a player who moved team mid-event has two.
  const byPlayerTeam = new Map();
  (stats.data || []).forEach((row) => {
    if (!row.player?.id) return;
    const key = `${row.player_id}:${row.team_id}`;
    if (!byPlayerTeam.has(key)) {
      byPlayerTeam.set(key, { player: toPublicPlayer(row.player), team: toPublicTeam(row.team), matches: 0, totals: { ...EMPTY_STAT_LINE } });
    }
    const entry = byPlayerTeam.get(key);
    entry.matches += 1;
    entry.totals = addStatLines(
      entry.totals,
      toPublicStatLine({ ...row, callahans: callahans.get(`${row.match_id}:${row.player_id}`) || 0 }),
    );
  });

  const data = sortPlayersByName(
    [...byPlayerTeam.values()].map((entry) => ({ ...entry, name: entry.player.name, jersey_number: entry.player.jersey_number })),
  ).map(({ player, team, matches, totals }) => ({ player, team, matches_played: matches, ...totals }));

  return { data, cache: eventCache(event, "standings") };
}

// ---------------------------------------------------------------------------
// GET /events/{event}/spirit
// ---------------------------------------------------------------------------

async function loadFinalSpiritRows(db, matchIds) {
  const result = await selectAllRowsForIds(matchIds, (chunk) =>
    db
      .from("spirit_scores")
      .select(
        "id, match_id, rated_team_id, rules_knowledge, fouls_contact, self_control, positive_attitude, communication, submitted_at, is_final",
      )
      .eq("is_final", true)
      .in("match_id", chunk)
      .order("id"),
  );
  if (result.error) fail("spirit read failed", result.error);
  return result.data || [];
}

const spiritCategoryList = () => PUBLIC_SPIRIT_CATEGORIES.map(({ key, label }) => ({ key, label }));

async function getEventSpirit(db, [eventKey], query) {
  const params = readParams(query, { division: uuidParam });
  const event = await loadEvent(db, eventKey);
  const [eventData, matchRows] = await Promise.all([
    loadHierarchy(db, event.id),
    selectAllRows(() => db.from("matches").select("id").eq("event_id", event.id).order("id")),
  ]);
  if (matchRows.error) fail("matches read failed", matchRows.error);
  const ranking = buildSpiritRanking(await loadFinalSpiritRows(db, (matchRows.data || []).map((row) => row.id)));

  const round2 = (value) => (typeof value === "number" && Number.isFinite(value) ? Number(value.toFixed(2)) : null);
  const divisions = eventData.divisions
    .filter((division) => !params.division || division.id === params.division)
    .map((division) => {
      const teams = new Map();
      division.pools.forEach((pool) => pool.teams.forEach((entry) => teams.set(entry.team.id, entry.team)));
      const rows = [...teams.values()].map((team) => {
        const entry = ranking.get(team.id);
        return {
          team: toPublicTeam(team),
          games: entry?.games ?? 0,
          averages: toPublicSpiritCategories(entry?.averages, 2),
          average_total: entry ? round2(entry.total) : null,
        };
      });
      rows.sort(
        (a, b) =>
          (b.average_total ?? -1) - (a.average_total ?? -1) || String(a.team.name).localeCompare(String(b.team.name)),
      );
      return { division: toPublicDivision(division), teams: rows };
    });

  return {
    data: { scale_max: SPIRIT_SCALE_MAX, categories: spiritCategoryList(), divisions },
    cache: eventCache(event, "standings"),
  };
}

// ---------------------------------------------------------------------------
// GET /matches/{id}
// ---------------------------------------------------------------------------

async function getMatch(db, [matchId], query) {
  readParams(query, {});
  if (!isUuid(matchId)) throw notFound("Match");
  const [match] = await selectMatches((columns) => db.from("matches").select(columns).eq("id", matchId).order("id"));
  if (!match) throw notFound("Match");

  const [eventResult, node, stats, callahans, spiritRows] = await Promise.all([
    db.from("events").select(EVENT_COLUMNS).eq("id", match.event_id).maybeSingle(),
    db.from("bracket_nodes").select("name").eq("match_id", match.id).maybeSingle(),
    selectAllRows(() => db.from("player_match_stats").select(STAT_COLUMNS).eq("match_id", match.id).order("player_id")),
    loadCallahans(db, { matchIds: [match.id] }),
    loadFinalSpiritRows(db, [match.id]),
  ]);
  if (eventResult.error) fail("event read failed", eventResult.error);
  if (node.error) fail("bracket node read failed", node.error);
  if (stats.error) fail("player stats read failed", stats.error);

  const playerStats = sortPlayersByName(
    (stats.data || [])
      .filter((row) => row.player?.id)
      .map((row) => ({
        name: row.player.name,
        jersey_number: row.player.jersey_number,
        entry: {
          player: toPublicPlayer(row.player),
          team: toPublicTeam(row.team),
          ...toPublicStatLine({ ...row, callahans: callahans.get(`${row.match_id}:${row.player_id}`) || 0 }),
        },
      })),
  ).map(({ entry }) => entry);

  const spirit = latestFinalSpiritRows(spiritRows)
    .filter((row) => row.rated_team_id === match.team_a?.id || row.rated_team_id === match.team_b?.id)
    .map((row) => ({
      rated_team: row.rated_team_id === match.team_a?.id ? "team_a" : "team_b",
      team: toPublicTeam(row.rated_team_id === match.team_a?.id ? match.team_a : match.team_b),
      scores: toPublicSpiritCategories(row),
      total: row.total,
    }))
    .sort((a, b) => a.rated_team.localeCompare(b.rated_team));

  const event = eventResult.data;
  const status = toPublicMatchStatus(match.status);
  const open = ["live", "halftime", "scheduled"].includes(status) ? "live" : "standings";
  return {
    data: {
      ...toPublicMatch(match, { roundName: node.data?.name }),
      event: toPublicEvent(event),
      player_stats: playerStats,
      spirit: { scale_max: SPIRIT_SCALE_MAX, categories: spiritCategoryList(), scores: spirit },
    },
    cache: event ? eventCache(event, open) : open,
  };
}

// ---------------------------------------------------------------------------
// GET /teams/{id}
// ---------------------------------------------------------------------------

async function getTeam(db, [teamId], query) {
  readParams(query, {});
  if (!isUuid(teamId)) throw notFound("Team");
  const [team, divisionLinks, poolLinks] = await Promise.all([
    db.from("teams").select("id, name, short_name, attributes").eq("id", teamId).maybeSingle(),
    db.from("division_teams").select("division:divisions (id, name, event:events (" + EVENT_COLUMNS + "))").eq("team_id", teamId),
    db
      .from("pool_teams")
      .select("pool:pools (id, name, division:divisions (id, name, event:events (" + EVENT_COLUMNS + ")))")
      .eq("team_id", teamId),
  ]);
  if (team.error) fail("team read failed", team.error);
  if (!team.data) throw notFound("Team");
  if (divisionLinks.error) fail("team divisions read failed", divisionLinks.error);
  if (poolLinks.error) fail("team pools read failed", poolLinks.error);

  const byEvent = new Map();
  const note = (division) => {
    const event = division?.event;
    if (!event?.id) return;
    if (!byEvent.has(event.id)) byEvent.set(event.id, { event, divisions: new Map() });
    byEvent.get(event.id).divisions.set(division.id, division);
  };
  (divisionLinks.data || []).forEach((row) => note(row.division));
  (poolLinks.data || []).forEach((row) => note(row.pool?.division));

  const events = [...byEvent.values()]
    .sort((a, b) => String(b.event.start_date || "").localeCompare(String(a.event.start_date || "")))
    .map(({ event, divisions }) => ({
      event: toPublicEvent(event),
      divisions: [...divisions.values()].map(toPublicDivision),
    }));

  return { data: { ...toPublicTeamDetail(team.data), events }, cache: "reference" };
}

// ---------------------------------------------------------------------------
// GET /players/{id}
// ---------------------------------------------------------------------------

async function getPlayer(db, [playerId], query) {
  readParams(query, {});
  if (!isUuid(playerId)) throw notFound("Player");
  const [player, stats, callahans] = await Promise.all([
    db.from("player").select("id, name, jersey_number, gender_code").eq("id", playerId).maybeSingle(),
    selectAllRows(() =>
      db
        .from("player_match_stats")
        .select(
          "match_id, player_id, goals, assists, blocks, turnovers, team:teams (id, name, short_name), match:matches (id, event:events (" +
            EVENT_COLUMNS +
            "))",
        )
        .eq("player_id", playerId)
        .order("match_id"),
    ),
    loadCallahans(db, { playerId }),
  ]);
  if (player.error) fail("player read failed", player.error);
  if (!player.data) throw notFound("Player");
  if (stats.error) fail("player stats read failed", stats.error);

  let career = { matches_played: 0, ...EMPTY_STAT_LINE };
  const byEvent = new Map();
  (stats.data || []).forEach((row) => {
    const line = toPublicStatLine({ ...row, callahans: callahans.get(`${row.match_id}:${row.player_id}`) || 0 });
    career = { matches_played: career.matches_played + 1, ...addStatLines(career, line) };
    const event = row.match?.event;
    if (!event?.id) return;
    if (!byEvent.has(event.id)) byEvent.set(event.id, { event, teams: new Map(), matches: 0, totals: { ...EMPTY_STAT_LINE } });
    const entry = byEvent.get(event.id);
    entry.matches += 1;
    entry.totals = addStatLines(entry.totals, line);
    if (row.team?.id) entry.teams.set(row.team.id, row.team);
  });

  const events = [...byEvent.values()]
    .sort((a, b) => String(b.event.start_date || "").localeCompare(String(a.event.start_date || "")))
    .map(({ event, teams, matches, totals }) => ({
      event: toPublicEvent(event),
      teams: [...teams.values()].map(toPublicTeam),
      matches_played: matches,
      ...totals,
    }));

  return { data: { ...toPublicPlayer(player.data), career, events }, cache: "reference" };
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

/**
 * [pattern, handler]; `*` is a path parameter. A new route also needs an entry
 * in PUBLIC_API_ENDPOINTS (openapi.js), which feeds the OpenAPI description
 * and the guide page.
 */
export const ROUTES = [
  [["events"], listEvents],
  [["events", "*"], getEvent],
  [["events", "*", "matches"], listEventMatches],
  [["events", "*", "standings"], getEventStandings],
  [["events", "*", "brackets"], getEventBrackets],
  [["events", "*", "rosters"], getEventRosters],
  [["events", "*", "player-stats"], getEventPlayerStats],
  [["events", "*", "spirit"], getEventSpirit],
  [["matches", "*"], getMatch],
  [["teams", "*"], getTeam],
  [["players", "*"], getPlayer],
];

export function matchRoute(segments) {
  for (const [pattern, handler] of ROUTES) {
    if (pattern.length !== segments.length) continue;
    const params = [];
    const ok = pattern.every((part, index) => {
      if (part === "*") {
        params.push(segments[index]);
        return true;
      }
      return part === segments[index];
    });
    if (ok) return { handler, params };
  }
  return null;
}
