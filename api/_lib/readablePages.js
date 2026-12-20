// Plain HTML versions of the public pages, for visitors that do not run
// JavaScript: AI crawlers and browse tools (ChatGPT, Claude, Perplexity ...)
// and link previews (WhatsApp, Slack, X ...). The app builds its pages in the
// browser, so these saw an empty shell with the generic title. vercel.json
// rewrites the page addresses to api/readable-page.js for those user agents
// only; browsers and search engines (Google runs the JavaScript) get the app.
//
// The same content as the page, never more (no cloaking). Every fact comes
// from the public API's own handlers (publicApi/resources.js), whose objects
// are built field by field in serialise.js, so nothing the API does not
// publish (birthdays, emails, scorekeepers, spirit comments ...) can reach a
// page. Player names are left out on purpose, as in the sitemap.
//
// Pages: an event (details, venues, standings, matches), its spirit ranking,
// its other sections (title and a link), a match, a team.

import { SITE_ORIGIN } from "./calendarFeed.js";
import { ApiError } from "./publicApi/http.js";
import { DATA_LICENCE, OPENAPI_URL } from "./publicApi/openapi.js";
import { matchRoute } from "./publicApi/resources.js";

export const SITE_NAME = "StallCount";
export const DEFAULT_TITLE = "StallCount | Live Ultimate Frisbee Scoring";
export const DEFAULT_DESCRIPTION =
  "Track live scores, standings, fixtures, and community updates for Ultimate Frisbee events.";
const IMAGE_URL = `${SITE_ORIGIN}/assets/stallcount-logo.png`;
const TIME_ZONE = "Africa/Johannesburg";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9-]{1,120}$/;

// Event sub-pages (src/pages/eventWorkspaces.js EVENT_SECTIONS), with the
// titles and descriptions their pages set (usePageMeta).
const SECTIONS = {
  spirit: {
    label: "Spirit scores",
    describe: (name) =>
      `${name}. Spirit score rankings by team and division: average WFDF spirit scores each team received.`,
  },
  rules: {
    label: "Rules",
    describe: (name) => `${name}. Match rules for this event: game length, caps, timeouts, halftime and mixed ratio.`,
  },
  rosters: { label: "Team rosters", describe: (name) => `${name}. Team rosters for this event, by division.` },
  players: { label: "Player statistics", describe: (name) => `${name}. Player statistics for this event, by division.` },
};

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

export const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// JSON inside <script>: "<" escaped so a name can never close the tag.
const jsonForScript = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

const teamName = (team) => team?.name || "TBC";
const absolute = (path) => `${SITE_ORIGIN}${path}`;
const eventPath = (event) => `/events/${event.slug}`;
const teamPath = (teamId, eventId) => `/teams/${teamId}${eventId ? `?eventId=${encodeURIComponent(eventId)}` : ""}`;
const link = (path, label) => `<a href="${escapeHtml(absolute(path))}">${escapeHtml(label)}</a>`;

// Times in the tournament's own zone, labelled, so a page read abroad is
// still right.
const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: TIME_ZONE,
});
const dayFormatter = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: TIME_ZONE,
});
const shortStartFormatter = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: TIME_ZONE,
});

const toDate = (iso) => {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function formatStart(iso) {
  const date = toDate(iso);
  return date ? `${shortStartFormatter.format(date)} SAST` : "";
}

/** "6 Dec – 8 Dec 2026", as formatSearchDateRange (src/utils/pageMeta.js). */
export function formatDateRange(start, end) {
  const parse = (value) => {
    const raw = typeof value === "string" ? value.slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    return new Date(`${raw}T00:00:00Z`);
  };
  const fmt = (date, withYear) =>
    date.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      ...(withYear ? { year: "numeric" } : {}),
    });
  const from = parse(start);
  const to = parse(end);
  if (from && to && from.getTime() !== to.getTime()) {
    return `${fmt(from, from.getUTCFullYear() !== to.getUTCFullYear())} – ${fmt(to, true)}`;
  }
  if (from || to) return fmt(from || to, true);
  return "";
}

const STATUS_LABELS = {
  scheduled: "Scheduled",
  live: "Live",
  halftime: "Halftime",
  finished: "Final",
  forfeit: "Forfeit",
  cancelled: "Cancelled",
  postponed: "Postponed",
  unknown: "",
};

