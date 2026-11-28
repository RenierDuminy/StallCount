import { supabase } from "./supabaseClient";
import { getMatchesByIds, updateMatchParticipants } from "./matchService";
import { MATCH_STATUS, isPendingStatus } from "../constants/statusCodes";

const BRACKET_FIELDS = "id, event_id, name, type, is_locked, created_at";
// brackets.settings comes with migration 20261105130000_swiss_variants.sql.
// Reads fall back to BRACKET_FIELDS until it has run; a write that needs the
// column refuses instead, because a Swiss draw silently losing its settings
// would run under the wrong rules.
const BRACKET_FIELDS_WITH_SETTINGS = `${BRACKET_FIELDS}, settings`;
const SETTINGS_MIGRATION_MESSAGE =
  "This needs the database update supabase/migrations/20261105130000_swiss_variants.sql. Run it in the Supabase SQL editor, then try again.";
const BRACKET_NODE_FIELDS = "*";

function isMissingSettingsColumn(error) {
  const text = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return error?.code === "42703" || error?.code === "PGRST204" || (text.includes("settings") && text.includes("column"));
}

// Run a brackets query selecting settings, retrying without it if the column
// does not exist yet.
async function withSettingsColumn(run) {
  const result = await run(BRACKET_FIELDS_WITH_SETTINGS);
  if (result.error && isMissingSettingsColumn(result.error)) {
    return run(BRACKET_FIELDS);
  }
  return result;
}

function hasSettings(settings) {
  return Boolean(settings && typeof settings === "object" && Object.keys(settings).length);
}
// Canceled matches still carry a recorded score line (e.g. a forfeit recorded
// under the old convention), so they resolve a winner/loser for advancement
// just like a played match does. The explicit forfeit codes (forfeit /
// forfeit_teamA / forfeit_teamB) resolve a winner the same way.
//
// This list used to omit "final" while PlayoffStructurePage.jsx included it,
// so the same match could be finished enough to seed a pool but not finished
// enough to advance a winner. Both now use this one set; the server-side copy
// in api/_lib/playoffResolve.js is kept identical (it cannot import from src).
export const FINISHED_MATCH_STATUSES = new Set([
  "finished",
  "completed",
  "final",
  "canceled",
  "cancelled",
  "forfeit",
  "forfeit_teama",
  "forfeit_teamb",
]);

