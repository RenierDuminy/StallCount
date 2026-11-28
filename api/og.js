// GET /api/og?type=match|team|event&id=… (or &slug=…): a minimal HTML page of
// title and description tags, for link-preview bots only.
//
// Pages are rendered in the browser, so WhatsApp, Facebook, X, Telegram, Slack,
// LinkedIn and Discord, which do not run JavaScript, saw the generic home
// title for every shared link. vercel.json rewrites /matches/<id>,
// /teams/<id> and /events/<slug>[/<section>] here ONLY when the User-Agent is
// one of those preview bots; browsers and search engines (Google runs the
// JavaScript and reads the page's own titles) still get the app.
//
// Public, read-only data with the anon key, the same reads a signed-out
// visitor makes. No player names or any other personal data: a match preview
// carries the teams, the score and the event; a team preview its name.

const SITE_ORIGIN = "https://stallcount.vercel.app";
const SITE_NAME = "StallCount";
const DEFAULT_TITLE = "StallCount | Live Ultimate Frisbee Scoring";
const DEFAULT_DESCRIPTION =
  "StallCount provides live Ultimate Frisbee scoring, event tracking, and team updates.";
const IMAGE_URL = `${SITE_ORIGIN}/assets/stallcount-logo.png`;

const supabaseUrl =
  globalThis.process?.env?.SUPABASE_URL || globalThis.process?.env?.VITE_SUPABASE_URL;
const anonKey =
  globalThis.process?.env?.SUPABASE_ANON_KEY || globalThis.process?.env?.VITE_SUPABASE_ANON_KEY;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9-]{1,120}$/;
// Event sub-pages (src/pages/eventWorkspaces.js EVENT_SECTIONS).
const SECTION_LABELS = { spirit: "Spirit scores", rules: "Rules", rosters: "Rosters", players: "Player statistics" };

const LIVE_STATUSES = new Set(["live", "halftime"]);
const FINISHED_STATUSES = new Set(["finished", "completed"]);
const FORFEIT_STATUSES = new Set(["forfeit", "forfeit_teama", "forfeit_teamb"]);

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

async function readOne(table, query) {
  const url = `${supabaseUrl}/rest/v1/${table}?${query}&limit=1`;
  const response = await fetch(url, {
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, "x-access-level": "user" },
  });
  if (!response.ok) throw new Error(`${table}: HTTP ${response.status}`);
  const rows = await response.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

// Times in the tournament's own zone, labelled, so a preview read abroad is
// still right.
function formatStart(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const text = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Africa/Johannesburg",
  }).format(date);
  return `${text} SAST`;
}

function formatDateRange(start, end) {
  const format = (value) => {
    if (!value) return null;
    const date = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
  };
  const from = format(start);
  const to = format(end);
  if (from && to && from !== to) return `${from} to ${to}`;
  return from || to || "";
}

async function describeMatch(id) {
  const select = encodeURIComponent(
    "id,status,score_a,score_b,start_time," +
      "team_a:teams!matches_team_a_fkey(name),team_b:teams!matches_team_b_fkey(name)," +
      "event:events!matches_event_id_fkey(name)",
  );
  const match = await readOne("matches", `id=eq.${id}&select=${select}`);
  if (!match) return null;
  const teamA = match.team_a?.name || "TBC";
  const teamB = match.team_b?.name || "TBC";
  const eventName = match.event?.name || "";
  const status = String(match.status || "").toLowerCase();
  const hasScore = Number.isFinite(match.score_a) && Number.isFinite(match.score_b);

  let description;
  if (FORFEIT_STATUSES.has(status)) {
    description = "Forfeit.";
  } else if (FINISHED_STATUSES.has(status) && hasScore) {
    description = `Final: ${teamA} ${match.score_a} – ${match.score_b} ${teamB}.`;
  } else if (LIVE_STATUSES.has(status) && hasScore) {
    description = `${status === "halftime" ? "Halftime" : "Live"}: ${teamA} ${match.score_a} – ${match.score_b} ${teamB}.`;
  } else if (status === "postponed") {
    description = "Postponed.";
  } else if (status === "canceled") {
    description = "Cancelled.";
  } else {
    const start = formatStart(match.start_time);
    description = start ? `Start ${start}.` : "Start time to be confirmed.";
  }
  if (eventName) description = `${description} ${eventName}.`;

  return {
    title: `${teamA} vs ${teamB}${eventName ? ` – ${eventName}` : ""} | ${SITE_NAME}`,
    description: `${description} Live score and point-by-point log on ${SITE_NAME}.`,
    // Live scores move; the rest of the page is steady.
    maxAge: LIVE_STATUSES.has(status) ? 30 : 300,
  };
}