const EVENT_STATUS_LABELS = { upcoming: "Upcoming", live: "Live", finished: "Finished", cancelled: "Cancelled" };

const hasScore = (match) => Number.isInteger(match.score_a) && Number.isInteger(match.score_b);

/** "Final: A 13 – 9 B", "Live: …", "B win by forfeit", "A vs B". */
export function describeResult(match) {
  const a = teamName(match.team_a);
  const b = teamName(match.team_b);
  if (match.status === "forfeit") {
    const winner = match.winner === "team_a" ? a : match.winner === "team_b" ? b : null;
    return winner ? `${winner} win by forfeit` : `${a} vs ${b}: forfeit`;
  }
  if (match.status === "finished" && hasScore(match)) return `Final: ${a} ${match.score_a} – ${match.score_b} ${b}`;
  if ((match.status === "live" || match.status === "halftime") && hasScore(match)) {
    return `${STATUS_LABELS[match.status]}: ${a} ${match.score_a} – ${match.score_b} ${b}`;
  }
  if (match.status === "cancelled" || match.status === "postponed") return `${a} vs ${b}: ${STATUS_LABELS[match.status].toLowerCase()}`;
  return `${a} vs ${b}`;
}

const scoreCell = (match) => {
  if (match.status === "forfeit") return "Forfeit";
  return hasScore(match) && match.status !== "scheduled" ? `${match.score_a} – ${match.score_b}` : "–";
};

const venueLabel = (venue) => (venue ? [venue.name, venue.city].filter(Boolean).join(", ") : "");

// "Field 2" before "Field 10".
const compareText = (a, b) => String(a || "").localeCompare(String(b || ""), "en-GB", { numeric: true, sensitivity: "base" });

/** By city, then address, then name, as the event page lists venues. */
const sortVenues = (venues) =>
  [...venues].sort(
    (a, b) => compareText(a.city, b.city) || compareText(a.address, b.address) || compareText(a.name, b.name),
  );

const formatDifference = (value) => (value > 0 ? `+${value}` : String(value ?? 0));

// ---------------------------------------------------------------------------
// Reads (through the public API's handlers)
// ---------------------------------------------------------------------------