function normalizeLookupText(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function formatNodeFallbackLabel(node) {
  return `Round ${node?.round ?? "--"} / Position ${node?.position ?? "--"}`;
}

function getNodeDisplayName(node) {
  const explicitName = typeof node?.name === "string" ? node.name.trim() : "";
  return explicitName || formatNodeFallbackLabel(node);
}

function formatAdvanceTarget(targetId, side, nodeLookup = new Map()) {
  if (!targetId) return null;
  const sideLabel = side ? ` (${String(side).toUpperCase()} side)` : "";
  const targetNode = nodeLookup.get(targetId);
  const targetLabel = targetNode ? getNodeDisplayName(targetNode) : targetId;
  return `${targetLabel}${sideLabel}`;
}

function getEntryRows(entry) {
  if (Array.isArray(entry?.rows)) {
    return entry.rows;
  }
  if (Array.isArray(entry)) {
    return entry;
  }
  return [];
}

function isEntryReady(entry) {
  if (entry && typeof entry === "object" && "ready" in entry) {
    return entry.ready !== false;
  }
  return true;
}

function resolvePoolRankSource(source, standingsIndex = {}) {
  const rankValue = Number(source?.rank ?? source?.seed);
  if (!Number.isInteger(rankValue) || rankValue < 1) {
    return {
      resolved: false,
      reason: "invalid rank",
    };
  }

  const poolId = source?.poolId || source?.pool_id || null;
  const divisionId = source?.divisionId || source?.division_id || null;
  const poolKey = normalizeLookupText(source?.poolName || source?.poolLabel || "");
  const divisionKey = normalizeLookupText(source?.divisionName || source?.divisionLabel || "");
  const scopedPoolKey = poolKey && divisionKey ? `${divisionKey}::${poolKey}` : "";

  const candidates = [
    poolId ? standingsIndex?.poolsById?.[poolId] : null,
    scopedPoolKey ? standingsIndex?.poolsByScopedName?.[scopedPoolKey] : null,
    poolKey ? standingsIndex?.poolsByName?.[poolKey] : null,
    divisionId ? standingsIndex?.divisionsById?.[divisionId] : null,
    divisionKey ? standingsIndex?.divisionsByName?.[divisionKey] : null,
  ].filter(Boolean);

  const entry = candidates[0] || null;
  if (!entry) {
    return {
      resolved: false,
      reason: "standings source not found",
    };
  }

  if (!isEntryReady(entry)) {
    return {
      resolved: false,
      reason: "source matches not complete",
    };
  }

  const rows = getEntryRows(entry);
  const team = rows[rankValue - 1] || null;
  if (!team?.id) {
    return {
      resolved: false,
      reason: `rank ${rankValue} not available`,
    };
  }

  return {
    resolved: true,
    teamId: team.id,
    teamName: team.name || team.shortName || `Rank ${rankValue}`,
  };
}

function resolveStaticTeamSource(source) {
  const teamId = source?.teamId || source?.team_id || null;
  if (!teamId) {
    return {
      resolved: false,
      reason: "static team source missing team id",
    };
  }

  return {
    resolved: true,
    teamId,
    teamName: source?.teamName || source?.teamLabel || "Team",
  };
}

function resolveMatchOutcomeSource(source, nodeLookup = new Map(), outcome = "winner") {
  const nodeId = source?.nodeId || source?.node_id || null;
  const matchId = source?.matchId || source?.match_id || null;
  let targetNode = null;

  if (nodeId) {
    targetNode = nodeLookup.get(nodeId) || null;
  } else if (matchId) {
    targetNode =
      Array.from(nodeLookup.values()).find((node) => node?.match_id === matchId) || null;
  }

  const match = targetNode?.match || null;
  const status = (match?.status || "").toString().trim().toLowerCase();
  if (!match || !FINISHED_MATCH_STATUSES.has(status)) {
    return {
      resolved: false,
      reason: "source match not complete",
    };
  }

  if (typeof match.score_a !== "number" || typeof match.score_b !== "number") {
    return {
      resolved: false,
      reason: "source match score missing",
    };
  }

  if (match.score_a === match.score_b) {
    return {
      resolved: false,
      reason: "source match is tied",
    };
  }

  const winner = match.score_a > match.score_b ? match.team_a : match.team_b;
  const loser = match.score_a > match.score_b ? match.team_b : match.team_a;
  const team = outcome === "winner" ? winner : loser;

  if (!team?.id) {
    return {
      resolved: false,
      reason: "source match participants missing",
    };
  }

  return {
    resolved: true,
    teamId: team.id,
    teamName: team.name || team.short_name || "Team",
  };
}

function resolveBracketSource(source, context = {}) {
  if (!source || typeof source !== "object") {
    return {
      resolved: false,
      reason: "source missing",
    };
  }

  const type = String(source.type || "").trim().toLowerCase();
  if (type === "pool_rank") {
    return resolvePoolRankSource(source, context.standingsIndex);
  }
  if (type === "static_team") {
    return resolveStaticTeamSource(source);
  }
  if (type === "winner" || type === "match_winner") {
    return resolveMatchOutcomeSource(source, context.nodeLookup, "winner");
  }
  if (type === "loser" || type === "match_loser") {
    return resolveMatchOutcomeSource(source, context.nodeLookup, "loser");
  }

  return {
    resolved: false,
    reason: `unsupported source type: ${type || "unknown"}`,
  };
}

export async function getBracketsByEvent(eventId) {
  if (!eventId) {
    return [];
  }

  const { data: bracketRows, error: bracketError } = await withSettingsColumn((columns) =>
    supabase
      .from("brackets")
      .select(columns)
      .eq("event_id", eventId)
      .order("created_at", { ascending: true }),
  );

  if (bracketError) {
    throw new Error(bracketError.message || "Failed to load brackets.");
  }

  const brackets = Array.isArray(bracketRows) ? bracketRows : [];
  if (!brackets.length) {
    return [];
  }

  const bracketIds = brackets.map((bracket) => bracket.id).filter(Boolean);
  const { data: nodeRows, error: nodeError } = await supabase
    .from("bracket_nodes")
    .select(BRACKET_NODE_FIELDS)
    .in("bracket_id", bracketIds);

  if (nodeError) {
    throw new Error(nodeError.message || "Failed to load bracket nodes.");
  }

  const nodes = Array.isArray(nodeRows) ? nodeRows : [];
  const linkedMatchIds = Array.from(
    new Set(
      nodes
        .map((node) => node.match_id)
        .filter((matchId) => typeof matchId === "string" && matchId),
    ),
  );
  const linkedMatches = await getMatchesByIds(linkedMatchIds);
  const matchLookup = new Map((linkedMatches || []).map((match) => [match.id, match]));
  const nodeLookup = new Map(nodes.map((node) => [node.id, node]));

  return brackets.map((bracket) => ({
    ...bracket,
    nodes: nodes
      .filter((node) => node.bracket_id === bracket.id)
      .sort(
        (left, right) =>
          (left.round ?? Number.MAX_SAFE_INTEGER) - (right.round ?? Number.MAX_SAFE_INTEGER) ||
          (left.position ?? Number.MAX_SAFE_INTEGER) - (right.position ?? Number.MAX_SAFE_INTEGER),
      )
      .map((node) => ({
        ...node,
        match: node.match_id ? matchLookup.get(node.match_id) || null : null,
        winnerTargetLabel: formatAdvanceTarget(
          node.advance_to_winner,
          node.advance_to_winner_side,
          nodeLookup,
        ),
        loserTargetLabel: formatAdvanceTarget(
          node.advance_to_loser,
          node.advance_to_loser_side,
          nodeLookup,
        ),
      })),
  }));
}

export async function createBracket(payload = {}) {
  const insertPayload = {
    event_id: payload.eventId,
    name: payload.name,
    type: payload.type,
    is_locked: Boolean(payload.isLocked),
  };
  if (hasSettings(payload.settings)) {
    insertPayload.settings = payload.settings;
  }

  const insert = (columns) =>
    supabase.from("brackets").insert(insertPayload).select(columns).maybeSingle();

  let { data, error } = await insert(BRACKET_FIELDS_WITH_SETTINGS);
  if (error && isMissingSettingsColumn(error)) {
    if (insertPayload.settings) {
      throw new Error(SETTINGS_MIGRATION_MESSAGE);
    }
    ({ data, error } = await insert(BRACKET_FIELDS));
  }

  if (error) {
    throw new Error(error.message || "Failed to create bracket.");
  }

  return data || null;
}

export async function updateBracket(bracketId, payload = {}) {
  if (!bracketId) {
    throw new Error("Bracket ID is required.");
  }

  const updatePayload = {};
  if ("name" in payload) updatePayload.name = payload.name;
  if ("type" in payload) updatePayload.type = payload.type;
  if ("isLocked" in payload) updatePayload.is_locked = Boolean(payload.isLocked);

  // Settings are fixed when a Swiss draw is created (changing its format
  // mid-event would re-pair rounds under different rules), so this never
  // writes them; it only reads them back.
  const { data, error } = await withSettingsColumn((columns) =>
    supabase.from("brackets").update(updatePayload).eq("id", bracketId).select(columns).maybeSingle(),
  );

  if (error) {
    throw new Error(error.message || "Failed to update bracket.");
  }
  // RLS refuses an UPDATE silently (success, zero rows): with no row back,
  // nothing was saved, so say so rather than showing "Updated".
  if (!data) {
    throw new Error(NOT_SAVED_MESSAGE);
  }

  return data;
}

// Shown when RLS refused a bracket write: Supabase reports success with zero
// rows, so the row is read back and an empty result is reported here.
const NOT_SAVED_MESSAGE =
  "Nothing was saved. You may not have permission to change this bracket, or it no longer exists.";
const NOT_DELETED_MESSAGE =
  "Nothing was deleted. You may not have permission to delete this, or it was already removed.";

export async function deleteBracket(bracketId) {
  if (!bracketId) {
    throw new Error("Bracket ID is required.");
  }

  const { data, error } = await supabase
    .from("brackets")
    .delete()
    .eq("id", bracketId)
    .select("id");

  if (error) {
    throw new Error(error.message || "Failed to delete bracket.");
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(NOT_DELETED_MESSAGE);
  }
}

export async function createBracketNode(payload = {}) {
  const insertPayload = {
    bracket_id: payload.bracketId,
    name: payload.name || null,
    round: payload.round,
    position: payload.position,
    match_id: payload.matchId || null,
    source_a: payload.sourceA || {},
    source_b: payload.sourceB || {},
    advance_to_winner: payload.advanceToWinner || null,
    advance_to_winner_side: payload.advanceToWinnerSide || null,
    advance_to_loser: payload.advanceToLoser || null,
    advance_to_loser_side: payload.advanceToLoserSide || null,
  };

  const { data, error } = await supabase
    .from("bracket_nodes")
    .insert(insertPayload)
    .select(BRACKET_NODE_FIELDS)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to create bracket node.");
  }

  return data || null;
}

