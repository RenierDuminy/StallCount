/**
 * Pure matching for the captain's "paste a list" roster tool.
 *
 * A pasted list (one name per line, or comma separated) is split into names,
 * and each name is sorted into one of four groups against the player directory:
 *   - accepted: exactly one player has that name (accents, case and spacing
 *     ignored) and nobody else shares it, so it is ticked provisionally;
 *   - onRoster: that player is already on this roster;
 *   - warnings: several players share the name, or only near matches exist
 *     (flagged rosteredNear when one of them is already on the roster);
 *   - missing: nothing close enough in the directory.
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
      const name = raw
        .replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "")
        .replace(/\s*#\s*\d+\s*$/, "")
        .replace(/\s+/g, " ")
        .trim();
      const key = normaliseName(name);
      if (!key || seen.has(key)) return;
      seen.add(key);
      names.push(name);
    });
  return names;
}

/**
 * @param {string[]} names from parsePastedNames
 * @param {Array<{id:string,name:string}>} directory
 * @param {Set<string>} rosterPlayerIds players already on this roster
 */
export function matchPastedNames(names, directory, rosterPlayerIds) {
  const indexed = (directory || [])
    .filter((player) => player?.id && player?.name)
    .map((player) => ({ player, key: normaliseName(player.name) }));

  const accepted = [];
  const onRoster = [];
  const warnings = [];
  const missing = [];

  names.forEach((typed) => {
    const key = normaliseName(typed);
    const exact = indexed.filter((entry) => entry.key === key).map((entry) => entry.player);

    if (exact.length === 1) {
      if (rosterPlayerIds.has(exact[0].id)) onRoster.push({ typed, player: exact[0] });
      else accepted.push({ typed, player: exact[0] });
      return;
    }
    if (exact.length > 1) {
      // If one of the namesakes is already on the roster, that is almost
      // certainly the one meant.
      const rostered = exact.find((player) => rosterPlayerIds.has(player.id));
      if (rostered) {
        onRoster.push({ typed, player: rostered });
        return;
      }
      warnings.push({ typed, reason: "duplicates", candidates: exact });
      return;
    }

    const near = indexed
      .map((entry) => ({ player: entry.player, score: nameScore(key, entry.key) }))
      .filter((entry) => entry.score >= NEAR_MATCH_THRESHOLD)
      .sort((a, b) => b.score - a.score || a.player.name.localeCompare(b.player.name))
      .slice(0, MAX_CANDIDATES)
      .map((entry) => entry.player);

    // A close match who is already on the roster is probably a typo of that
    // player: still a warning, but flagged so the captain sees it is skipped.
    const rosteredNear = near.find((player) => rosterPlayerIds.has(player.id)) || null;
    if (near.length) warnings.push({ typed, reason: "near", candidates: near, rosteredNear });
    else missing.push({ typed });
  });

  return { accepted, onRoster, warnings, missing };
}