async function callRoute(db, segments) {
  const route = matchRoute(segments);
  if (!route) return null;
  try {
    const { data } = await route.handler(db, route.params, {});
    return data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

// A verbatim copy of slugify in src/pages/eventWorkspaces.js (also copied in
// api/sitemap.js): serverless code cannot import from the Vite bundle, so
// change one, change all.
const slugify = (value) => {
  if (typeof value !== "string") return null;
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim();
};

/**
 * An event by its address, as findEventBySlug finds it for the page: the
 * stored slug, then the slug of its current name, then either ignoring hyphens.
 */
async function loadEventBySlug(db, slug) {
  const direct = await callRoute(db, ["events", slug]);
  if (direct) return direct;
  const { data, error } = await db
    .from("events")
    .select("id, name, slug, start_date")
    .order("start_date", { ascending: false, nullsFirst: false })
    .order("id");
  if (error) throw error;
  const rows = data || [];
  const bare = slug.replace(/-/g, "");
  const found =
    rows.find((row) => slugify(row.name) === slug) ||
    rows.find((row) => [row.slug, slugify(row.name)].some((candidate) => candidate && candidate.replace(/-/g, "") === bare));
  return found ? callRoute(db, ["events", found.id]) : null;
}

// ---------------------------------------------------------------------------
// Page shell
// ---------------------------------------------------------------------------

function renderDocument({ title, description, path, body, structuredData = null, ogType = "website" }) {
  const url = absolute(path);
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  const safeUrl = escapeHtml(url);
  const jsonLd = structuredData
    ? `<script type="application/ld+json">${jsonForScript(structuredData)}</script>\n`
    : "";
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<meta name="description" content="${safeDescription}" />
<link rel="canonical" href="${safeUrl}" />
<meta property="og:type" content="${ogType}" />
<meta property="og:site_name" content="${SITE_NAME}" />
<meta property="og:title" content="${safeTitle}" />
<meta property="og:description" content="${safeDescription}" />
<meta property="og:url" content="${safeUrl}" />
<meta property="og:image" content="${IMAGE_URL}" />
<meta property="og:locale" content="en_GB" />
<meta name="twitter:card" content="summary" />
<meta name="twitter:title" content="${safeTitle}" />
<meta name="twitter:description" content="${safeDescription}" />
<meta name="twitter:image" content="${IMAGE_URL}" />
${jsonLd}<style>body{font-family:system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:1rem;line-height:1.5}table{border-collapse:collapse;margin:0.5rem 0 1.5rem}th,td{padding:0.2rem 0.6rem;border-bottom:1px solid #ddd;text-align:left}caption{text-align:left;font-weight:600}</style>
</head>
<body>
<header><p><a href="${escapeHtml(SITE_ORIGIN)}/">${SITE_NAME}</a>: live ultimate frisbee scores, standings and results.</p></header>
<main>
${body}
</main>
<footer>
<p>Times are South African Standard Time (SAST, UTC+2). ${escapeHtml(DATA_LICENCE.attribution)}</p>
<p>Machine-readable data: the StallCount API, described at <a href="${escapeHtml(OPENAPI_URL)}">${escapeHtml(OPENAPI_URL)}</a>.</p>
</footer>
</body>
</html>
`;
}

export function renderNotFoundPage(path = "/") {
  return renderDocument({
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    path,
    body: `<h1>Not found</h1>\n<p>There is no such page on ${SITE_NAME}. See <a href="${escapeHtml(SITE_ORIGIN)}/events">all events</a>.</p>`,
  });
}

// ---------------------------------------------------------------------------
// Event
// ---------------------------------------------------------------------------

const eventKind = (event) =>
  event.type && event.type !== "other" ? `${event.type.charAt(0).toUpperCase()}${event.type.slice(1)}` : "Ultimate frisbee event";

function eventStructuredData(event, venues = []) {
  const places = venues.length
    ? venues.map((venue) => ({
        "@type": "Place",
        name: venue.name || venue.city || "Venue",
        ...(venue.address || venue.city ? { address: [venue.address, venue.city].filter(Boolean).join(", ") } : {}),
        ...(Number.isFinite(venue.latitude) && Number.isFinite(venue.longitude)
          ? { geo: { "@type": "GeoCoordinates", latitude: venue.latitude, longitude: venue.longitude } }
          : {}),
      }))
    : event.location
      ? [{ "@type": "Place", name: event.location, address: event.location }]
      : [];
  return {
    "@context": "https://schema.org",
    "@type": "SportsEvent",
    name: event.name,
    sport: "Ultimate frisbee",
    url: absolute(eventPath(event)),
    ...(event.start_date ? { startDate: event.start_date } : {}),
    ...(event.end_date ? { endDate: event.end_date } : {}),
    eventStatus:
      event.status === "cancelled" ? "https://schema.org/EventCancelled" : "https://schema.org/EventScheduled",
    ...(places.length === 1 ? { location: places[0] } : places.length ? { location: places } : {}),
  };
}

function renderEventFacts(event, venues) {
  const rows = [
    ["Type", eventKind(event)],
    ["Dates", formatDateRange(event.start_date, event.end_date) || "TBC"],
    ["Location", event.location || "TBC"],
    ["Status", EVENT_STATUS_LABELS[event.status] || ""],
  ].filter(([, value]) => value);
  const facts = `<dl>\n${rows.map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd>`).join("\n")}\n</dl>`;
  const sections = `<p>Event pages: ${link(`${eventPath(event)}/spirit`, "Spirit scores")} · ${link(`${eventPath(event)}/rules`, "Rules")} · ${link(`${eventPath(event)}/rosters`, "Team rosters")} · ${link(`${eventPath(event)}/players`, "Player statistics")}</p>`;
  const venueList = venues.length
    ? `<h2>Venues</h2>\n<ul>\n${sortVenues(venues).map((venue) => `<li>${escapeHtml([venue.name, venue.address, venue.city].filter(Boolean).join(", "))}</li>`).join("\n")}\n</ul>`
    : "";
  return [facts, sections, venueList].filter(Boolean).join("\n");
}

function renderStandingsTable(caption, rows, { eventId, placeColumn = "Rank", showPlayed = true }) {
  if (!rows.length) return "";
  const withPlayed = showPlayed && rows.some((row) => Number.isInteger(row.played));
  const head = `<tr><th>${placeColumn}</th><th>Team</th>${withPlayed ? "<th>Played</th>" : ""}<th>Won</th><th>Lost</th><th>Goal difference</th></tr>`;
  const body = rows
    .map((row) => {
      const place = row.place ? `${row.place}${row.tied ? "=" : ""}` : row.rank ?? "";
      const team = row.team?.id ? link(teamPath(row.team.id, eventId), teamName(row.team)) : escapeHtml(teamName(row.team));
      return `<tr><td>${escapeHtml(place)}</td><td>${team}</td>${withPlayed ? `<td>${escapeHtml(row.played ?? "")}</td>` : ""}<td>${row.wins}</td><td>${row.losses}</td><td>${escapeHtml(formatDifference(row.goal_difference))}</td></tr>`;
    })
    .join("\n");
  return `<table>\n<caption>${escapeHtml(caption)}</caption>\n<thead>${head}</thead>\n<tbody>\n${body}\n</tbody>\n</table>`;
}

function renderDivisionStandings(standing, eventId) {
  if (!standing) return "";
  const parts = [];
  if (standing.final?.rows?.length) {
    // Placed by the bracket (playoffs or a Swiss draw), the won, lost and
    // difference columns count only those games (as on the page); say so, or
    // they read as wrong.
    const caption =
      standing.final.scope === "playoffs"
        ? "Final standings (won, lost and goal difference count only the games that decided the places)"
        : "Final standings";
    parts.push(renderStandingsTable(caption, standing.final.rows, { eventId, placeColumn: "Place", showPlayed: false }));
  }
  standing.pools.forEach((pool) => {
    const name = pool.pool?.name || "Pool";
    const caption = pool.format === "swiss" && !/swiss/i.test(name) ? `${name} (Swiss draw)` : name;
    parts.push(renderStandingsTable(caption, pool.rows, { eventId }));
  });
  return parts.filter(Boolean).length ? `<h3>Standings</h3>\n${parts.filter(Boolean).join("\n")}` : "";
}

const dayKeyFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: TIME_ZONE,
});

function renderMatchTable(matches, { poolNames, eventId }) {
  const days = new Map();
  matches.forEach((match) => {
    const date = toDate(match.start_time);
    const key = date ? dayKeyFormatter.format(date) : "~";
    if (!days.has(key)) days.set(key, { label: date ? dayFormatter.format(date) : "Start time to be confirmed", matches: [] });
    days.get(key).matches.push(match);
  });
  const stageOf = (match) => match.round_name || poolNames.get(match.pool_id) || "";
  const byTimeThenStage = (a, b) =>
    String(a.start_time || "").localeCompare(String(b.start_time || "")) ||
    compareText(stageOf(a), stageOf(b));
  return [...days.keys()]
    .sort()
    .map((key) => {
      const day = days.get(key);
      const rows = [...day.matches]
        .sort(byTimeThenStage)
        .map((match) => {
          const date = toDate(match.start_time);
          const stage = stageOf(match);
          const side = (team) => (team?.id ? link(teamPath(team.id, eventId), teamName(team)) : escapeHtml(teamName(team)));
          return `<tr><td>${date ? escapeHtml(timeFormatter.format(date)) : "TBC"}</td><td>${escapeHtml(stage)}</td><td>${side(match.team_a)}</td><td>${link(`/matches/${match.id}`, scoreCell(match))}</td><td>${side(match.team_b)}</td><td>${escapeHtml(STATUS_LABELS[match.status] || "")}</td><td>${escapeHtml(venueLabel(match.venue))}</td></tr>`;
        })
        .join("\n");
      return `<table>\n<caption>${escapeHtml(day.label)}</caption>\n<thead><tr><th>Start</th><th>Stage</th><th>Team A</th><th>Score</th><th>Team B</th><th>Status</th><th>Venue</th></tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table>`;
    })
    .join("\n");
}

export function renderEventPage({ event, matches = [], standings = null }) {
  const standingByDivision = new Map((standings?.divisions || []).map((entry) => [entry.division?.id, entry]));
  const poolNames = new Map();
  event.divisions.forEach((division) => division.pools.forEach((pool) => poolNames.set(pool.id, pool.name)));
  const planning = !matches.length && event.status !== "finished" && event.status !== "cancelled";

  const divisionIds = new Set(event.divisions.map((division) => division.id));
  const groups = event.divisions.map((division) => ({
    id: division.id,
    name: division.name || "Division",
    standing: standingByDivision.get(division.id) || null,
    matches: matches.filter((match) => match.division_id === division.id),
  }));
  const orphans = matches.filter((match) => !divisionIds.has(match.division_id));
  if (orphans.length) groups.push({ id: null, name: "Other matches", standing: null, matches: orphans });

  const sections = groups
    .map((group) => {
      const standingsHtml = renderDivisionStandings(group.standing, event.id);
      const matchesHtml = group.matches.length
        ? `<h3>Matches</h3>\n${renderMatchTable(group.matches, { poolNames, eventId: event.id })}`
        : "";
      if (!standingsHtml && !matchesHtml) return `<h2>${escapeHtml(group.name)}</h2>\n<p>In planning.</p>`;
      return `<h2>${escapeHtml(group.name)}</h2>\n${standingsHtml}\n${matchesHtml}`;
    })
    .join("\n");

  const dates = formatDateRange(event.start_date, event.end_date);
  const description = [
    `${eventKind(event)}${dates ? `, ${dates}` : ""}${event.location ? `, ${event.location}` : ""}.`,
    "Fixtures, live scores, standings, brackets and results.",
  ].join(" ");

  const body = [
    `<h1>${escapeHtml(event.name)}</h1>`,
    renderEventFacts(event, event.venues || []),
    planning && !groups.length ? "<p>In planning.</p>" : sections,
  ]
    .filter(Boolean)
    .join("\n");

  return renderDocument({
    title: `${event.name} | ${SITE_NAME}`,
    description,
    path: eventPath(event),
    body,
    structuredData: eventStructuredData(event, event.venues || []),
  });
}

// ---------------------------------------------------------------------------
// Event sections
// ---------------------------------------------------------------------------

function renderSpiritTables(spirit, eventId) {
  if (!spirit?.divisions?.length) return "<p>No spirit scores yet.</p>";
  const categories = spirit.categories || [];
  return spirit.divisions
    .map((entry) => {
      const head = `<tr><th>Team</th><th>Games</th>${categories.map((category) => `<th>${escapeHtml(category.label)}</th>`).join("")}<th>Average total</th></tr>`;
      const rows = entry.teams
        .map((row) => {
          const team = row.team?.id ? link(teamPath(row.team.id, eventId), teamName(row.team)) : escapeHtml(teamName(row.team));
          const cells = categories.map((category) => `<td>${row.averages?.[category.key] ?? "–"}</td>`).join("");
          return `<tr><td>${team}</td><td>${row.games}</td>${cells}<td>${row.average_total ?? "–"}</td></tr>`;
        })
        .join("\n");
      return `<table>\n<caption>${escapeHtml(entry.division?.name || "Division")}</caption>\n<thead>${head}</thead>\n<tbody>\n${rows}\n</tbody>\n</table>`;
    })
    .join("\n");
}

export function renderEventSectionPage({ event, section, spirit = null }) {
  const meta = SECTIONS[section];
  const path = `${eventPath(event)}/${section}`;
  let content;
  if (section === "spirit") {
    content = `<p>Average WFDF spirit scores each team received, per category (0 to ${spirit?.scale_max ?? 4}) and in total (0 to ${(spirit?.scale_max ?? 4) * 5}). Only final scores count.</p>\n${renderSpiritTables(spirit, event.id)}`;
  } else {
    // Rules need the event's rule settings, rosters and player statistics
    // are lists of names: none are in this plain version.
    content = `<p>${escapeHtml(meta.label)} for this event are shown on the page in the StallCount app; this plain version does not list them. Results, standings and matches are on the ${link(eventPath(event), "event page")}.</p>`;
  }
  const body = [
    `<h1>${escapeHtml(meta.label)} – ${escapeHtml(event.name)}</h1>`,
    `<p>Part of ${link(eventPath(event), event.name)} (${escapeHtml([formatDateRange(event.start_date, event.end_date), event.location].filter(Boolean).join(", ") || "dates TBC")}).</p>`,
    content,
  ].join("\n");
  return renderDocument({
    title: `${meta.label} – ${event.name} | ${SITE_NAME}`,
    description: meta.describe(event.name),
    path,
    body,
  });
}

// ---------------------------------------------------------------------------
// Match
// ---------------------------------------------------------------------------

function matchDescription(match, eventName) {
  let lead;
  if (["finished", "forfeit", "live", "halftime", "cancelled", "postponed"].includes(match.status)) {
    lead = `${describeResult(match)}.`;
  } else {
    const start = formatStart(match.start_time);
    lead = `${describeResult(match)}. ${start ? `Start ${start}.` : "Start time to be confirmed."}`;
  }
  return `${lead}${eventName ? ` ${eventName}.` : ""} Live score, point-by-point log, stats and spirit scores on ${SITE_NAME}.`;
}

function matchStructuredData(match, event) {
  const eventStatus =
    match.status === "cancelled"
      ? "https://schema.org/EventCancelled"
      : match.status === "postponed"
        ? "https://schema.org/EventPostponed"
        : "https://schema.org/EventScheduled";
  const competitor = [match.team_a, match.team_b]
    .filter((team) => team?.id)
    .map((team) => ({ "@type": "SportsTeam", name: team.name, url: absolute(`/teams/${team.id}`) }));
  const venue = match.venue;
  return {
    "@context": "https://schema.org",
    "@type": "SportsEvent",
    name: `${teamName(match.team_a)} vs ${teamName(match.team_b)}`,
    sport: "Ultimate frisbee",
    url: absolute(`/matches/${match.id}`),
    ...(match.start_time ? { startDate: match.start_time } : {}),
    eventStatus,
    ...(competitor.length ? { competitor } : {}),
    ...(venue
      ? {
          location: {
            "@type": "Place",
            name: venue.name || venue.city || "Venue",
            ...(venue.address || venue.city ? { address: [venue.address, venue.city].filter(Boolean).join(", ") } : {}),
          },
        }
      : {}),
    ...(event?.slug ? { superEvent: { "@type": "SportsEvent", name: event.name, url: absolute(eventPath(event)) } } : {}),
  };
}

export function renderMatchPage({ match, eventDetail = null }) {
  const event = match.event || null;
  const division = eventDetail?.divisions?.find((entry) => entry.id === match.division_id) || null;
  const pool = division?.pools?.find((entry) => entry.id === match.pool_id) || null;
  const eventId = event?.id || null;
  const side = (team) => (team?.id ? link(teamPath(team.id, eventId), teamName(team)) : escapeHtml(teamName(team)));

  // [label, value as HTML]; empty values are left out.
  const rows = [
    // The result line already says Final / Live / Forfeit ...
    ["Status", match.status === "scheduled" ? "Scheduled" : ""],
    ["Result", escapeHtml(describeResult(match))],
    ["Start", escapeHtml(formatStart(match.start_time) || "TBC")],
    ["Event", event?.slug ? link(eventPath(event), event.name) : escapeHtml(event?.name || "")],
    ["Division", escapeHtml(division?.name || "")],
    ["Stage", escapeHtml(match.round_name || pool?.name || "")],
    ["Venue", escapeHtml(venueLabel(match.venue))],
    [
      "Stream",
      /^https?:\/\//i.test(match.stream?.url || "")
        ? `<a href="${escapeHtml(match.stream.url)}">${escapeHtml(match.stream.provider || match.stream.url)}</a>`
        : "",
    ],
  ].filter(([, value]) => value);

  const facts = `<dl>\n${rows.map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${value}</dd>`).join("\n")}\n</dl>`;

  const spiritScores = match.spirit?.scores || [];
  const categories = match.spirit?.categories || [];
  const spirit = spiritScores.length
    ? `<h2>Spirit scores received</h2>\n<table>\n<thead><tr><th>Team</th>${categories.map((category) => `<th>${escapeHtml(category.label)}</th>`).join("")}<th>Total</th></tr></thead>\n<tbody>\n${spiritScores
        .map(
          (row) =>
            `<tr><td>${side(row.team)}</td>${categories.map((category) => `<td>${row.scores?.[category.key] ?? "–"}</td>`).join("")}<td>${row.total ?? "–"}</td></tr>`,
        )
        .join("\n")}\n</tbody>\n</table>`
    : "";

  const body = [
    `<h1>${side(match.team_a)} vs ${side(match.team_b)}</h1>`,
    facts,
    spirit,
  ]
    .filter(Boolean)
    .join("\n");

  return renderDocument({
    title: `${teamName(match.team_a)} vs ${teamName(match.team_b)}${event?.name ? ` – ${event.name}` : ""} | ${SITE_NAME}`,
    description: matchDescription(match, event?.name || ""),
    path: `/matches/${match.id}`,
    body,
    structuredData: matchStructuredData(match, event),
  });
}

// ---------------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------------

export function renderTeamPage({ team }) {
  const events = team.events || [];
  const list = events.length
    ? `<h2>Events</h2>\n<ul>\n${events
        .map(({ event, divisions }) => {
          const name = event.slug ? link(eventPath(event), event.name) : escapeHtml(event.name);
          const details = [formatDateRange(event.start_date, event.end_date), divisions.map((division) => division.name).filter(Boolean).join(", ")]
            .filter(Boolean)
            .join(", ");
          return `<li>${name}${details ? ` (${escapeHtml(details)})` : ""}</li>`;
        })
        .join("\n")}\n</ul>`
    : "";
  return renderDocument({
    title: `${team.name} | ${SITE_NAME}`,
    description: `${team.name}. Roster, results, player stats and spirit scores.`,
    path: `/teams/${team.id}`,
    body: [`<h1>${escapeHtml(team.name)}</h1>`, list].filter(Boolean).join("\n"),
    structuredData: {
      "@context": "https://schema.org",
      "@type": "SportsTeam",
      name: team.name,
      sport: "Ultimate frisbee",
      url: absolute(`/teams/${team.id}`),
    },
  });
}

// ---------------------------------------------------------------------------
// Loading + edge cache lifetimes
// ---------------------------------------------------------------------------

// Seconds at the edge: live scores move, finished events do not.
const eventMaxAge = (event) => (event.status === "live" ? 60 : event.status === "upcoming" ? 300 : 3600);

/**
 * { html, status, maxAge } for a request, or a not-found page. `db` is a
 * supabase-js client with the anon key (RLS applies as for a signed-out
 * visitor).
 */
export async function buildReadablePage(db, { type, id = "", slug = "", section = "" }) {
  if (type === "match" && UUID_PATTERN.test(id)) {
    const match = await callRoute(db, ["matches", id.toLowerCase()]);
    if (!match) return { html: renderNotFoundPage(`/matches/${id}`), status: 404, maxAge: 60 };
    const eventDetail = match.event?.id ? await callRoute(db, ["events", match.event.id]) : null;
    const live = ["live", "halftime"].includes(match.status);
    const finished = match.event && ["finished", "cancelled"].includes(match.event.status);
    return {
      html: renderMatchPage({ match, eventDetail }),
      status: 200,
      maxAge: live ? 30 : finished ? 3600 : 120,
    };
  }

  if (type === "team" && UUID_PATTERN.test(id)) {
    const team = await callRoute(db, ["teams", id.toLowerCase()]);
    if (!team) return { html: renderNotFoundPage(`/teams/${id}`), status: 404, maxAge: 60 };
    return { html: renderTeamPage({ team }), status: 200, maxAge: 3600 };
  }

  if (type === "event" && SLUG_PATTERN.test(slug)) {
    const knownSection = SECTIONS[section] ? section : "";
    const event = await loadEventBySlug(db, slug);
    if (!event?.slug) {
      return { html: renderNotFoundPage(`/events/${slug}${knownSection ? `/${knownSection}` : ""}`), status: 404, maxAge: 60 };
    }
    if (knownSection === "spirit") {
      const spirit = await callRoute(db, ["events", event.id, "spirit"]);
      return { html: renderEventSectionPage({ event, section: knownSection, spirit }), status: 200, maxAge: eventMaxAge(event) };
    }
    if (knownSection) {
      return { html: renderEventSectionPage({ event, section: knownSection }), status: 200, maxAge: 3600 };
    }
    const [matches, standings] = await Promise.all([
      callRoute(db, ["events", event.id, "matches"]),
      callRoute(db, ["events", event.id, "standings"]),
    ]);
    return { html: renderEventPage({ event, matches: matches || [], standings }), status: 200, maxAge: eventMaxAge(event) };
  }

  return { html: renderNotFoundPage("/"), status: 404, maxAge: 60 };
}