export async function updateBracketNode(nodeId, payload = {}) {
  if (!nodeId) {
    throw new Error("Bracket node ID is required.");
  }

  const updatePayload = {};
  if ("name" in payload) updatePayload.name = payload.name || null;
  if ("round" in payload) updatePayload.round = payload.round;
  if ("position" in payload) updatePayload.position = payload.position;
  if ("matchId" in payload) updatePayload.match_id = payload.matchId || null;
  if ("sourceA" in payload) updatePayload.source_a = payload.sourceA || {};
  if ("sourceB" in payload) updatePayload.source_b = payload.sourceB || {};
  if ("advanceToWinner" in payload) updatePayload.advance_to_winner = payload.advanceToWinner || null;
  if ("advanceToWinnerSide" in payload) {
    updatePayload.advance_to_winner_side = payload.advanceToWinnerSide || null;
  }
  if ("advanceToLoser" in payload) updatePayload.advance_to_loser = payload.advanceToLoser || null;
  if ("advanceToLoserSide" in payload) {
    updatePayload.advance_to_loser_side = payload.advanceToLoserSide || null;
  }

  const { data, error } = await supabase
    .from("bracket_nodes")
    .update(updatePayload)
    .eq("id", nodeId)
    .select(BRACKET_NODE_FIELDS)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to update bracket node.");
  }
  if (!data) {
    throw new Error(NOT_SAVED_MESSAGE);
  }

  return data;
}

