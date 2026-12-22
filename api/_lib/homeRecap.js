// The home page's off-season recap: the most recent event that has been
// played, its champions, key matches, final standings, spirit award and top
// scorers. Shown only while nothing is live or scheduled.
//
// Built from a Supabase client passed in, so the same code runs at the edge
// (api/home-summary.js, section "recap") and in the browser when the edge copy
// is unavailable (homeSummaryService.js imports this file). For that reason it
// may import only modules with relative `.js` imports and no Vite features.
//
// Standings come from src/utils/eventStandings.js, the same steps as the event
// page (EventWorkspaceTemplate.jsx) and the public API, so the recap can never
// rank a team differently from the event's own page.

import { selectAllRows, selectAllRowsForIds } from "../../src/services/fetchAllRows.js";
import {
  buildFinalStandings,
  getFinalStandingsModes,
  getPlayoffMatchIds,
  getUnfinishedSwissDivisionIds,
  isCompletedEventStatus,
  isPastEvent,
} from "../../src/utils/eventStandings.js";
import { getForfeitWinnerSide, isFinishedMatch, isForfeitMatch } from "../../src/utils/standings.js";
import { buildSpiritRanking } from "../../src/utils/spirit.js";
import { loadBrackets } from "./playoffResolve.js";

// Events ending within this many days of the most recent one count as the same
// weekend; of those, the one with the most rostered players is recapped (more
// players, more supporters).
const SAME_WEEKEND_DAYS = 3;
const KEY_MATCH_LIMIT = 4;
const TOP_PLAYER_LIMIT = 3;

const CANCELLED_EVENT_STATUSES = new Set(["canceled", "cancelled"]);

const EVENT_COLUMNS = "id, slug, name, type, start_date, end_date, location, Status";

// What eventStandings.js and loadBrackets need, plus media for a replay link.
const MATCH_COLUMNS = `
  id, event_id, division_id, pool_id, status, start_time, score_a, score_b,
  media_provider, media_url, media_link, has_media,
  team_a:teams!matches_team_a_fkey (id, name, short_name),
  team_b:teams!matches_team_b_fkey (id, name, short_name)
`;

const HIERARCHY_SELECT = `
  id,
  divisions:divisions (
    id, name,
    pools:pools (
      id, name,
      teams:pool_teams (seed, team:teams (id, name, short_name))
    )
  )
`;

function check(label, { data, error }) {
  if (error) throw new Error(`${label}: ${error.message || "read failed"}`);
  return data;
}

const dateKey = (value) => (typeof value === "string" ? value.slice(0, 10) : "");
const eventDateKey = (event) => dateKey(event.end_date) || dateKey(event.start_date);
const daysBetween = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

const toTeam = (team) => (team?.id ? { id: team.id, name: team.name || null, short_name: team.short_name || null } : null);

const toEvent = (event) => ({
  id: event.id,
  slug: event.slug || null,
  name: event.name || null,
  type: event.type || null,
  start_date: event.start_date || null,
  end_date: event.end_date || null,
  location: event.location || null,
});

async function countRows(db, table, column, value) {
  const { count, error } = await db.from(table).select("id", { count: "exact", head: true }).eq(column, value);
  if (error) throw new Error(`${table} count: ${error.message || "read failed"}`);
  return count ?? 0;
}

async function countFinishedMatches(db, eventId) {
  const { count, error } = await db
    .from("matches")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .in("status", ["finished", "completed"]);
  if (error) throw new Error(`finished matches count: ${error.message || "read failed"}`);
  return count ?? 0;
}

/**
 * The event to recap: the past event with the latest date that has a finished
 * match; if others with finished matches ended the same weekend, the one with
 * the most rostered players. Null when no event qualifies.
 */
async function pickRecapEvent(db, events) {
  const past = events
    .filter((event) => !CANCELLED_EVENT_STATUSES.has(String(event.Status || "").toLowerCase()))
    .filter((event) => isPastEvent({ status: event.Status, endDate: event.end_date }))
    .filter((event) => eventDateKey(event))
    .sort((a, b) => eventDateKey(b).localeCompare(eventDateKey(a)));

  let latest = null;
  for (const event of past) {
    if ((await countFinishedMatches(db, event.id)) > 0) {
      latest = event;
      break;
    }
  }
  if (!latest) return null;

  const sameWeekend = past.filter(
    (event) => event.id !== latest.id && daysBetween(eventDateKey(event), eventDateKey(latest)) <= SAME_WEEKEND_DAYS,
  );
  if (!sameWeekend.length) return latest;

  const candidates = [latest];
  for (const event of sameWeekend) {
    if ((await countFinishedMatches(db, event.id)) > 0) candidates.push(event);
  }
  const sized = await Promise.all(
    candidates.map(async (event) => ({ event, players: await countRows(db, "team_roster", "event_id", event.id) })),
  );
  // Stable: on equal rosters the most recent stays first.
  sized.sort((a, b) => b.players - a.players);
  return sized[0].event;
}