async function describeTeam(id) {
  const team = await readOne("teams", `id=eq.${id}&select=name`);
  if (!team?.name) return null;
  return {
    title: `${team.name} | ${SITE_NAME}`,
    description: `${team.name}: fixtures, results and standings on ${SITE_NAME}.`,
    maxAge: 3600,
  };
}

async function describeEvent(slug, section) {
  const select = encodeURIComponent("name,start_date,end_date,location");
  const event = await readOne("events", `slug=eq.${slug}&select=${select}`).catch(() => null);
  if (!event?.name) return null;
  const when = formatDateRange(event.start_date, event.end_date);
  const where = event.location || "";
  const details = [when, where].filter(Boolean).join(", ");
  const sectionLabel = SECTION_LABELS[section] || "";
  return {
    title: `${sectionLabel ? `${sectionLabel} – ` : ""}${event.name} | ${SITE_NAME}`,
    description: `${event.name}${details ? `, ${details}` : ""}. Schedule, live scores and standings on ${SITE_NAME}.`,
    maxAge: 3600,
  };
}

function renderPage({ title, description, url }) {
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  const safeUrl = escapeHtml(url);
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<meta name="description" content="${safeDescription}" />
<link rel="canonical" href="${safeUrl}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${SITE_NAME}" />
<meta property="og:title" content="${safeTitle}" />
<meta property="og:description" content="${safeDescription}" />
<meta property="og:url" content="${safeUrl}" />
<meta property="og:image" content="${IMAGE_URL}" />
<meta name="twitter:card" content="summary" />
<meta name="twitter:title" content="${safeTitle}" />
<meta name="twitter:description" content="${safeDescription}" />
<meta name="twitter:image" content="${IMAGE_URL}" />
</head>
<body><p><a href="${safeUrl}">${safeTitle}</a></p></body>
</html>
`;
}

export default async function handler(request, response) {
  const query = request.query || {};
  const type = String(query.type || "");
  const id = String(query.id || "");
  const slug = String(query.slug || "").toLowerCase();
  const section = String(query.section || "").toLowerCase();

  let path = "/";
  let described = null;
  try {
    if (type === "match" && UUID_PATTERN.test(id)) {
      path = `/matches/${id}`;
      if (supabaseUrl && anonKey) described = await describeMatch(id);
    } else if (type === "team" && UUID_PATTERN.test(id)) {
      path = `/teams/${id}`;
      if (supabaseUrl && anonKey) described = await describeTeam(id);
    } else if (type === "event" && SLUG_PATTERN.test(slug)) {
      const knownSection = SECTION_LABELS[section] ? section : "";
      path = `/events/${slug}${knownSection ? `/${knownSection}` : ""}`;
      if (supabaseUrl && anonKey) described = await describeEvent(slug, knownSection);
    }
  } catch (error) {
    // A generic preview beats a broken one; the next request tries again.
    console.error("[og] database read failed:", error);
  }

  const page = renderPage({
    title: described?.title || DEFAULT_TITLE,
    description: described?.description || DEFAULT_DESCRIPTION,
    url: `${SITE_ORIGIN}${path}`,
  });
  const maxAge = described?.maxAge ?? 60;
  response.status(200);
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  // Never indexed: it is only ever served to preview bots.
  response.setHeader("X-Robots-Tag", "noindex");
  // The same address serves the app to browsers: never let a cache hand this
  // page to anyone but a preview bot.
  response.setHeader("Vary", "User-Agent");
  response.setHeader("Cache-Control", `public, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 4}`);
  response.send(page);
}