export async function deleteBracketNode(nodeId) {
  if (!nodeId) {
    throw new Error("Bracket node ID is required.");
  }

  const { data, error } = await supabase
    .from("bracket_nodes")
    .delete()
    .eq("id", nodeId)
    .select("id");

  if (error) {
    throw new Error(error.message || "Failed to delete bracket node.");
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(NOT_DELETED_MESSAGE);
  }
}

/**
 * The bracket node a match is linked to, with its bracket's name and lock, or
 * null when the match is not part of a bracket.
 */
export async function getBracketNodeForMatch(matchId) {
  if (!matchId) return null;
  const { data, error } = await supabase
    .from("bracket_nodes")
    .select("id, name, round, position, bracket_id, source_a, source_b, bracket:brackets(id, name, type, is_locked)")
    .eq("match_id", matchId)
    .limit(1);
  if (error) {
    throw new Error(error.message || "Failed to look up the match's bracket game.");
  }
  return Array.isArray(data) && data.length ? data[0] : null;
}

/** True when both of a node's sources are fixed teams (set by hand). */
export function isNodePinned(node) {
  return node?.source_a?.type === "static_team" && node?.source_b?.type === "static_team";
}

/**
 * Pin a bracket game to the teams a director chose, so playoff resolution
 * stops replacing them: the node's sources become fixed teams. The original
 * sources (a seed, a winner) are replaced; to undo, set them again on
 * /admin/playoff-structure.
 */