async function loadHierarchy(db, eventId) {
  const data = check("hierarchy", await db.from("events").select(HIERARCHY_SELECT).eq("id", eventId).maybeSingle());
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

const hasResult = (match) => isFinishedMatch(match?.status) || isForfeitMatch(match);

function toKeyMatch(match, label) {
  const forfeitSide = isForfeitMatch(match) ? getForfeitWinnerSide(match) : null;
  return {
    id: match.id,
    label: label || null,
    status: match.status || null,
    start_time: match.start_time || null,
    team_a: toTeam(match.team_a),
    team_b: toTeam(match.team_b),
    // A forfeit carries no score (WFDF A7.3.5); its winner is named instead.
    score_a: forfeitSide ? null : match.score_a ?? null,
    score_b: forfeitSide ? null : match.score_b ?? null,
    forfeit_winner: forfeitSide,
    media_url: match.media_url || null,
    media_link: match.media_link || null,
    media_provider: match.media_provider || null,
    has_media: Boolean(match.has_media),
  };
}

/**
 * The division's most important games, most important first: games between
 * two of the top four, then by the sum of the two teams' final places, so with
 * a full bracket the order is final, semifinals, 3rd place, then the games of
 * the teams placed next (quarterfinals, 5th place...). Ties go to
 * the later round, then the later start. Playoff games only when the division
 * had any (Swiss rounds are a pool stage, not playoffs); otherwise every game,
 * which surfaces the games between the top teams of a league.
 */
function pickKeyMatches({ division, matches, brackets, placeByTeam }) {
  const nodeByMatch = new Map();
  (brackets || []).forEach((bracket) => {
    const swiss = String(bracket?.type || "").toLowerCase() === "swiss";
    (bracket?.nodes || []).forEach((node) => {
      if (node?.match_id) nodeByMatch.set(node.match_id, { node, swiss });
    });
  });

  const played = matches.filter(
    (match) => match.division_id === division.id && hasResult(match) && match.team_a?.id && match.team_b?.id,
  );
  const playoff = played.filter((match) => nodeByMatch.has(match.id) && !nodeByMatch.get(match.id).swiss);
  const pool = playoff.length ? playoff : played;

  const unplaced = 1000;
  const placeA = (match) => placeByTeam.get(match.team_a.id) ?? unplaced;
  const placeB = (match) => placeByTeam.get(match.team_b.id) ?? unplaced;
  // Games between two of the top four first (final, semifinals, 3rd place),
  // so a quarterfinal the champion won does not come before the 3rd place game.
  const tier = (match) => (Math.max(placeA(match), placeB(match)) <= 4 ? 0 : 1);
  const weight = (match) => placeA(match) + placeB(match);
  const round = (match) => Number(nodeByMatch.get(match.id)?.node?.round) || 0;
  const start = (match) => Date.parse(match.start_time || "") || 0;

  return pool
    .sort((a, b) => tier(a) - tier(b) || weight(a) - weight(b) || round(b) - round(a) || start(b) - start(a))
    .slice(0, KEY_MATCH_LIMIT)
    .map((match) => {
      const name = playoff.length ? nodeByMatch.get(match.id)?.node?.name : null;
      return toKeyMatch(match, typeof name === "string" && name.trim() ? name.trim() : null);
    });
}

/** The division's best average spirit total; every team level with it on two decimals. */
function pickSpiritAward(teamIds, ranking, teamById) {
  const rows = teamIds
    .map((id) => ({ id, entry: ranking.get(id) }))
    .filter(({ entry }) => entry && entry.games > 0 && Number.isFinite(entry.total));
  if (!rows.length) return null;
  const best = Math.max(...rows.map(({ entry }) => Number(entry.total.toFixed(2))));
  const teams = rows
    .filter(({ entry }) => Number(entry.total.toFixed(2)) === best)
    .map(({ id }) => teamById.get(id))
    .filter(Boolean);
  return teams.length ? { teams, total: best } : null;
}

async function loadSpiritRanking(db, matchIds) {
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
  return buildSpiritRanking(check("spirit scores", result) || []);
}

/** Leaders in one stat across the event; everyone level with the leader, up to a few. */
function pickLeaders(totals, key) {
  const rows = [...totals.values()].filter((row) => row[key] > 0);
  if (!rows.length) return null;
  const best = Math.max(...rows.map((row) => row[key]));
  const players = rows
    .filter((row) => row[key] === best)
    .sort((a, b) => String(a.player.name || "").localeCompare(String(b.player.name || "")))
    .slice(0, TOP_PLAYER_LIMIT)
    .map(({ player, team }) => ({ player, team }));
  return { value: best, players };
}

async function loadPlayerLeaders(db, matchIds) {
  const result = await selectAllRowsForIds(matchIds, (chunk) =>
    db
      .from("player_match_stats")
      .select("match_id, player_id, team_id, goals, assists, player:player (id, name, jersey_number), team:teams (id, name, short_name)")
      .in("match_id", chunk)
      .order("match_id")
      .order("player_id"),
  );
  // Per player across the event, the same totals as the event's Player
  // statistics page (goals and assists; Callahans are counted separately there).
  const totals = new Map();
  (check("player stats", result) || []).forEach((row) => {
    if (!row.player?.id) return;
    if (!totals.has(row.player.id)) {
      totals.set(row.player.id, {
        player: { id: row.player.id, name: row.player.name || null, jersey_number: row.player.jersey_number ?? null },
        team: toTeam(row.team),
        goals: 0,
        assists: 0,
      });
    }
    const entry = totals.get(row.player.id);
    entry.goals += row.goals ?? 0;
    entry.assists += row.assists ?? 0;
  });
  // Goals and assists together, for the compact (phone) recap.
  totals.forEach((entry) => {
    entry.points = entry.goals + entry.assists;
  });
  return {
    goals: pickLeaders(totals, "goals"),
    assists: pickLeaders(totals, "assists"),
    points: pickLeaders(totals, "points"),
  };
}

/**
 * The recap, or `{ event: null }` when no event has been played yet.
 * Essential reads throw (the caller then keeps its previous copy); the spirit
 * award and top players are extras and are left out when they fail.
 */
export async function buildHomeRecap(db) {
  const events = check(
    "events",
    await selectAllRows(() =>
      db.from("events").select(EVENT_COLUMNS).order("start_date", { ascending: true, nullsFirst: false }).order("id"),
    ),
  );

  const event = await pickRecapEvent(db, events || []);
  if (!event) return { event: null, divisions: [], leaders: null, loadedAt: new Date().toISOString() };

  const [eventData, matchesResult] = await Promise.all([
    loadHierarchy(db, event.id),
    selectAllRows(() =>
      db
        .from("matches")
        .select(MATCH_COLUMNS)
        .eq("event_id", event.id)
        .order("start_time", { ascending: true, nullsFirst: false })
        .order("id"),
    ),
  ]);
  const matches = check("matches", matchesResult) || [];
  const brackets = await loadBrackets(db, event.id, matches);
  const matchIds = matches.map((match) => match.id);

  const [spiritResult, leadersResult] = await Promise.allSettled([
    loadSpiritRanking(db, matchIds),
    loadPlayerLeaders(db, matchIds),
  ]);
  const spiritRanking = spiritResult.status === "fulfilled" ? spiritResult.value : null;

  // The same steps as EventWorkspaceTemplate.jsx.
  const playoffMatchIds = getPlayoffMatchIds(brackets);
  const modeByDivision = getFinalStandingsModes({
    eventData,
    matches,
    playoffMatchIds,
    isEventCompleted: isCompletedEventStatus(event.Status),
    unfinishedSwissDivisionIds: getUnfinishedSwissDivisionIds(brackets, matches),
  });
  const finals = new Map(
    buildFinalStandings({ eventData, matches, brackets, modeByDivision }).map((table) => [table.id, table]),
  );

  const teamById = new Map();
  eventData.divisions.forEach((division) =>
    division.pools.forEach((pool) => pool.teams.forEach((entry) => teamById.set(entry.team.id, toTeam(entry.team)))),
  );
  matches.forEach((match) =>
    [match.team_a, match.team_b].forEach((team) => team?.id && !teamById.has(team.id) && teamById.set(team.id, toTeam(team))),
  );

  const divisions = eventData.divisions
    .map((division) => {
      const final = finals.get(division.id);
      if (!final?.rows?.length) return null;

      const standings = final.rows.map((row) => ({
        rank: String(row.rank ?? ""),
        team: teamById.get(row.id) || { id: row.id, name: row.name || null, short_name: row.shortName || null },
        wins: row.wins ?? 0,
        losses: row.losses ?? 0,
        score_diff: Number.isFinite(row.scoreDiff) ? row.scoreDiff : 0,
      }));
      const placeByTeam = new Map(
        standings.map((row) => [row.team.id, Number.parseInt(row.rank, 10) || Number.MAX_SAFE_INTEGER]),
      );
      const keyMatches = pickKeyMatches({ division, matches, brackets, placeByTeam });

      // A shared first place ("1=") names no champion.
      const champion = standings[0]?.rank === "1" ? standings[0].team : null;
      const runnerUp = standings.find((row) => row.rank === "2")?.team || null;
      const decider = keyMatches[0];
      const deciderTeams = decider ? [decider.team_a?.id, decider.team_b?.id] : [];
      // "in the final" only for a bracket game between first and second.
      const championFinal =
        champion && runnerUp && decider?.label && deciderTeams.includes(champion.id) && deciderTeams.includes(runnerUp.id)
          ? decider.id
          : null;

      const teamIds = standings.map((row) => row.team.id);
      return {
        id: division.id,
        name: division.name || "Division",
        scope: final.mode === "playoffs" ? "playoffs" : "all_games",
        champion,
        runner_up: runnerUp,
        champion_final_match_id: championFinal,
        spirit: spiritRanking ? pickSpiritAward(teamIds, spiritRanking, teamById) : null,
        key_matches: keyMatches,
        standings,
      };
    })
    .filter(Boolean);

  return {
    event: toEvent(event),
    divisions,
    leaders: leadersResult.status === "fulfilled" ? leadersResult.value : null,
    loadedAt: new Date().toISOString(),
  };
}
