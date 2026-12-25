/**
 * AI helper for the event setup wizard's Teams & matches step (TODO §28).
 *
 * buildAiContext() writes everything an AI needs, the event so far and the
 * exact answer format, as one block of text to copy. parseAiResponse() reads
 * the answer pasted back and checks it against the wizard's own data, so
 * nothing the AI invents (a team, pool, field or template that does not
 * exist) can get in. Pure: no React, no network.
 *
 * The answer is JSON:
 *   { "matches":  [{ division, pool, teamA, teamB, start, venue }],
 *     "playoffs": [{ name, template, seeds: [{ seed, division, pool, rank }] }] }
 */

const AI_FORMAT_VERSION = 1;

export function normaliseKey(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const START_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

// A real local date and time (rejects 2027-02-30T09:00 and 25:00).
function isValidStart(value) {
  if (!START_PATTERN.test(value)) return false;
  const [datePart, timePart] = value.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute] = timePart.split(":").map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute
  );
}

function pairKey(a, b) {
  return [a, b].sort().join("::");
}

/**
 * @param {object} input
 * @param {object} input.event       { name, type, start_date, end_date, location }
 * @param {Array}  input.divisions   wizard divisions with pools, pool teams and matches
 * @param {Array}  input.venues      wizard event venues
 * @param {object} input.rules       wizard rules
 * @param {Array}  input.templates   playoff templates offered (no Swiss)
 * @param {Array}  input.brackets    playoff sketches already in the wizard
 */
export function buildAiContext({ event, divisions, venues, rules, templates, brackets }) {
  const lines = [];
  lines.push("You are helping set up an ultimate frisbee event in StallCount.");
  lines.push("Turn the organiser's schedule into the JSON format described below.");
  lines.push("");
  lines.push("## Event");
  lines.push(`Name: ${event?.name || "(not set)"}`);
  lines.push(`Type: ${event?.type || "tournament"}`);
  lines.push(`Dates: ${event?.start_date || "?"} to ${event?.end_date || event?.start_date || "?"}`);
  if (event?.location) lines.push(`Location: ${event.location}`);
  const timeCap = rules?.game?.timeCapMinutes;
  if (timeCap) lines.push(`Game length: time cap ${timeCap} minutes, point target ${rules?.game?.pointTarget ?? "?"}.`);
  lines.push("");

  lines.push("## Divisions, pools and teams");
  (divisions || []).forEach((division) => {
    lines.push(`Division: ${division.name || "Division"}`);
    const pools = division.pools || [];
    if (!pools.length) lines.push("  (no pools)");
    pools.forEach((pool) => {
      const teams = (pool.teams || []).filter((team) => team.teamId);
      lines.push(`  Pool: ${pool.name || "Pool"} (${teams.length} teams)`);
      teams.forEach((team) => {
        lines.push(`    - ${team.name}${team.seed ? ` (seed ${team.seed})` : ""}`);
      });
      const existing = pool.matches || [];
      if (existing.length) {
        lines.push(`    Matches already set up (${existing.length}), do not repeat them:`);
        existing.forEach((match) => {
          lines.push(`      ${match.teamA} v ${match.teamB}${match.start ? ` at ${match.start}` : ""}`);
        });
      }
    });
  });
  lines.push("");

  lines.push("## Fields (venues)");
  if ((venues || []).length) {
    venues.forEach((venue) => lines.push(`- ${venue.name || "Unnamed venue"}`));
  } else {
    lines.push("(none yet: leave venue empty)");
  }
  lines.push("");

  lines.push("## Playoff templates");
  (templates || []).forEach((template) => {
    lines.push(`- ${template.id}: ${template.label} (${template.seedCount} seeds)`);
  });
  if ((brackets || []).length) {
    lines.push(`Playoff brackets already sketched: ${brackets.map((bracket) => bracket.name || "Unnamed").join(", ")}. Do not repeat them.`);
  }
  lines.push("");

  lines.push("## Answer format");
  lines.push("Reply with one JSON object and nothing else (no comments, no explanation):");
  lines.push("```json");
  lines.push(
    JSON.stringify(
      {
        format: "stallcount.wizard-ai",
        version: AI_FORMAT_VERSION,
        matches: [
          { division: "Open", pool: "Pool A", teamA: "Team One", teamB: "Team Two", start: "2027-03-06T09:00", venue: "Field 1" },
        ],
        playoffs: [
          {
            name: "Open playoffs",
            template: "single_elim_4",
            seeds: [
              { seed: 1, division: "Open", pool: "Pool A", rank: 1 },
              { seed: 2, division: "Open", pool: "Pool B", rank: 1 },
            ],
          },
        ],
      },
      null,
      2,
    ),
  );
  lines.push("```");
  lines.push("");
  lines.push("## Rules");
  lines.push("1. Use division, pool, team and field names exactly as listed above. Never invent one.");
  lines.push("2. A match is between two different teams of the same pool.");
  lines.push("3. start is local time, written YYYY-MM-DDTHH:MM (24-hour), within the event's dates. Leave it \"\" if unknown.");
  lines.push("4. venue is one of the fields listed, or \"\" if unknown.");
  lines.push("5. A team cannot play two matches at the same time, and a field cannot hold two matches at the same time.");
  lines.push("6. Do not repeat a match already set up. Do not add the same pairing twice unless the schedule really has it twice.");
  lines.push("7. playoffs is optional: leave it [] unless playoffs were asked for. template is one of the ids listed;");
  lines.push("   seeds lists every seed from 1 to the template's seed count once, each from a pool and a finishing position");
  lines.push("   (rank) that the pool has teams for. Playoff games are created empty; their teams fill in from the results.");
  lines.push("8. If something in the schedule cannot be expressed, leave it out and say nothing: the organiser adds it by hand.");
  lines.push("");
  lines.push("## The organiser's schedule");
  lines.push("(Paste or describe the schedule here.)");
  return lines.join("\n");
}