export async function pinBracketNodeTeams(nodeId, { teamAId, teamAName, teamBId, teamBName }) {
  if (!nodeId || !teamAId || !teamBId) {
    throw new Error("Both teams are needed to keep a bracket game's teams.");
  }
  return updateBracketNode(nodeId, {
    sourceA: { type: "static_team", teamId: teamAId, teamName: teamAName || "Team" },
    sourceB: { type: "static_team", teamId: teamBId, teamName: teamBName || "Team" },
  });
}

const PLAYOFF_RESOLVE_ENDPOINT = "/api/playoff-resolve";

async function getAccessToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw new Error(error.message || "Unable to read the current session.");
  }
  const token = data?.session?.access_token;
  if (!token) {
    throw new Error("You must be signed in to resolve playoffs.");
  }
  return token;
}

async function readApiResponse(response) {
  // A non-JSON body (a proxy error page, say) must still surface the status
  // rather than throwing a parse error over it.
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.ok === false) {
    throw new Error(
      payload?.error?.message || `Playoff resolver failed (${response.status}).`,
    );
  }

  return payload;
}

/**
 * Run resolution for one event, server-side.
 *
 * The maths lives in api/_lib/playoffResolve.js rather than here so the manual
 * button and the scheduled sweeper cannot drift apart. It resolves to a fixed
 * point, so a QF -> SF -> Final chain whose earlier rounds are already played
 * fills in one call instead of one press per round.
 */
export async function requestPlayoffResolve(eventId) {
  if (!eventId) {
    throw new Error("Event ID is required.");
  }

  const accessToken = await getAccessToken();
  const response = await fetch(PLAYOFF_RESOLVE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ eventId }),
  });

  const payload = await readApiResponse(response);
  return payload?.result || null;
}

/** Last sweep outcome plus this event's pending/blocked nodes. */
export async function getPlayoffResolveStatus(eventId) {
  const accessToken = await getAccessToken();
  const url = eventId
    ? `${PLAYOFF_RESOLVE_ENDPOINT}?eventId=${encodeURIComponent(eventId)}`
    : PLAYOFF_RESOLVE_ENDPOINT;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  const payload = await readApiResponse(response);
  return payload?.status || null;
}

/** Per-event opt-in for the scheduled sweeper. */
export async function setEventAutoResolve(eventId, enabled) {
  if (!eventId) {
    throw new Error("Event ID is required.");
  }

  const { data, error } = await supabase
    .from("events")
    .update({ auto_resolve_playoffs: Boolean(enabled) })
    .eq("id", eventId)
    .select("id, auto_resolve_playoffs")
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to update auto-resolve setting.");
  }

  return data || null;
}

export async function getEventAutoResolve(eventId) {
  if (!eventId) {
    return false;
  }

  const { data, error } = await supabase
    .from("events")
    .select("auto_resolve_playoffs")
    .eq("id", eventId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to read auto-resolve setting.");
  }

  return Boolean(data?.auto_resolve_playoffs);
}

const SCHEDULE_FIELDS =
  "id, event_id, bracket_id, label, resolve_at, node_ids, enabled, created_at, updated_at";

/**
 * Release schedules for an event.
 *
 * A schedule is "these specific games may fill in at this time". Groups are
 * arbitrary — they need not line up with a bracket round — and an event has as
 * many as it needs, so the UI adds and removes rows rather than assuming a
 * fixed QF/SF/Final shape.
 */
export async function getPlayoffSchedules(eventId) {
  if (!eventId) {
    return [];
  }

  const { data, error } = await supabase
    .from("playoff_resolve_schedules")
    .select(SCHEDULE_FIELDS)
    .eq("event_id", eventId)
    .order("resolve_at", { ascending: true });

  if (error) {
    throw new Error(error.message || "Failed to load playoff schedules.");
  }

  return Array.isArray(data) ? data : [];
}

export async function createPlayoffSchedule(payload = {}) {
  if (!payload.eventId || !payload.bracketId) {
    throw new Error("Event and bracket are required.");
  }
  if (!payload.resolveAt) {
    throw new Error("A release time is required.");
  }

  const { data, error } = await supabase
    .from("playoff_resolve_schedules")
    .insert({
      event_id: payload.eventId,
      bracket_id: payload.bracketId,
      label: payload.label || null,
      resolve_at: payload.resolveAt,
      node_ids: Array.isArray(payload.nodeIds) ? payload.nodeIds.filter(Boolean) : [],
      enabled: payload.enabled === undefined ? true : Boolean(payload.enabled),
    })
    .select(SCHEDULE_FIELDS)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to create the schedule.");
  }

  return data || null;
}

