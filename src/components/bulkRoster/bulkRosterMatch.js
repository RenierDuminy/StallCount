/**
 * Pure matching for the "paste a list" roster tool, shared by the captain's
 * roster search and the tournament director's bulk add popup.
 *
 * A pasted list is split into entries, and each entry is sorted into one of
 * four groups against the player directory:
 *   - accepted: exactly one player has that name (accents, case and spacing
 *     ignored) and nobody else shares it;
 *   - onRoster: that player is already on a roster in this event (the same
 *     team, or, flagged with `otherTeamId`, another team);
 *   - warnings: several players share the name, or only near matches exist
 *     (flagged rosteredNear when one of them is already on a roster);
 *   - missing: nothing close enough in the directory.
 *
 * Entries may carry a team (the tournament director's list has a team
 * column); the captain's entries have none, as every name is for their team.
 */

const NEAR_MATCH_THRESHOLD = 0.75;
const MAX_CANDIDATES = 5;

export function normaliseName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function levenshtein(left, right) {
  if (!left) return right.length;
  if (!right) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

function similarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  return Math.max(0, 1 - levenshtein(left, right) / Math.max(left.length, right.length));
}

// Whole-name similarity, also tried with the words sorted, so "Doe John"
// still finds "John Doe".
function nameScore(typed, stored) {
  const sortWords = (value) => value.split(" ").sort().join(" ");
  return Math.max(similarity(typed, stored), similarity(sortWords(typed), sortWords(stored)));
}

function cleanName(raw) {
  return String(raw || "")
    .replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "")
    .replace(/\s*#\s*\d+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split a pasted list into names. Lines and commas both separate names;
 * list numbering ("1.", "2)"), bullets and a trailing jersey ("#7") are
 * dropped. Repeats are kept once.
 */
export function parsePastedNames(text) {
  const seen = new Set();
  const names = [];
  String(text || "")
    .split(/[\n\r,;\t]+/)
    .forEach((raw) => {
      const name = cleanName(raw);
      const key = normaliseName(name);
      if (!key || seen.has(key)) return;
      seen.add(key);
      names.push(name);
    });
  return names;
}

/**
 * Find a team by what was typed: its name or short name, accents and case
 * ignored. Returns the team or null.
 */
export function findTeamByText(text, teams) {
  const key = normaliseName(text);
  if (!key) return null;
  return (
    (teams || []).find((team) => normaliseName(team.name) === key || normaliseName(team.short_name) === key) || null
  );
}

/**
 * Split a pasted list with a team column: one player per line, the name then
 * the team, separated by a tab or a comma ("John Doe, Sharks"). Spreadsheet
 * columns paste as tabs. A line without a team, or with a team the event
 * does not have, keeps `teamText` so the team can be picked by hand.
 * Repeats (same name) are kept once.
 */
export function parsePastedRows(text, teams) {
  const seen = new Set();
  const rows = [];
  String(text || "")
    .split(/[\n\r]+/)
    .forEach((line) => {
      const parts = line.includes("\t") ? line.split("\t") : line.split(/[,;]/);
      const typed = cleanName(parts[0]);
      const key = normaliseName(typed);
      if (!key || seen.has(key)) return;
      seen.add(key);
      const teamText = String(parts[1] || "").trim();
      const team = findTeamByText(teamText, teams);
      rows.push({ typed, teamText, teamId: team?.id || "" });
    });
  return rows;
}

/**
 * @param {Array<string|{typed:string,teamId?:string}>} entries names, or rows from parsePastedRows
 * @param {Array<{id:string,name:string}>} directory
 * @param {(playerId:string)=>string|null} rosteredTeamOf the team id a player is on in this event, or null
 */
export function matchPastedNames(entries, directory, rosteredTeamOf) {
  const indexed = (directory || [])
    .filter((player) => player?.id && player?.name)
    .map((player) => ({ player, key: normaliseName(player.name) }));

  const accepted = [];
  const onRoster = [];
  const warnings = [];
  const missing = [];

  (entries || []).forEach((entry) => {
    const row = typeof entry === "string" ? { typed: entry, teamId: "" } : entry;
    const { typed } = row;
    const key = normaliseName(typed);
    const exact = indexed.filter((item) => item.key === key).map((item) => item.player);
    const rosterNote = (player) => {
      const teamId = rosteredTeamOf(player.id);
      if (!teamId) return null;
      return { ...row, player, otherTeamId: row.teamId && row.teamId !== teamId ? teamId : "" };
    };

    if (exact.length === 1) {
      const rostered = rosterNote(exact[0]);
      if (rostered) onRoster.push(rostered);
      else accepted.push({ ...row, player: exact[0] });
      return;
    }
    if (exact.length > 1) {
      // If one of the namesakes is already on a roster, that is almost
      // certainly the one meant.
      const rosteredPlayer = exact.find((player) => rosteredTeamOf(player.id));
      if (rosteredPlayer) {
        onRoster.push(rosterNote(rosteredPlayer));
        return;
      }
      warnings.push({ ...row, reason: "duplicates", candidates: exact });
      return;
    }

    const near = indexed
      .map((item) => ({ player: item.player, score: nameScore(key, item.key) }))
      .filter((item) => item.score >= NEAR_MATCH_THRESHOLD)
      .sort((a, b) => b.score - a.score || a.player.name.localeCompare(b.player.name))
      .slice(0, MAX_CANDIDATES)
      .map((item) => item.player);

    // A close match who is already on a roster is probably a typo of that
    // player: still a warning, but flagged so it is seen to be skipped.
    const rosteredNear = near.find((player) => rosteredTeamOf(player.id)) || null;
    if (near.length) warnings.push({ ...row, reason: "near", candidates: near, rosteredNear });
    else missing.push({ ...row });
  });

  return { accepted, onRoster, warnings, missing };
}