/**
 * What must be in place before the AI can be given useful context. Each item:
 * { label, done, required }. Copying waits for every required item.
 */
export function getAiReadiness({ event, divisions, venues }) {
  const pools = (divisions || []).flatMap((division) => division.pools || []);
  const linkedCount = (pool) => (pool.teams || []).filter((team) => team.teamId).length;
  const thinPools = pools.filter((pool) => linkedCount(pool) < 2);
  return [
    { label: "Event dates set (Event step)", done: Boolean(event?.start_date), required: true },
    { label: "At least one division (Divisions step)", done: (divisions || []).length > 0, required: true },
    { label: "Every division has a pool (Pools step)", done: (divisions || []).length > 0 && (divisions || []).every((division) => (division.pools || []).length > 0), required: true },
    {
      label: thinPools.length && pools.length
        ? `Every pool has at least two teams (Pools step; missing: ${thinPools.map((pool) => pool.name || "Pool").join(", ")})`
        : "Every pool has at least two teams (Pools step)",
      done: pools.length > 0 && thinPools.length === 0,
      required: true,
    },
    { label: "Fields added (Event step; without them matches get no field)", done: (venues || []).length > 0, required: false },
  ];
}

function extractJson(text) {
  const raw = String(text || "").trim();
  if (!raw) return { error: "Paste the AI's answer first." };
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return { error: "No JSON object found in the answer." };
  try {
    return { value: JSON.parse(body.slice(start, end + 1)) };
  } catch (err) {
    return { error: `The answer is not valid JSON (${err instanceof Error ? err.message : "parse error"}).` };
  }
}

/**
 * Check the pasted answer. Returns { matches, playoffs, errors, warnings }.
 * matches: [{ poolId, match }] in wizard shape; playoffs: [{ templateId, name, seeds }]
 * with seeds keyed by number: { divisionName, poolName, rank }.
 * Any error means nothing should be applied.
 */