export async function updatePlayoffSchedule(scheduleId, payload = {}) {
  if (!scheduleId) {
    throw new Error("Schedule ID is required.");
  }

  const updatePayload = { updated_at: new Date().toISOString() };
  if ("label" in payload) updatePayload.label = payload.label || null;
  if ("resolveAt" in payload) updatePayload.resolve_at = payload.resolveAt;
  if ("bracketId" in payload) updatePayload.bracket_id = payload.bracketId;
  if ("enabled" in payload) updatePayload.enabled = Boolean(payload.enabled);
  if ("nodeIds" in payload) {
    updatePayload.node_ids = Array.isArray(payload.nodeIds)
      ? payload.nodeIds.filter(Boolean)
      : [];
  }

  const { data, error } = await supabase
    .from("playoff_resolve_schedules")
    .update(updatePayload)
    .eq("id", scheduleId)
    .select(SCHEDULE_FIELDS)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "Failed to update the schedule.");
  }

  return data || null;
}

export async function deletePlayoffSchedule(scheduleId) {
  if (!scheduleId) {
    throw new Error("Schedule ID is required.");
  }

  const { error } = await supabase
    .from("playoff_resolve_schedules")
    .delete()
    .eq("id", scheduleId);

  if (error) {
    throw new Error(error.message || "Failed to delete the schedule.");
  }
}

/**
 * @deprecated Use `requestPlayoffResolve` instead.
 *
 * The legacy client-side resolver. Superseded by api/_lib/playoffResolve.js,
 * which the Playoff Structure page and the scheduled sweeper both go through,
 * so the two cannot drift. Kept only so nothing breaks if an older caller
 * surfaces; it is no longer wired to any UI.
 *
 * It differs from the server implementation in ways that matter: it makes a
 * single unordered pass (so a QF -> SF -> Final chain needs repeated calls),
 * ignores `brackets.is_locked` and the release schedules, and seeds from
 * whatever `standingsIndex` the caller passes rather than the WFDF ladder.
 */
export async function resolveBracketMatchesForEvent({ eventId, standingsIndex, brackets }) {
  const structure = Array.isArray(brackets) ? brackets : await getBracketsByEvent(eventId);
  const flatNodes = structure.flatMap((bracket) => bracket?.nodes || []);
  const nodeLookup = new Map(flatNodes.map((node) => [node.id, node]));
  const updates = [];
  const skipped = [];

  for (const node of flatNodes) {
    const nodeName = getNodeDisplayName(node);

    if (!node?.match_id) {
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: "node has no linked match",
      });
      continue;
    }

    const sourceA = resolveBracketSource(node.source_a, { standingsIndex, nodeLookup });
    const sourceB = resolveBracketSource(node.source_b, { standingsIndex, nodeLookup });

    if (!sourceA.resolved || !sourceB.resolved) {
      const reasons = [sourceA.reason, sourceB.reason].filter(Boolean).join(" | ");
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: reasons || "unable to resolve bracket sources",
      });
      continue;
    }

    if (sourceA.teamId === sourceB.teamId) {
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: "resolved teams are identical",
      });
      continue;
    }

    const alreadyAssigned =
      node.match?.team_a?.id === sourceA.teamId && node.match?.team_b?.id === sourceB.teamId;

    if (alreadyAssigned) {
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: "match already assigned",
      });
      continue;
    }

    const updatedMatch = await updateMatchParticipants(node.match_id, {
      teamAId: sourceA.teamId,
      teamBId: sourceB.teamId,
    });

    updates.push({
      nodeId: node.id,
      nodeName,
      matchId: node.match_id,
      teamAId: sourceA.teamId,
      teamAName: sourceA.teamName,
      teamBId: sourceB.teamId,
      teamBName: sourceB.teamName,
      match: updatedMatch,
    });
  }

  return {
    brackets: structure,
    updatedCount: updates.length,
    updates,
    skipped,
  };
}

// A linked match that has started or finished (anything past scheduled /
// initialised / postponed). Partial clearing leaves these alone, because their
// teams are what the score and the log belong to.
function isStartedBracketMatch(match) {
  return Boolean(match) && !isPendingStatus(match.status || MATCH_STATUS.SCHEDULED);
}

/**
 * How many linked matches each clearing mode would change, for the
 * confirmation dialog: `full` clears every linked match that has teams,
 * `partial` only those not yet started.
 */
export function countBracketMatchAssignments(brackets = []) {
  const assigned = (brackets || [])
    .flatMap((bracket) => bracket?.nodes || [])
    .filter((node) => node?.match_id && (node.match?.team_a?.id || node.match?.team_b?.id));
  return {
    full: assigned.length,
    partial: assigned.filter((node) => !isStartedBracketMatch(node.match)).length,
    started: assigned.filter((node) => isStartedBracketMatch(node.match)).length,
  };
}

export async function clearBracketMatchAssignmentsForEvent({ eventId, brackets, mode = "partial" }) {
  const structure = Array.isArray(brackets) ? brackets : await getBracketsByEvent(eventId);
  const flatNodes = structure.flatMap((bracket) => bracket?.nodes || []);
  const cleared = [];
  const skipped = [];
  const partial = mode !== "full";

  // A partial clear must not trust the statuses the page loaded (they can be
  // minutes old, and the match read is cached): a game a scorekeeper started
  // since would lose its teams. Re-read every linked match's status now, and
  // refuse to clear at all if that read fails.
  const freshStatusById = new Map();
  if (partial) {
    const linkedIds = Array.from(new Set(flatNodes.map((node) => node?.match_id).filter(Boolean)));
    for (let index = 0; index < linkedIds.length; index += 100) {
      const { data, error } = await supabase
        .from("matches")
        .select("id, status")
        .in("id", linkedIds.slice(index, index + 100));
      if (error) {
        throw new Error(
          `Could not check which matches have started, so nothing was cleared. ${error.message || ""}`.trim(),
        );
      }
      (data || []).forEach((row) => freshStatusById.set(row.id, row.status));
    }
  }
  const isStarted = (node) =>
    isStartedBracketMatch(
      node?.match_id && freshStatusById.has(node.match_id)
        ? { ...(node.match || {}), status: freshStatusById.get(node.match_id) }
        : node?.match,
    );

  // Swiss notes ("Bye: X", "Not needed this round") and stored byes describe
  // the assignments being cleared, so they go too. Best-effort: they are
  // rewritten on the next resolve anyway. A partial clear keeps the notes of
  // started games and every bye slot (a bye belongs to a round that may be
  // under way).
  const notedNodes = flatNodes.filter(
    (node) =>
      (node?.resolve_note || node?.bye_team_id) &&
      (!partial || (node.match_id && !isStarted(node))),
  );
  for (const node of notedNodes) {
    try {
      await supabase
        .from("bracket_nodes")
        .update({ resolve_note: null, bye_team_id: null })
        .eq("id", node.id);
    } catch {
      // Ignore — see above.
    }
  }

  for (const node of flatNodes) {
    const nodeName = getNodeDisplayName(node);

    if (!node?.match_id) {
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: "node has no linked match",
      });
      continue;
    }

    const hasAssignedTeams = Boolean(node.match?.team_a?.id || node.match?.team_b?.id);
    if (!hasAssignedTeams) {
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: "match already clear",
      });
      continue;
    }

    if (partial && isStarted(node)) {
      skipped.push({
        nodeId: node.id,
        nodeName,
        reason: "already started, kept",
      });
      continue;
    }

    const updatedMatch = await updateMatchParticipants(node.match_id, {
      teamAId: null,
      teamBId: null,
    });

    cleared.push({
      nodeId: node.id,
      nodeName,
      matchId: node.match_id,
      match: updatedMatch,
    });
  }

  return {
    brackets: structure,
    clearedCount: cleared.length,
    cleared,
    skipped,
  };
}