export function parseAiResponse(text, { event, divisions, venues, templates, isPlayoffTemplate }) {
  const errors = [];
  const warnings = [];
  const parsed = extractJson(text);
  if (parsed.error) return { matches: [], playoffs: [], errors: [parsed.error], warnings };
  const data = parsed.value || {};
  const matchRows = Array.isArray(data.matches) ? data.matches : [];
  const playoffRows = Array.isArray(data.playoffs) ? data.playoffs : [];
  if (!matchRows.length && !playoffRows.length) {
    errors.push("The answer has no matches and no playoffs.");
  }

  const findDivision = (name) =>
    (divisions || []).find((division) => normaliseKey(division.name) === normaliseKey(name)) || null;
  const findPool = (division, name) => {
    const pools = division ? division.pools || [] : (divisions || []).flatMap((entry) => entry.pools || []);
    const hits = pools.filter((pool) => normaliseKey(pool.name) === normaliseKey(name));
    return hits.length === 1 ? hits[0] : null;
  };
  const findVenue = (name) =>
    (venues || []).find((venue) => normaliseKey(venue.name) === normaliseKey(name)) || null;

  const matches = [];
  const teamSlots = new Map(); // `${teamId}|${start}` -> row number
  const venueSlots = new Map();
  const seenPairs = new Map(); // `${poolId}|${pair}` -> count

  matchRows.forEach((row, index) => {
    const label = `Match ${index + 1}`;
    const division = row.division ? findDivision(row.division) : null;
    if (row.division && !division) {
      errors.push(`${label}: no division called "${row.division}".`);
      return;
    }
    const pool = findPool(division, row.pool);
    if (!pool) {
      errors.push(`${label}: no pool called "${row.pool}"${division ? ` in ${division.name}` : ""}.`);
      return;
    }
    const poolTeams = (pool.teams || []).filter((team) => team.teamId);
    const findTeam = (name) => poolTeams.find((team) => normaliseKey(team.name) === normaliseKey(name)) || null;
    const teamA = findTeam(row.teamA);
    const teamB = findTeam(row.teamB);
    if (!teamA || !teamB) {
      errors.push(`${label}: ${!teamA ? `"${row.teamA}"` : `"${row.teamB}"`} is not a team in ${pool.name}.`);
      return;
    }
    if (teamA.teamId === teamB.teamId) {
      errors.push(`${label}: ${teamA.name} cannot play itself.`);
      return;
    }
    const start = String(row.start || "").trim();
    if (start && !isValidStart(start)) {
      errors.push(`${label}: start "${start}" is not a valid date and time (YYYY-MM-DDTHH:MM).`);
      return;
    }
    const firstDay = event?.start_date || "";
    const lastDay = event?.end_date || firstDay;
    if (start && firstDay && (start.slice(0, 10) < firstDay || start.slice(0, 10) > lastDay)) {
      warnings.push(`${label}: ${start.slice(0, 10)} is outside the event dates.`);
    }
    let venue = null;
    if (row.venue) {
      venue = findVenue(row.venue);
      if (!venue) {
        errors.push(`${label}: no field called "${row.venue}".`);
        return;
      }
    }

    const key = `${pool.id}|${pairKey(teamA.teamId, teamB.teamId)}`;
    const already = (pool.matches || []).some(
      (match) => pairKey(match.teamAId, match.teamBId) === pairKey(teamA.teamId, teamB.teamId),
    );
    if (already) warnings.push(`${label}: ${teamA.name} v ${teamB.name} is already set up in ${pool.name}.`);
    seenPairs.set(key, (seenPairs.get(key) || 0) + 1);
    if (seenPairs.get(key) === 2) warnings.push(`${label}: ${teamA.name} v ${teamB.name} appears more than once.`);

    if (start) {
      [teamA, teamB].forEach((team) => {
        const slot = `${team.teamId}|${start}`;
        if (teamSlots.has(slot)) {
          errors.push(`${label}: ${team.name} already plays at ${start.replace("T", " ")} (match ${teamSlots.get(slot)}).`);
        } else teamSlots.set(slot, index + 1);
      });
      if (venue) {
        const slot = `${venue.id}|${start}`;
        if (venueSlots.has(slot)) {
          errors.push(`${label}: ${venue.name} already has match ${venueSlots.get(slot)} at ${start.replace("T", " ")}.`);
        } else venueSlots.set(slot, index + 1);
      }
    }

    matches.push({
      poolId: pool.id,
      poolName: pool.name,
      teamA,
      teamB,
      start,
      venue,
    });
  });

  const playoffs = [];
  playoffRows.forEach((row, index) => {
    const label = `Playoff ${index + 1}`;
    const template = (templates || []).find((entry) => entry.id === row.template);
    if (!template || (isPlayoffTemplate && !isPlayoffTemplate(template))) {
      errors.push(`${label}: no playoff template "${row.template}".`);
      return;
    }
    const seeds = {};
    const rows = Array.isArray(row.seeds) ? row.seeds : [];
    let ok = true;
    rows.forEach((seedRow) => {
      const seed = Number(seedRow.seed);
      if (!Number.isInteger(seed) || seed < 1 || seed > template.seedCount) {
        errors.push(`${label}: seed ${seedRow.seed} is outside 1-${template.seedCount}.`);
        ok = false;
        return;
      }
      if (seeds[seed]) {
        errors.push(`${label}: seed ${seed} is listed twice.`);
        ok = false;
        return;
      }
      const division = seedRow.division ? findDivision(seedRow.division) : null;
      const pool = findPool(division, seedRow.pool);
      if (!pool) {
        errors.push(`${label}, seed ${seed}: no pool called "${seedRow.pool}".`);
        ok = false;
        return;
      }
      const rank = Number(seedRow.rank);
      const poolSize = (pool.teams || []).length;
      if (!Number.isInteger(rank) || rank < 1 || rank > poolSize) {
        errors.push(`${label}, seed ${seed}: ${pool.name} has no position ${seedRow.rank}.`);
        ok = false;
        return;
      }
      const owner = (divisions || []).find((entry) => (entry.pools || []).some((item) => item.id === pool.id));
      seeds[seed] = { divisionName: owner?.name || "", poolName: pool.name, rank: String(rank) };
    });
    if (!ok) return;
    for (let seed = 1; seed <= template.seedCount; seed += 1) {
      if (!seeds[seed]) {
        errors.push(`${label}: seed ${seed} is missing (the template needs ${template.seedCount}).`);
        return;
      }
    }
    playoffs.push({ templateId: template.id, name: String(row.name || "").trim() || template.label, seeds });
  });

  return { matches, playoffs, errors, warnings };
}
