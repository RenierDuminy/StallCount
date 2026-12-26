import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MATCHES_PATH, matchPath, playerPath } from "../utils/links";
import { usePageMeta, withSiteName } from "../utils/pageMeta";
import { MATCH_LOG_EVENT_CODES, getMatchLogs } from "../services/matchLogService";
import { getMatchById, getMatchesByEvent } from "../services/matchService";
import { getEventsList } from "../services/leagueService";
import { getSpiritScoresForMatches } from "../services/teamService";
import { MVP_CATEGORY_ORDER, getMatchMvps } from "../services/matchMvpService";
import { formatPlayerLabel } from "../utils/playerList";
import { MatchMediaButton } from "../components/MatchMediaButton";
import { getMatchMediaDetails } from "../utils/matchMedia";
import { supabase } from "../services/supabaseClient";
import { Select } from "../components/ui/primitives";
import PageLoading from "../components/PageLoading";
import { useMinimumLoading } from "../hooks/useMinimumLoading";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { selectAllRowsForIds } from "../services/fetchAllRows";
import {
  CLOSED_STATUSES,
  MATCH_STATUS,
  OPEN_MATCH_STATUSES,
  isConcludedStatus,
  isForfeitStatus,
  isInProgressStatus,
  toDisplayStatusWord,
} from "../constants/statusCodes";
import { getForfeitWinnerSide } from "../utils/standings";
import { SPIRIT_DIMENSIONS, SPIRIT_MAX_SCORE } from "../utils/spirit";
import SpiritRadarChart from "../components/SpiritRadarChart";
import { useAuth } from "../context/AuthContext";
import { getRoleCatalog } from "../services/userService";
import { getAccessibleScorekeeperEventIds } from "../utils/accessControl";
import { MODULAR_SCOREKEEPER_MENU_PATH } from "./scorekeeper/scorekeeperConstants";
import { buildVenueMapsUrl } from "../utils/mapsLink";
import { getEventPagePath } from "./eventWorkspaces";
import { describePublicError } from "../utils/errorMessages";

const SERIES_COLORS = {
  teamA: "var(--sc-team-a)",
  teamB: "var(--sc-team-b)",
};

const BAND_COLORS = {
  timeout: "rgba(59, 130, 246, 0.1)",
  stoppage: "rgba(128, 0, 0, 0.18)",
  halftime: "rgba(16, 185, 129, 0.18)",
};

const MATCH_EVENT_ID_HINTS = {
  MATCH_START: 8,
  MATCH_END: 9,
};
const LIVE_MATCH_STATUSES = new Set(["live", "halftime"]);

const isMatchLive = (status) => LIVE_MATCH_STATUSES.has((status || "").toLowerCase());

// The event picker shows open events grouped by status; closed events sit in a
// separate "Past" list so the default dropdown does not grow with every season.
// Events share the match status vocabulary, which has no "paused" code: an event
// between rounds is `halftime`, a delayed one `postponed`.
const EVENT_LIST_LIMIT = 50;
const CURRENT_EVENT_GROUPS = [
  { label: "Live events", statuses: [MATCH_STATUS.LIVE] },
  { label: "Paused events", statuses: [MATCH_STATUS.HALFTIME, MATCH_STATUS.POSTPONED] },
  { label: "Upcoming events", statuses: [MATCH_STATUS.SCHEDULED, MATCH_STATUS.INITIALIZED] },
];

const groupCurrentEvents = (events) =>
  CURRENT_EVENT_GROUPS.map((group) => ({
    label: group.label,
    events: events.filter((event) =>
      group.statuses.includes((event.status || "").toString().trim().toLowerCase()),
    ),
  })).filter((group) => group.events.length > 0);

// Statuses where there is no point-by-point log to show yet (or ever) — the
// page swaps the analytics/timeline/log sections for a short explanatory
// card instead. Keyed off `MATCH_STATUS` rather than retyped literals so this
// tracks the canonical codes in constants/statusCodes.js automatically.
const MATCH_PLACEHOLDER_COPY = {
  [MATCH_STATUS.SCHEDULED]: {
    heading: "Match not yet started",
    body: "Please check back closer to the start time.",
  },
  [MATCH_STATUS.INITIALIZED]: {
    heading: "Match initialised",
    body: "Play will begin shortly.",
  },
  [MATCH_STATUS.POSTPONED]: {
    heading: "Match postponed",
    body: "A new date and time will be announced soon.",
  },
  [MATCH_STATUS.CANCELED]: {
    heading: "Match cancelled",
  },
};

// Which team forfeited and which won. `forfeit_teamA` / `forfeit_teamB` name the
// team that forfeited; a legacy plain `forfeit` names nobody, so its leading
// score decides (getForfeitWinnerSide). null when neither tells.
function getForfeitTeams(match) {
  const winnerSide = getForfeitWinnerSide(match);
  if (!winnerSide) return null;
  return winnerSide === "a"
    ? { winner: match.team_a, forfeiter: match.team_b }
    : { winner: match.team_b, forfeiter: match.team_a };
}

// The card shown instead of the match data for a match with nothing to show.
function getMatchPlaceholderCopy(match) {
  if (!match) return null;
  if (isForfeitStatus(match.status)) {
    const forfeiter = getForfeitTeams(match)?.forfeiter?.name;
    return {
      heading: "Match forfeited",
      body: forfeiter ? `${forfeiter} forfeited this match.` : null,
    };
  }
  return MATCH_PLACEHOLDER_COPY[(match.status || "").toLowerCase()] || null;
}

// A status in words for display: "Forfeit by <team>" for a forfeit, otherwise
// the same labels the match picker uses. Never the raw database code.
function formatMatchStatusLabel(match) {
  const status = (match?.status || "").toLowerCase();
  if (!status) return "Unknown";
  if (isForfeitStatus(status)) {
    const forfeiter = getForfeitTeams(match)?.forfeiter?.name;
    return forfeiter ? `Forfeit by ${forfeiter}` : "Forfeit";
  }
  return MATCH_OPTION_STATUS_LABELS[status] || toDisplayStatusWord(status);
}

const hasRecordedScore = (match) =>
  Number.isFinite(match?.score_a) && Number.isFinite(match?.score_b) && (match.score_a > 0 || match.score_b > 0);

// Matches the scorekeeper console can still open: not yet started, or set up
// and waiting for kick-off.
const SCOREABLE_MATCH_STATUSES = new Set([MATCH_STATUS.SCHEDULED, MATCH_STATUS.INITIALIZED]);

// "Updated 20 s ago", re-rendered every 10 s on its own so the page around it
// does not re-render.
function UpdatedAgo({ at }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  if (!at) return null;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  const label =
    seconds < 15 ? "just now" : seconds < 60 ? `${seconds} s ago` : `${Math.floor(seconds / 60)} min ago`;
  return <span>Updated {label}</span>;
}

/**
 * The page's heading: the match itself, left, middle, right. Team A on the
 * left, team B on the right, and the middle changes with the state: the score
 * once the match is under way or played, otherwise "vs". Beneath it, only the
 * live tag (with "Updated … ago") and the media link: the date, start time and
 * field are in Match analytics, and the cards below describe every other
 * state. A forfeit shows no score (it carries none, WFDF A7.3.5). The three columns stay side by side at
 * every width, so on a phone the names wrap, up to two lines, rather than the
 * score leaving the middle. No text is muted: it is read outdoors.
 */
function MatchHeadline({ match, event, media, lastUpdatedAt }) {
  const live = isMatchLive(match.status);
  const showScore = !isForfeitStatus(match.status) && (live || isConcludedStatus(match.status));
  const scoreA = Number.isFinite(match.score_a) ? match.score_a : 0;
  const scoreB = Number.isFinite(match.score_b) ? match.score_b : 0;
  const eventName = event?.name || match.event?.name || null;
  const nameClass =
    "min-w-0 break-words text-title font-semibold leading-tight text-ink [hyphens:auto] line-clamp-2 sm:text-h2";

  return (
    <section
      className="sc-card-base mt-2 shadow-none! px-3 py-6 text-center sm:mt-3 sm:px-8 sm:py-8"
      aria-label="Match"
    >
      <div className="mx-auto max-w-3xl space-y-3">
        <h1 className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-6">
          <span className={`${nameClass} text-right`}>{match.team_a?.name || "TBC"}</span>
          {showScore ? (
            <span className="whitespace-nowrap text-stat font-bold tabular-nums text-ink">
              {scoreA}
              <span className="px-1 sm:px-1.5" aria-label="to">
                –
              </span>
              {scoreB}
            </span>
          ) : (
            <span className="text-title font-semibold text-ink">vs</span>
          )}
          <span className={`${nameClass} text-left`}>{match.team_b?.name || "TBC"}</span>
        </h1>
        {eventName || match.start_time ? (
          <p className="text-small text-ink">
            {eventName ? (
              event ? (
                <Link to={getEventPagePath(event)} className="sc-theme-link">
                  {eventName}
                </Link>
              ) : (
                eventName
              )
            ) : null}
            {eventName && match.start_time ? " · " : null}
            {match.start_time ? formatFullDate(match.start_time) : null}
          </p>
        ) : null}
        {live || media ? (
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-small text-ink">
            {live ? (
              <span className="home-tag is-live">
                <span className="home-live-dot" aria-hidden="true" />
                {formatMatchStatusLabel(match)}
              </span>
            ) : null}
            {media ? (
              <MatchMediaButton media={media} className="h-8 w-8 shrink-0" iconClassName="h-8 w-8" />
            ) : null}
            {live && lastUpdatedAt ? <UpdatedAgo at={lastUpdatedAt} /> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export default function MatchesPage() {
  // The match comes from the path (`/matches/<id>`). `?matchId=` is the legacy
  // form: it is still read so the first render already knows the match, and
  // the effect below swaps the URL to the path form.
  const { matchId: routeMatchId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const legacyMatchId = searchParams.get("matchId");
  const urlMatchId = routeMatchId || legacyMatchId || null;
  useEffect(() => {
    if (legacyMatchId && !routeMatchId) {
      navigate(matchPath(legacyMatchId), { replace: true });
    }
  }, [legacyMatchId, routeMatchId, navigate]);
  const { session, roles } = useAuth();
  const [roleCatalog, setRoleCatalog] = useState(null);
  const hasRoles = !!session && Array.isArray(roles) && roles.length > 0;
  // Event ids the user may score in, with the console's own rule. `null` means
  // unrestricted (admin_override); an empty set means no scoring access at all.
  const scorekeeperEventIds = useMemo(
    () => (hasRoles && roleCatalog ? getAccessibleScorekeeperEventIds(roles, roleCatalog) : new Set()),
    [hasRoles, roles, roleCatalog],
  );
  // A deep link names a match, not an event; its event is resolved below, so
  // the first-load default must not pre-empt it.
  const [linkedMatchId] = useState(() => urlMatchId);
  // Followed from a match link: the picker starts collapsed, the match is the
  // page. Opened from the page link, it starts expanded.
  const [pickerOpen, setPickerOpen] = useState(() => !urlMatchId);
  const [currentEvents, setCurrentEvents] = useState([]);
  const [pastEvents, setPastEvents] = useState([]);
  const [eventView, setEventView] = useState("current");
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState(null);
  const [selectedEventId, setSelectedEventId] = useState("");
  const [matches, setMatches] = useState([]);
  const [selectedMatchId, setSelectedMatchId] = useState("");
  const [selectedMatch, setSelectedMatch] = useState(null);
  const [matchLoading, setMatchLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState(null);
  // The match the URL names does not exist (deleted, or a mistyped link).
  const [matchNotFound, setMatchNotFound] = useState(false);
  // Bumped by Retry to load the match again.
  const [matchReloadKey, setMatchReloadKey] = useState(0);
  // When the match row and log were last read, for "Updated … ago".
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [matchLogs, setMatchLogs] = useState([]);
  const [spiritScores, setSpiritScores] = useState([]);
  const [spiritLoading, setSpiritLoading] = useState(false);
  const [spiritError, setSpiritError] = useState(null);
  // MVPs each team named for its opponent; a Map keyed `${matchId}:${teamId}`.
  const [matchMvps, setMatchMvps] = useState(() => new Map());

  useEffect(() => {
    let ignore = false;
    const loadEvents = async () => {
      setEventsLoading(true);
      setEventsError(null);
      try {
        const [current, past] = await Promise.all([
          getEventsList(EVENT_LIST_LIMIT, { status: OPEN_MATCH_STATUSES }),
          getEventsList(EVENT_LIST_LIMIT, { status: CLOSED_STATUSES }),
        ]);
        if (!ignore) {
          setCurrentEvents(current ?? []);
          setPastEvents(past ?? []);
          if (!linkedMatchId) {
            // Prefer a live event, then any open one, then the latest past one.
            const defaultEvent =
              groupCurrentEvents(current ?? [])[0]?.events[0] ?? past?.[0] ?? null;
            if (defaultEvent) {
              setSelectedEventId((prev) => prev || defaultEvent.id);
              if (!current?.length) setEventView("past");
            }
          }
        }
      } catch (err) {
        if (!ignore) {
          setEventsError(describePublicError(err, "events"));
        }
      } finally {
        if (!ignore) {
          setEventsLoading(false);
        }
      }
    };
    loadEvents();
    return () => {
      ignore = true;
    };
  }, [linkedMatchId]);

  // Only signed-in users with a role assignment can have scoring access, so
  // nobody else pays for the catalog read.
  useEffect(() => {
    if (!hasRoles || roleCatalog) return undefined;
    let ignore = false;
    getRoleCatalog()
      .then((catalog) => {
        if (!ignore) setRoleCatalog(catalog ?? []);
      })
      .catch((err) => console.error("[MatchesPage] Failed to load role catalog", err));
    return () => {
      ignore = true;
    };
  }, [hasRoles, roleCatalog]);

  const loadMatchesForEvent = useCallback(
    async (eventId, preferredMatchId = null) => {
      if (!eventId) {
        setMatches([]);
        setSelectedMatchId("");
        return;
      }
      setMatchLoading(true);
      try {
        // No limit: matches come oldest first, so a cap drops the newest fixtures.
        const rows = await getMatchesByEvent(eventId, null, { includeFinished: true });
        // Newest first; matches without a kick-off time go last.
        const data = [...(rows ?? [])].sort(
          (a, b) => (Date.parse(b.start_time) || 0) - (Date.parse(a.start_time) || 0),
        );
        setMatches(data);
        if (data.length) {
          const exists = preferredMatchId && data.some((m) => m.id === preferredMatchId);
          // Default to a live match, else the latest one that has started.
          const now = Date.now();
          const fallback =
            data.find((m) => isInProgressStatus(m.status)) ??
            data.find((m) => (Date.parse(m.start_time) || 0) <= now) ??
            data[0];
          setSelectedMatchId(exists ? preferredMatchId : fallback.id);
        } else {
          setSelectedMatchId("");
        }
      } catch (err) {
        setMatches([]);
        setSelectedMatchId("");
        console.error("[MatchesPage] Failed to load matches", err);
      } finally {
        setMatchLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (urlMatchId && urlMatchId !== selectedMatchId) {
      setSelectedMatchId(urlMatchId);
    }
  }, [urlMatchId, selectedMatchId]);

  useEffect(() => {
    const fromQuery = urlMatchId;
    if (!fromQuery || eventsLoading || selectedEventId) return;
    // Try to resolve event from the match so we can load its matches.
    (async () => {
      try {
        const match = await getMatchById(fromQuery);
        if (match?.event_id) {
          setSelectedEventId(match.event_id);
          setEventView(pastEvents.some((event) => event.id === match.event_id) ? "past" : "current");
          await loadMatchesForEvent(match.event_id, fromQuery);
        }
      } catch (err) {
        console.error("[MatchesPage] Failed to resolve match from query", err);
      }
    })();
  }, [eventsLoading, pastEvents, loadMatchesForEvent, urlMatchId, selectedEventId]);

  useEffect(() => {
    if (selectedEventId) {
      void loadMatchesForEvent(selectedEventId, selectedMatchId);
    }
  }, [selectedEventId, loadMatchesForEvent]); 

  useEffect(() => {
    if (!selectedMatchId) {
      setSelectedMatch(null);
      setMatchLogs([]);
      setMatchNotFound(false);
      setSpiritScores([]);
      setSpiritError(null);
      return;
    }
    let ignore = false;
    async function loadMatchData() {
      setLogsLoading(true);
      setLogsError(null);
      setMatchNotFound(false);
      try {
        const [match, logs] = await Promise.all([getMatchById(selectedMatchId), getMatchLogs(selectedMatchId)]);
        if (!ignore) {
          setSelectedMatch(match);
          setMatchLogs(logs ?? []);
          setMatchNotFound(!match);
          setLastUpdatedAt(Date.now());
        }
      } catch (err) {
        // Only a stale request is ignored. (Until 2026-11-28 this read
        // `if (!ignore) return;`, so a real failure never showed.)
        if (ignore) return;
        setLogsError(describePublicError(err, "this match"));
        setSelectedMatch(null);
        setMatchLogs([]);
      } finally {
        if (!ignore) {
          setLogsLoading(false);
        }
      }
    }
    loadMatchData();
    return () => {
      ignore = true;
    };
  }, [selectedMatchId, matchReloadKey]);

  useEffect(() => {
    if (!selectedMatchId) {
      setSpiritScores([]);
      setSpiritError(null);
      return;
    }
    let ignore = false;
    async function loadSpiritScores() {
      setSpiritLoading(true);
      setSpiritError(null);
      try {
        const scores = await getSpiritScoresForMatches([selectedMatchId]);
        if (!ignore) {
          setSpiritScores(scores ?? []);
        }
      } catch (err) {
        if (!ignore) {
          setSpiritError(describePublicError(err, "the spirit scores"));
          setSpiritScores([]);
        }
      } finally {
        if (!ignore) {
          setSpiritLoading(false);
        }
      }
    }
    loadSpiritScores();
    return () => {
      ignore = true;
    };
  }, [selectedMatchId]);

  useEffect(() => {
    setMatchMvps(new Map());
    if (!selectedMatchId) return undefined;
    let ignore = false;
    // A failure only hides the section; the rest of the page is unaffected.
    getMatchMvps([selectedMatchId])
      .then((byKey) => {
        if (!ignore) setMatchMvps(byKey);
      })
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, [selectedMatchId]);

  useEffect(() => {
    if (!selectedMatchId || !isMatchLive(selectedMatch?.status)) return undefined;
    let isActive = true;
    let refreshTimeout = null;

    let isFetching = false;
    const scheduleRefresh = (delayMs = 1000) => {
      if (!isActive) return;
      if (refreshTimeout) {
        clearTimeout(refreshTimeout);
      }
      refreshTimeout = setTimeout(async () => {
        if (isFetching) return;
        isFetching = true;
        try {
          const [match, logs] = await Promise.all([
            getMatchById(selectedMatchId),
            getMatchLogs(selectedMatchId),
          ]);
          if (!isActive) return;
          // A failed or empty read keeps the match on screen.
          if (match) setSelectedMatch(match);
          setMatchLogs(logs ?? []);
          setLastUpdatedAt(Date.now());
        } catch (err) {
          if (!isActive) return;
          console.error("[MatchesPage] Failed to refresh live match data", err);
        } finally {
          isFetching = false;
        }
      }, delayMs);
    };

    // The realtime channel alone can drop quietly on a weak connection, which
    // froze the score. So a live match is also re-read every 30 s while the tab
    // is visible, and straight away on returning to the tab or reconnecting.
    const LIVE_POLL_MS = 30_000;
    const pollTimer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        scheduleRefresh(0);
      }
    }, LIVE_POLL_MS);
    const handleVisible = () => {
      if (document.visibilityState === "visible") scheduleRefresh(0);
    };
    const handleOnline = () => scheduleRefresh(0);
    document.addEventListener("visibilitychange", handleVisible);
    window.addEventListener("online", handleOnline);

    const channel = supabase
      .channel(`match-live-${selectedMatchId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "match_logs",
          filter: `match_id=eq.${selectedMatchId}`,
        },
        () => scheduleRefresh(),
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "matches",
          filter: `id=eq.${selectedMatchId}`,
        },
        () => scheduleRefresh(),
      )
      .subscribe();

    return () => {
      isActive = false;
      if (refreshTimeout) {
        clearTimeout(refreshTimeout);
      }
      clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", handleVisible);
      window.removeEventListener("online", handleOnline);
      supabase.removeChannel(channel);
    };
  }, [selectedMatchId, selectedMatch?.status]);

  const matchMediaDetails = useMemo(() => getMatchMediaDetails(selectedMatch), [selectedMatch]);
  // The log names players only by name. Their jersey numbers are read on their
  // own (the shared log query is the scorekeeper's, so it is left alone) and
  // added to the names, "John Doe #7", everywhere on the page.
  const [jerseyById, setJerseyById] = useState(() => new Map());
  const actorIds = useMemo(
    () =>
      [...new Set(matchLogs.flatMap((log) => [log.actor?.id, log.secondary_actor?.id]).filter(Boolean))].sort(),
    [matchLogs],
  );
  const actorIdsKey = actorIds.join(",");
  useEffect(() => {
    if (!actorIds.length) return undefined;
    let ignore = false;
    selectAllRowsForIds(actorIds, (chunk) =>
      supabase.from("player").select("id, jersey_number").in("id", chunk).order("id"),
    )
      .then(({ data }) => {
        if (!ignore && data) setJerseyById(new Map(data.map((row) => [row.id, row.jersey_number])));
      })
      .catch(() => {});
    return () => {
      ignore = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actorIdsKey]);
  const numberedLogs = useMemo(() => {
    const label = (actor) =>
      actor?.id && actor.name
        ? { ...actor, name: formatPlayerLabel({ name: actor.name, jersey_number: jerseyById.get(actor.id) }) }
        : actor;
    return matchLogs.map((log) => ({
      ...log,
      actor: label(log.actor),
      secondary_actor: label(log.secondary_actor),
    }));
  }, [matchLogs, jerseyById]);
  const derived = useMemo(() => deriveMatchInsights(selectedMatch, numberedLogs), [selectedMatch, numberedLogs]);
  // Player ids by the label the overview shows, so its names can link to
  // player profiles.
  const playerIdByLabel = useMemo(() => {
    const map = new Map();
    for (const log of numberedLogs) {
      for (const actor of [log.actor, log.secondary_actor]) {
        if (actor?.id && actor.name) map.set(actor.name, actor.id);
      }
    }
    return map;
  }, [numberedLogs]);
  const spiritReport = useMemo(
    () => buildSpiritReport(spiritScores, selectedMatch),
    [spiritScores, selectedMatch],
  );
  // One card per team that has a spirit score or an MVP: the chart, then the
  // MVPs that team received.
  const spiritCards = useMemo(
    () => buildSpiritCards(spiritReport, selectedMatch, matchMvps),
    [spiritReport, selectedMatch, matchMvps],
  );
  const matchPlaceholder = getMatchPlaceholderCopy(selectedMatch);
  const currentEventGroups = useMemo(() => groupCurrentEvents(currentEvents), [currentEvents]);
  const visibleEventCount = eventView === "past" ? pastEvents.length : currentEvents.length;
  // The console lists only live events the user is linked to, so the button is
  // offered only where pressing it can actually lead to scoring this match.
  const selectedEvent = currentEvents.find((event) => event.id === selectedEventId) || null;
  const canScoreSelectedMatch =
    !!selectedMatch &&
    SCOREABLE_MATCH_STATUSES.has((selectedMatch.status || "").toLowerCase()) &&
    (selectedEvent?.status || "").toLowerCase() === MATCH_STATUS.LIVE &&
    (scorekeeperEventIds === null || scorekeeperEventIds.has(selectedEventId));
  // Search title for a match URL (`/matches/<id>`): both teams and the event,
  // plus the score and kick-off in the description. Only once the match the
  // URL names has loaded, so the list page keeps its generic title.
  const searchMatch = routeMatchId && selectedMatch?.id === routeMatchId ? selectedMatch : null;
  // The match's event row from the picker lists, which carry the slug for its
  // link. null until the lists load; the heading then shows the name unlinked.
  const selectedMatchEvent = selectedMatch
    ? [...currentEvents, ...pastEvents].find((event) => event.id === selectedMatch.event_id) || null
    : null;
  const searchEventName = searchMatch
    ? [...currentEvents, ...pastEvents].find((event) => event.id === searchMatch.event_id)?.name || ""
    : "";
  usePageMeta(
    searchMatch
      ? {
          title: withSiteName(
            `${searchMatch.team_a?.name || "TBC"} vs ${searchMatch.team_b?.name || "TBC"}${
              searchEventName ? ` – ${searchEventName}` : ""
            }`,
          ),
          description: [
            hasRecordedScore(searchMatch)
              ? `${searchMatch.team_a?.name || "TBC"} ${searchMatch.score_a ?? 0} – ${searchMatch.score_b ?? 0} ${searchMatch.team_b?.name || "TBC"}.`
              : `${searchMatch.team_a?.name || "TBC"} vs ${searchMatch.team_b?.name || "TBC"}.`,
            searchMatch.start_time ? `Start ${formatKickoff(searchMatch.start_time)}.` : "",
            "Live score, match log, stats and spirit scores.",
          ]
            .filter(Boolean)
            .join(" "),
        }
      : null,
  );
  const isUnloggedFinishedMatch =
    !matchPlaceholder &&
    !!selectedMatch &&
    !logsLoading &&
    matchLogs.length === 0 &&
    hasRecordedScore(selectedMatch);
  const online = useOnlineStatus(() => {
    if (logsError) setMatchReloadKey((key) => key + 1);
  });
  // Offline and the match could not load: the loader says so instead of an error.
  const noConnection = !online && Boolean(logsError);
  const pageLoader = useMinimumLoading(Boolean(selectedMatchId && (logsLoading || !derived)));

  return (
    <div className="pb-16 text-ink">
      <header className="sc-shell matches-header-shell py-4 sm:py-6">
        <div className="mx-auto max-w-3xl space-y-3">
          <div className="flex justify-center">
          <button
            type="button"
            aria-expanded={pickerOpen}
            aria-controls="matches-picker"
            onClick={() => setPickerOpen((open) => !open)}
            className={`sc-filter-pill ${pickerOpen ? " is-on" : ""}`}
          >
            Choose an event and a match
            <svg
              width="14"
              height="14"
              viewBox="0 0 20 20"
              fill="currentColor"
              className={`transition-transform ${pickerOpen ? "rotate-180" : ""}`}
              aria-hidden="true"
            >
              <path d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.117l3.71-3.886a.75.75 0 0 1 1.08 1.04l-4.24 4.44a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06z" />
            </svg>
          </button>
          </div>
          <div id="matches-picker" hidden={!pickerOpen} className="space-y-3">
            <div className="sc-filter-row">
              <span id="matches-event-label" className="sc-filter-row__label">
                Event
              </span>
              <div className="min-w-0 space-y-2">
                <div role="group" aria-label="Event list" className="sc-filter-pills">
                  {[
                    { key: "current", label: "Current" },
                    { key: "past", label: "Past" },
                  ].map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      aria-pressed={eventView === option.key}
                      onClick={() => setEventView(option.key)}
                      className={`sc-filter-pill${eventView === option.key ? " is-on" : ""}`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                {eventsLoading ? (
                  <p className="text-small text-ink">Loading events...</p>
                ) : eventsError ? (
                  <p className="text-small text-ink">{eventsError}</p>
                ) : (
                  <Select
                    id="matches-event-select"
                    aria-labelledby="matches-event-label"
                    value={selectedEventId}
                    onChange={(event) => {
                      const value = event.target.value;
                      setSelectedEventId(value);
                      setSelectedMatchId("");
                      if (value) {
                        navigate(MATCHES_PATH, { replace: true });
                      }
                    }}
                    className="sm:max-w-md"
                  >
                    <option value="">
                      {visibleEventCount
                        ? eventView === "past"
                          ? "Pick a past event..."
                          : "Pick an event..."
                        : eventView === "past"
                          ? "No past events"
                          : "No current events"}
                    </option>
                    {eventView === "past"
                      ? pastEvents.map((event) => (
                          <option key={event.id} value={event.id}>
                            {event.name}
                          </option>
                        ))
                      : currentEventGroups.map((group) => (
                          <optgroup key={group.label} label={group.label}>
                            {group.events.map((event) => (
                              <option key={event.id} value={event.id}>
                                {event.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                  </Select>
                )}
              </div>
            </div>
            <div className="sc-filter-row">
              <span id="matches-match-label" className="sc-filter-row__label">
                Match
              </span>
              <Select
                aria-labelledby="matches-match-label"
                value={selectedMatchId}
                disabled={matchLoading || !selectedEventId}
                onChange={(event) => {
                  const value = event.target.value;
                  setSelectedMatchId(value);
                  if (value) {
                    navigate(matchPath(value), { replace: true });
                  } else {
                    navigate(MATCHES_PATH, { replace: true });
                  }
                }}
                className="sm:max-w-xl"
              >
                <option value="">
                  {!selectedEventId
                    ? "Select an event first..."
                    : matchLoading
                      ? "Loading matches..."
                      : matches.length
                        ? "Select a match..."
                        : "No matches for this event"}
                </option>
                {matches.map((match) => (
                  <option key={match.id} value={match.id}>
                    {formatMatchLabel(match)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        </div>
        {selectedMatch && !logsError ? (
          <MatchHeadline
            match={selectedMatch}
            event={selectedMatchEvent}
            media={matchMediaDetails}
            lastUpdatedAt={lastUpdatedAt}
          />
        ) : null}
      </header>

      <main className="sc-shell matches-compact-shell space-y-6 py-2 sm:space-y-8 sm:py-4 [&>.sc-rule-section:first-child]:border-t-0! [&>.sc-rule-section:first-child]:pt-0!">
        {/* A match named in the URL is shown as soon as it loads, before its
            event is worked out, so the order of these checks matters. */}
        {noConnection ? (
          <PageLoading label="Loading match..." />
        ) : logsError ? (
          <div className="sc-card-muted space-y-3 p-5 text-center text-sm text-ink-muted">
            <p>{logsError}</p>
            <button
              type="button"
              className="sc-button"
              onClick={() => setMatchReloadKey((key) => key + 1)}
              disabled={logsLoading}
            >
              {logsLoading ? "Trying again..." : "Try again"}
            </button>
          </div>
        ) : selectedMatchId && matchNotFound && !logsLoading ? (
          <div className="sc-card-muted space-y-3 p-5 text-center text-sm text-ink-muted">
            <p className="font-semibold text-ink">We couldn't find that match</p>
            <p>It may have been removed, or the link may be wrong.</p>
            <Link to="/events" className="sc-button">
              Browse events
            </Link>
          </div>
        ) : pageLoader.active ? (
          <PageLoading label="Loading match..." leaving={pageLoader.leaving} />
        ) : !selectedEventId ? (
          <div className="sc-card-muted space-y-4 p-5 text-center text-sm text-ink-muted">
            <PageLoading prompt="Choose an event above to see its matches." className="py-2!" />
            <MatchPickerSteps />
          </div>
        ) : !selectedMatchId ? (
          <div className="sc-card-muted space-y-4 p-5 text-center text-sm text-ink-muted">
            <PageLoading prompt="Choose a match to see its score, timeline and match log." className="py-2!" />
            <MatchPickerSteps />
          </div>
        ) : matchPlaceholder ? (
          <MatchStatusPlaceholder
            match={selectedMatch}
            copy={matchPlaceholder}
            showScoreButton={canScoreSelectedMatch}
          />
        ) : (
          <>
            {isUnloggedFinishedMatch ? (
              <UnloggedMatchCard match={selectedMatch} />
            ) : (
              <MatchReportBody
                match={selectedMatch}
                derived={derived}
                playerIdByLabel={playerIdByLabel}
                spiritSection={
                  spiritCards.length ? (
                  <section className="sc-rule-section space-y-2">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <h2 className="text-xl font-extrabold tracking-tight text-ink">Spirit score report</h2>
                      <span className="text-sm text-ink-muted">
                        {spiritReport?.entries?.length
                          ? spiritReport.totalLabel
                          : "MVPs each team received from its opponent"}
                      </span>
                    </div>
                    {/* The radar is square and scales with its card, so each card
                        is capped at 26rem; side by side when they fit, centred. */}
                    <div className="grid justify-center gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),26rem))]">
                      {spiritCards.map((card) => (
                        <SpiritRadarCard
                          key={card.teamId}
                          title={card.teamName}
                          data={card.spirit}
                          tone={card.tone}
                          mvps={card.mvps}
                          eventId={selectedMatch?.event_id}
                        />
                      ))}
                    </div>
                  </section>
                ) : spiritLoading ? (
                  <section className="sc-rule-section space-y-2">
                    <h2 className="text-xl font-extrabold tracking-tight text-ink">Spirit score report</h2>
                    <div className="sc-card-muted p-4 text-center text-sm text-ink-muted">
                      Loading spirit scores...
                    </div>
                  </section>
                ) : spiritError ? (
                  <section className="sc-rule-section space-y-2">
                    <h2 className="text-xl font-extrabold tracking-tight text-ink">Spirit score report</h2>
                    <div className="sc-card-muted p-4 text-center text-sm text-ink-muted">
                      {spiritError}
                    </div>
                  </section>
                ) : null
                }
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

/**
 * The match report: analytics, score progression, team overviews and the
 * point-by-point log, from a match row and its `match_logs` rows (with their
 * `event` / `actor` embeds). Shared with the scrimmage report, which has no
 * spirit scores; this page passes its spirit section in `spiritSection`.
 * Pass `derived` when it is already worked out, or `logs` to derive it here.
 */
export function MatchReportBody({
  match,
  logs = null,
  derived: derivedProp = null,
  spiritSection = null,
  playerIdByLabel = null,
}) {
  const ownDerived = useMemo(
    () => (derivedProp ? null : deriveMatchInsights(match, logs || [])),
    [derivedProp, match, logs],
  );
  const derived = derivedProp || ownDerived;
  if (!derived) return null;
  return (
    <>
      {derived.insights && (
        <section className="sc-rule-section space-y-3" aria-label="Match analytics">
          <div className="grid gap-3 lg:grid-cols-2">
            <InsightTable title="Match insight" rows={derived.insights.match} />
            <InsightTable title="Tempo insight" rows={derived.insights.tempo} />
          </div>
        </section>
      )}

      <section className="sc-rule-section space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xl font-extrabold tracking-tight text-ink">Score progression</h2>
          <FullscreenChartToggle
            title="Score progression"
            render={(isFullscreen) => (
              <TimelineChart
                match={match}
                timeline={derived.timeline}
                possessionTimeline={derived.possessionTimeline}
                fullscreen={isFullscreen}
              />
            )}
          />
        </div>
        <TimelineChart match={match} timeline={derived.timeline} possessionTimeline={derived.possessionTimeline} />
      </section>

      {derived.summaries && (
        <>
          <section className="sc-rule-section space-y-3">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">
              {`${match?.team_a?.name || "Team A"} overview`}
            </h2>
            <TeamOverviewCard stats={derived.summaries.teamA} playerIdByLabel={playerIdByLabel} eventId={match?.event_id} />
          </section>
          <section className="sc-rule-section space-y-3">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">
              {`${match?.team_b?.name || "Team B"} overview`}
            </h2>
            <TeamOverviewCard stats={derived.summaries.teamB} playerIdByLabel={playerIdByLabel} eventId={match?.event_id} />
          </section>
        </>
      )}
      {spiritSection}
      {/* Not edge to edge on a wide screen: side margins from 1024px, wider
          from 1280px, so the log's columns are not stretched apart. */}
      <section className="sc-rule-section space-y-3 border-t-0! pt-0! lg:px-[6%] xl:px-[12%]">
        <h2 className="text-xl font-extrabold tracking-tight text-ink">Match log</h2>
        <PointLogTable rows={derived.logRows} />
      </section>
    </>
  );
}

const MATCH_PICKER_STEPS = ["Select an event.", "Select the match to view."];

function MatchPickerSteps() {
  return (
    <ol className="mx-auto inline-flex flex-col gap-1.5 text-left">
      {MATCH_PICKER_STEPS.map((step, index) => (
        <li key={step} className="text-ink">
          <span className="font-semibold">{index + 1}.</span> {step}
        </li>
      ))}
    </ol>
  );
}

// The teams are in the heading above it.
function MatchStatusPlaceholder({ match, copy, showScoreButton = false }) {
  // Directions only for a match people are still heading to; postponed and
  // canceled matches share this card but have nowhere to go yet.
  const mapsUrl = SCOREABLE_MATCH_STATUSES.has((match?.status || "").toLowerCase())
    ? buildVenueMapsUrl(match?.venue)
    : null;
  return (
    <section className="sc-rule-section space-y-2 text-center">
      <h2 className="text-xl font-semibold text-ink">{copy.heading}</h2>
      {copy.body ? <p className="text-sm text-ink-muted">{copy.body}</p> : null}
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
        {formatKickoff(match?.start_time)} &middot; {match?.venue?.name || match?.venue?.city || "Venue TBC"}
      </p>
      {mapsUrl || showScoreButton ? (
        <div className="flex flex-wrap justify-center gap-2 pt-3">
          {mapsUrl ? (
            <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="sc-button is-ghost">
              Open field in maps
            </a>
          ) : null}
          {showScoreButton ? (
            // Opens the console menu, where the operator picks Casual or Competitive.
            <Link to={MODULAR_SCOREKEEPER_MENU_PATH} className="sc-button">
              Scorekeep for this match
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// The score is in the heading above it; with no log there is no Match
// analytics card, so the date and field are given here.
function UnloggedMatchCard({ match }) {
  const venue = match?.venue?.name || match?.venue?.city || null;
  return (
    <section className="sc-rule-section space-y-1">
      <h2 className="text-xl font-extrabold tracking-tight text-ink">Match log unavailable</h2>
      <p className="text-sm text-ink-muted">
        A match log was not recorded for this match, so only the final score is available.
      </p>
      <p className="text-sm text-ink">
        {[formatKickoff(match?.start_time), venue].filter(Boolean).join(" · ")}
      </p>
    </section>
  );
}

function LegendSwatch({ color, label }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs sm:gap-1.5">
      <span
        className="inline-block h-4 w-6 rounded-sm border border-black/60"
        style={{ backgroundColor: color }}
      />
      {label}
    </span>
  );
}

function InsightTable({ title, rows }) {
  if (!rows?.length) {
    return (
      <div className="sc-card-muted p-4 text-sm text-ink-muted">No {title.toLowerCase()} available.</div>
    );
  }
  return (
    <div>
      <div className="border-b border-border px-1 py-2">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
      </div>
      <table className="w-full text-sm text-ink">
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-border text-sm">
              <td className="px-1 py-1.5 font-medium text-ink-muted">{row.label}</td>
              <td className="px-1 py-1.5 text-right font-semibold text-ink">{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Mobile-only fullscreen toggle for a chart. Renders an icon button that
// opens a fixed overlay; the overlay is CSS-rotated 90deg and sized to the
// viewport so a chart built for a wide aspect ratio reads as landscape even
// though the phone itself stays in portrait (there is no reliable way to
// force real device orientation from the page). Desktop never shows the
// trigger since the chart already has plenty of room there.
function FullscreenChartToggle({ title, render }) {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border text-ink-muted transition hover:bg-surface-light hover:text-ink sm:hidden"
        aria-label={`View ${title} fullscreen`}
        title="View fullscreen"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3" />
        </svg>
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden bg-white sm:hidden">
          {/*
            Rotating a box 90deg swaps which viewport dimension it fills, so
            the box must be pre-sized to the SWAPPED dimensions (width =
            viewport height, height = viewport width) for it to exactly cover
            the screen once rotated. `dvh`/`dvw` account for mobile browser
            chrome so the fill is exact even as address bars show/hide.
          */}
          <div
            className="absolute left-1/2 top-1/2 flex flex-col overflow-y-auto bg-white p-3"
            style={{ width: "100dvh", height: "100dvw", transform: "translate(-50%, -50%) rotate(90deg)" }}
          >
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="absolute right-1 top-1 z-10 flex h-9 w-9 items-center justify-center text-light-success"
              aria-label="Close fullscreen view"
            >
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
            <div className="flex min-h-0 w-full flex-1 items-center">{render(true)}</div>
          </div>
        </div>
      )}
    </>
  );
}

// Same breakpoint as Tailwind's `sm:` (min-width 640px), so the compact chart
// and the fullscreen button (`sm:hidden`) switch at the same width.
const CHART_COMPACT_QUERY = "(max-width: 639.98px)";

function readCompactViewport() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(CHART_COMPACT_QUERY).matches;
}

// Read synchronously on the first render, so a phone never draws the
// computer proportions first and then jumps to the taller layout.
function useCompactViewport() {
  const [isCompact, setIsCompact] = useState(readCompactViewport);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(CHART_COMPACT_QUERY);
    const update = () => setIsCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isCompact;
}

// Possession strip. The break and unknown fills were see-through (0.9); these
// are the same colours already blended over the strip's background, so they
// look the same now the group carries the transparency.
const POSSESSION_SEAM_OVERLAP = 0.5;
const POSSESSION_BREAK_FILL = "rgb(158, 172, 191)";
const POSSESSION_UNKNOWN_FILL = "rgb(228, 234, 241)";

// Score dots. The ring is as wide as the white ring the dots first had.
const SCORE_DOT_RADIUS = 3.25;
const SCORE_DOT_RING_WIDTH = 1.5;

// Minute tick marks under the possession strip, in chart units. The label's
// top sits about 3 units below the mark's end.
const TIME_TICK_LENGTH = 4;

// One legend row, in chart units.
const LEGEND_ROW_HEIGHT = 20;

// White outline behind a label, so a line passing under it cannot strike
// through the number.
const LABEL_HALO_PROPS = {
  stroke: "white",
  strokeWidth: 3,
  strokeLinejoin: "round",
  paintOrder: "stroke",
};

function TimelineChart({ match, timeline, possessionTimeline, fullscreen = false }) {
  const isMobile = useCompactViewport();
  const legendRef = useRef(null);
  const [legendHeight, setLegendHeight] = useState(LEGEND_ROW_HEIGHT);

  // The legend wraps onto a second row with long team names, so the chart
  // grows to fit whatever height it actually takes.
  useLayoutEffect(() => {
    const node = legendRef.current;
    if (!node) return undefined;
    const measure = () => {
      const next = Math.ceil(node.offsetHeight || 0);
      if (next > 0) setLegendHeight(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [match, timeline]);

  if (!match || !timeline) {
    return (
      <div className="sc-card-muted p-5 text-center text-sm text-ink-muted">Timeline data unavailable.</div>
    );
  }

  // The fullscreen overlay is CSS-rotated into landscape, so it should use
  // the same wide/short proportions as desktop even though the device is
  // still reporting a narrow (portrait) window width.
  const useCompactLayout = isMobile && !fullscreen;
  const graphClassName = "mx-auto w-full";
  const width = 900;
  const baseHeight = 300;
  const possessionSegments = possessionTimeline?.segments || [];
  const possessionBandHeight = possessionSegments.length ? (useCompactLayout ? 18 : 14) : 0;
  // Room for the minute labels, which show with or without the strip.
  const tickAreaHeight = 24;
  const chartCanvasHeight = useCompactLayout ? baseHeight * 1.35 : baseHeight;
  const padding = { top: 26, right: 44, bottom: 52, left: 50 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = chartCanvasHeight - padding.top - padding.bottom;
  const plotLeft = padding.left;
  const plotRight = padding.left + chartWidth;
  const plotCentreX = padding.left + chartWidth / 2;
  const plotCentreY = padding.top + chartHeight / 2;
  const baselineY = padding.top + chartHeight;
  const yMax = Math.max(10, timeline.maxScore);
  const legendY = chartCanvasHeight + possessionBandHeight + tickAreaHeight - 35;
  const legendBoxHeight = Math.max(LEGEND_ROW_HEIGHT, legendHeight);
  const height = legendY + legendBoxHeight + 15;
  const minutesLabelY = legendY - 8;

  const getX = (time) => {
    const ratio = (time - timeline.minTime) / (timeline.maxTime - timeline.minTime || 1);
    return padding.left + ratio * chartWidth;
  };

  const getY = (score) => padding.top + (1 - score / (yMax || 1)) * chartHeight;

  // A span drawn at least 2 units wide, but never past the plot's right edge.
  const getSpan = (start, end) => {
    const x = Math.min(getX(start), plotRight);
    const spanWidth = Math.min(Math.max(2, getX(end) - x), plotRight - x);
    return { x, width: Math.max(0, spanWidth) };
  };

  // A label placed below its line must stay above the plot's bottom edge, or
  // the possession strip covers it (a team on 0); it then goes above instead.
  const labelOffset = (cy, wantAbove, aboveOffset, belowOffset) => {
    if (wantAbove) return aboveOffset;
    return cy + belowOffset > baselineY - 2 ? aboveOffset : belowOffset;
  };

  // Score is a step function over time: the value at `time` is whatever the
  // last snapshot at or before it held. Used to sit a marker on a team's line.
  const getScoreAtTime = (seriesPoints, time) => {
    if (!seriesPoints?.length) return 0;
    let current = seriesPoints[0].score;
    for (const point of seriesPoints) {
      if (point.time > time) break;
      current = point.score;
    }
    return current;
  };

  const renderLinePath = (points, color) => {
    if (!points.length) return null;
    const sorted = [...points].sort((a, b) => a.time - b.time);
    let path = `M${getX(sorted[0].time)},${getY(sorted[0].score)}`;
    for (let i = 1; i < sorted.length; i += 1) {
      const curr = sorted[i];
      path += ` L${getX(curr.time)},${getY(curr.score)}`;
    }
    return <path d={path} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" />;
  };

  const teamAName = match?.team_a?.name || "Team A";
  const teamBName = match?.team_b?.name || "Team B";
  const finalScoreA =
    timeline.series?.teamA?.[timeline.series.teamA.length - 1]?.score ?? match?.score_a ?? 0;
  const finalScoreB =
    timeline.series?.teamB?.[timeline.series.teamB.length - 1]?.score ?? match?.score_b ?? 0;
  const chartTitle = `${teamAName} ${finalScoreA} - ${finalScoreB} ${teamBName}`;

  // Drawing order, bottom to top: break bands, axes and grid, drop lines,
  // white rings, score lines, possession strip, score dots, then every
  // label, so the score lines run under the dots and the numbers.
  return (
    <div className={`${graphClassName} relative overflow-hidden rounded-3xl bg-white`}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Score progression: ${chartTitle}`}
      >
        {timeline.bands.map((band) => {
          const span = getSpan(band.start, band.end);
          return (
            <rect
              key={`${band.type}-${band.start}`}
              x={span.x}
              y={padding.top}
              width={span.width}
              height={chartHeight}
              fill={BAND_COLORS[band.type] || "rgba(125,125,125,0.15)"}
            />
          );
        })}

        <line
          x1={plotLeft}
          y1={baselineY}
          x2={plotRight}
          y2={baselineY}
          stroke="var(--sc-chart-axis)"
          strokeWidth="1"
        />
        <line x1={plotLeft} y1={padding.top} x2={plotLeft} y2={baselineY} stroke="var(--sc-chart-axis)" strokeWidth="1" />

        {Array.from({ length: yMax + 1 }).map((_, index) => {
          const y = getY(index);
          return (
            <g key={index}>
              <line x1={plotLeft} x2={plotRight} y1={y} y2={y} stroke="var(--sc-chart-axis)" strokeDasharray="4 6" strokeWidth="0.5" />
              <text x={plotLeft - 10} y={y} fontSize="9.35" textAnchor="end" dominantBaseline="middle" fill="black">
                {index}
              </text>
            </g>
          );
        })}

        {timeline.scoringPoints.map((point) => {
          const cx = getX(point.time);
          const cy = getY(point.score);
          return (
            <line
              key={`drop-${point.team}-${point.time}`}
              x1={cx}
              x2={cx}
              y1={cy}
              y2={baselineY}
              stroke="var(--sc-chart-axis)"
              strokeWidth="0.8"
            />
          );
        })}

        {/* White ring behind each score dot, under the score lines: it clears
            the drop line, grid and break shading around the dot, while the
            score lines run straight into it. */}
        {timeline.scoringPoints.map((point) => (
          <circle
            key={`ring-${point.team}-${point.time}`}
            cx={getX(point.time)}
            cy={getY(point.score)}
            r={SCORE_DOT_RADIUS + SCORE_DOT_RING_WIDTH}
            fill="white"
          />
        ))}

        {renderLinePath(timeline.series.teamA, SERIES_COLORS.teamA)}
        {renderLinePath(timeline.series.teamB, SERIES_COLORS.teamB)}

        {possessionSegments.length > 0 && (
          <g>
            <rect
              x={plotLeft}
              y={baselineY}
              width={chartWidth}
              height={possessionBandHeight}
              fill="var(--sc-chart-card)"
            />
            {/* Every segment is drawn at its true width, with no minimum, so
                the strip is an exact record of possession over the match.
                Each one reaches POSSESSION_SEAM_OVERLAP units under the next,
                which is drawn on top from its true start, so edges falling
                between pixels leave no pale seams. The see-through look is
                set once on the group (solid fills inside it), so the hidden
                overlaps never show as darker patches. */}
            <g opacity="0.9">
              {possessionSegments.map((segment, index) => {
                const x = Math.min(Math.max(getX(segment.start), plotLeft), plotRight);
                const end = Math.min(Math.max(getX(segment.end), plotLeft), plotRight);
                const isLast = index === possessionSegments.length - 1;
                const segWidth = isLast ? end - x : Math.min(end - x + POSSESSION_SEAM_OVERLAP, plotRight - x);
                if (!(segWidth > 0)) return null;
                const fill =
                  segment.team === "teamA"
                    ? SERIES_COLORS.teamA
                    : segment.team === "teamB"
                      ? SERIES_COLORS.teamB
                      : segment.team === "band"
                        ? POSSESSION_BREAK_FILL
                        : POSSESSION_UNKNOWN_FILL;
                return (
                  <rect
                    key={`${segment.team || "unknown"}-${segment.start}-${index}`}
                    x={x}
                    y={baselineY}
                    width={segWidth}
                    height={possessionBandHeight}
                    fill={fill}
                  />
                );
              })}
            </g>
          </g>
        )}

        {timeline.scoringPoints.map((point) => (
          <circle
            key={`dot-${point.team}-${point.time}`}
            cx={getX(point.time)}
            cy={getY(point.score)}
            r={SCORE_DOT_RADIUS}
            fill={SERIES_COLORS[point.team]}
          />
        ))}

        {/* A short tick mark hangs under the possession strip at every minute
            label, with the label below it. */}
        {timeline.timeTicks.map((tick) => {
          const x = getX(tick.value);
          const stripBottom = baselineY + possessionBandHeight;
          return (
            <g key={`tick-${tick.value}`}>
              <line
                x1={x}
                x2={x}
                y1={stripBottom}
                y2={stripBottom + TIME_TICK_LENGTH}
                stroke="var(--sc-chart-muted)"
                strokeWidth="0.8"
              />
              <text
                fontSize="9.35"
                fill="var(--sc-chart-label)"
                textAnchor="middle"
                dominantBaseline="middle"
                x={x}
                y={stripBottom + 12}
              >
                {tick.label}
              </text>
            </g>
          );
        })}

        {timeline.bands
          .filter((band) => band.type === "timeout" && band.team)
          .map((band) => {
            const midTime = (band.start + band.end) / 2;
            const otherTeam = band.team === "teamA" ? "teamB" : "teamA";
            const cx = getX(midTime);
            const cy = getY(getScoreAtTime(timeline.series[band.team], midTime));
            const otherCy = getY(getScoreAtTime(timeline.series[otherTeam], midTime));
            // Place the label on the side away from the other team's line at
            // this moment, so a close or crossed pair doesn't overlap it.
            const yOffset = labelOffset(cy, cy <= otherCy, -8, 14);
            return (
              <text
                key={`timeout-marker-${band.start}`}
                x={cx}
                y={cy + yOffset}
                textAnchor="middle"
                fontSize="9"
                fontWeight="700"
                fill={SERIES_COLORS[band.team]}
                {...LABEL_HALO_PROPS}
              >
                TO
              </text>
            );
          })}

        {timeline.halftimeScore && (() => {
          const { time, scoreA, scoreB } = timeline.halftimeScore;
          const cx = getX(time);
          const cyA = getY(scoreA);
          const cyB = getY(scoreB);
          // When the lines are close together (or crossed), placing both
          // labels "above" can land one on top of the other line. Push each
          // label further away from the other team's line instead — the
          // higher-scoring line's label goes up, the lower one's goes down —
          // so they land on the outside of the pair no matter how close the
          // lines are. A dead tie falls back to a horizontal split.
          const isTie = scoreA === scoreB;
          const yOffsetA = labelOffset(cyA, isTie || cyA <= cyB, -8, 14);
          const yOffsetB = labelOffset(cyB, isTie || cyB <= cyA, -8, 14);
          const xOffsetA = isTie ? -9 : 0;
          const xOffsetB = isTie ? 9 : 0;
          return (
            <g>
              <text
                x={cx + xOffsetA}
                y={cyA + yOffsetA}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill={SERIES_COLORS.teamA}
                {...LABEL_HALO_PROPS}
              >
                {scoreA}
              </text>
              <text
                x={cx + xOffsetB}
                y={cyB + yOffsetB}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill={SERIES_COLORS.teamB}
                {...LABEL_HALO_PROPS}
              >
                {scoreB}
              </text>
            </g>
          );
        })()}

        {timeline.finalScore && (() => {
          const { time, scoreA, scoreB } = timeline.finalScore;
          const x = getX(time) + 6;
          const cyA = getY(scoreA);
          const cyB = getY(scoreB);
          // Same outward-placement logic as the halftime labels: push each
          // label away from the other team's line so close or tied endpoints
          // don't stack their labels on top of one another.
          const isTie = scoreA === scoreB;
          const yOffsetA = isTie ? -3 : cyA <= cyB ? -3 : 11;
          const yOffsetB = isTie ? 11 : cyB <= cyA ? -3 : 11;
          return (
            <g>
              <text
                x={x}
                y={cyA + yOffsetA}
                textAnchor="start"
                fontSize="11"
                fontWeight="700"
                fill={SERIES_COLORS.teamA}
                {...LABEL_HALO_PROPS}
              >
                {scoreA}
              </text>
              <text
                x={x}
                y={cyB + yOffsetB}
                textAnchor="start"
                fontSize="11"
                fontWeight="700"
                fill={SERIES_COLORS.teamB}
                {...LABEL_HALO_PROPS}
              >
                {scoreB}
              </text>
            </g>
          );
        })()}

        <text x={plotCentreX} y={20} textAnchor="middle" fontSize="13.6" fontWeight="600" fill="var(--sc-chart-ink)">
          {chartTitle}
        </text>

        <text x={plotCentreX} y={minutesLabelY} textAnchor="middle" fontSize="10.2" fill="black">
          Minutes
        </text>
        <text
          x="14"
          y={plotCentreY}
          textAnchor="middle"
          fontSize="10.2"
          transform={`rotate(-90 14 ${plotCentreY})`}
          fill="black">
          Score
        </text>

        <foreignObject x={plotCentreX - width * 0.35} y={legendY} width={width * 0.7} height={legendBoxHeight}>
          <div
            ref={legendRef}
            xmlns="http://www.w3.org/1999/xhtml"
            className="flex flex-wrap items-center justify-center gap-4 text-xs"
          >
            <span className="flex flex-wrap items-center gap-3 text-sm font-semibold text-black">
              <LegendSwatch color={SERIES_COLORS.teamA} label={teamAName} />
              <LegendSwatch color={SERIES_COLORS.teamB} label={teamBName} />
            </span>
            <span className="flex flex-wrap items-center gap-2 text-xs text-black">
              <LegendSwatch color={BAND_COLORS.timeout} label="Timeout" />
              <LegendSwatch color={BAND_COLORS.stoppage} label="Stoppage" />
              <LegendSwatch color={BAND_COLORS.halftime} label="Halftime" />
            </span>
          </div>
        </foreignObject>
      </svg>
    </div>
  );
}
function PossessionTimeline({ timeline }) {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const update = () => {
      if (typeof window === "undefined") return;
      setIsMobile(window.innerWidth <= 640);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  if (!timeline) {
    return (
      <div className="sc-card-muted p-5 text-center text-sm text-ink-muted">
        Possession data unavailable. Log turnovers to populate this view.
      </div>
    );
  }

  const segments = timeline.segments || [];
  const scoreMarkers = timeline.scores || [];
  const timeTicks = timeline.timeTicks || [];
  const width = 900;
  const baseHeight = 118;
  const height = isMobile ? baseHeight * 1.05 : baseHeight;
  const padding = { top: 12, right: 36, bottom: 32, left: 36 };
  const chartWidth = width - padding.left - padding.right;
  const bandHeight = isMobile ? 28 : 24;
  const bandY = padding.top;
  const tickY = bandY + bandHeight + 18;
  const unknownColor = "var(--sc-chart-grid)";
  const bandColor = "var(--sc-chart-label)";

  const getX = (time) => {
    const ratio = (time - timeline.minTime) / (timeline.maxTime - timeline.minTime || 1);
    return padding.left + ratio * chartWidth;
  };

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full">
      <rect x="0" y="0" width={width} height={height} fill="white" rx="18" />

      {segments.map((segment, index) => {
        const xStart = getX(segment.start);
        const xEnd = getX(segment.end);
        const segWidth = Math.max(2, xEnd - xStart);
        const fill =
          segment.team === "teamA"
            ? SERIES_COLORS.teamA
            : segment.team === "teamB"
              ? SERIES_COLORS.teamB
              : segment.team === "band"
                ? bandColor
                : unknownColor;
        return (
          <g key={`${segment.team || "unknown"}-${segment.start}-${index}`}>
            <rect
              x={xStart}
              y={bandY}
              width={segWidth}
              height={bandHeight}
              fill={fill}
              opacity="0.75"
              rx="0"
            />
          </g>
        );
      })}

      {scoreMarkers.map((score, index) => {
        const x = getX(score.time);
        const y = bandY + bandHeight + 3;
        return (
          <path
            key={`${score.team || "score"}-${score.time}-${index}`}
            d={`M${x - 3.25},${y + 5} L${x},${y} L${x + 3.25},${y + 5}`}
            fill="none"
            stroke="var(--sc-chart-ink)"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      })}

      {timeTicks.map((tick) => {
        const x = getX(tick.value);
        return (
          <g key={tick.value}>
            <text fontSize="11" fill="var(--sc-chart-label)" textAnchor="middle" dominantBaseline="middle" x={x} y={tickY + 4}>
              {tick.label}
            </text>
            <line x1={x} x2={x} y1={tickY} y2={tickY + 6} stroke="var(--sc-chart-muted)" strokeWidth="1" />
          </g>
        );
      })}

      <text x={width / 2} y={height - 10} textAnchor="middle" fontSize="12" fill="var(--sc-chart-label)">
        Minutes
      </text>
    </svg>
  );
}

// Top connections: neighbouring rows with the same assister are collated into
// one group, drawn as the name, one line leaving it, and a rounded branch with
// an arrowhead to each scorer. Names wrap, so the branches are drawn from the
// measured centre of each scorer row.
const CONNECTOR_ROW_HEIGHT = 28;
const CONNECTOR_WIDTH = 52;

function groupConnections(connections) {
  const groups = [];
  connections.forEach((row, index) => {
    const last = groups[groups.length - 1];
    if (last && last.assist === row.assist) {
      last.rows.push(row);
    } else {
      groups.push({ key: `${row.assist}-${index}`, assist: row.assist, rows: [row] });
    }
  });
  return groups;
}

function ConnectionGroup({ group }) {
  const columnRef = useRef(null);
  // Until measured, rows are assumed to be one line high.
  const [layout, setLayout] = useState(null);
  useLayoutEffect(() => {
    const column = columnRef.current;
    if (!column || typeof ResizeObserver === "undefined") return undefined;
    // The observer reports once on start and again whenever a name rewraps.
    const observer = new ResizeObserver(() => {
      const rows = Array.from(column.children);
      setLayout({
        height: column.offsetHeight,
        ys: rows.map((row) => row.offsetTop + row.offsetHeight / 2),
      });
    });
    observer.observe(column);
    return () => observer.disconnect();
  }, [group.rows.length]);
  const height = layout?.height ?? group.rows.length * CONNECTOR_ROW_HEIGHT;
  const ys =
    layout?.ys ?? group.rows.map((_, index) => CONNECTOR_ROW_HEIGHT * index + CONNECTOR_ROW_HEIGHT / 2);
  return (
    <div className="flex items-center">
      {/* The name sits against the line; names on either side take what space
          is left, so the arrows stay in the middle. */}
      <div className="min-w-0 flex-1 break-words pr-1.5 text-right leading-tight">
        <PlayerName label={group.assist} />
      </div>
      <ConnectorBranches height={height} ys={ys} />
      <div ref={columnRef} className="relative min-w-0 flex-1">
        {group.rows.map((row) => (
          <div
            key={row.scorer}
            className="flex items-center justify-between gap-2 py-1 leading-tight"
            style={{ minHeight: CONNECTOR_ROW_HEIGHT }}
          >
            <span className="min-w-0 break-words pl-1">
              <PlayerName label={row.scorer} />
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{row.count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ConnectorBranches({ height, ys }) {
  const mid = height / 2;
  // The line into the branch point is as long as the branches out of it.
  const startX = 2;
  const spineX = CONNECTOR_WIDTH / 2;
  const tipX = CONNECTOR_WIDTH - startX;
  const radius = 7;
  const branches = ys.map((y) => {
    const offset = y - mid;
    if (Math.abs(offset) < 0.5) return { y, d: `M${spineX} ${mid} H${tipX}` };
    const r = Math.min(radius, Math.abs(offset));
    const dir = Math.sign(offset);
    return {
      y,
      d: `M${spineX} ${mid} V${y - dir * r} Q${spineX} ${y} ${spineX + r} ${y} H${tipX}`,
    };
  });
  return (
    <svg
      width={CONNECTOR_WIDTH}
      height={height}
      viewBox={`0 0 ${CONNECTOR_WIDTH} ${height}`}
      className="shrink-0 self-center text-ink-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={`M${startX} ${mid} H${spineX}`} />
      {branches.map((branch, index) => (
        <g key={index}>
          <path d={branch.d} />
          <path d={`M${tipX - 5} ${branch.y - 5} L${tipX} ${branch.y} L${tipX - 5} ${branch.y + 5}`} />
        </g>
      ))}
    </svg>
  );
}

// "John Doe #7" with the number in a lighter shade, as on the other pages.
function PlayerName({ label }) {
  const match = /^(.*?)\s+(#\d+)$/.exec(label || "");
  if (!match) return label;
  return (
    <>
      {match[1]}{" "}
      <span className="text-xs font-semibold text-ink-muted">{match[2]}</span>
    </>
  );
}

function TeamOverviewCard({ stats, playerIdByLabel = null, eventId = null }) {
  const connections = stats?.connections || [];
  const production = stats?.production;
  const summaryStats = [
    { key: "holds", label: "Holds", value: production?.holds },
    { key: "clean", label: "Clean holds", value: production?.cleanHolds },
    { key: "turnovers", label: "Total turnovers", value: production?.totalTurnovers },
    { key: "breaks", label: "Breaks", value: production?.breaks },
    { key: "breakChances", label: "Break chances", value: production?.breakChances },
    { key: "blocks", label: "Blocks", value: production?.blocks },
  ];
  const formatStatValue = (value) => (Number.isFinite(value) ? value : value === 0 ? 0 : "--");

  // One row per player, as on the team page: goals, assists, blocks and
  // turnovers side by side, sorted by any column (total first).
  const [sortBy, setSortBy] = useState("total");
  const [sortDirection, setSortDirection] = useState("desc");
  const players = useMemo(() => {
    const byName = new Map();
    const add = (list, key) => {
      for (const row of list) {
        const entry = byName.get(row.player) || { player: row.player, goals: 0, assists: 0, blocks: 0, turnovers: 0 };
        entry[key] += row.count || 0;
        byName.set(row.player, entry);
      }
    };
    add(stats?.goals || [], "goals");
    add(stats?.assists || [], "assists");
    add(stats?.blocks || [], "blocks");
    add(stats?.turnovers || [], "turnovers");
    const callahanScorers = new Set((stats?.callahans || []).map((row) => row.player));
    const list = [...byName.values()].map((row) => ({
      ...row,
      total: row.goals + row.assists,
      callahan: callahanScorers.has(row.player),
    }));
    list.sort((a, b) => {
      const diff = sortDirection === "asc" ? a[sortBy] - b[sortBy] : b[sortBy] - a[sortBy];
      if (diff) return diff;
      // Tied on the chosen column: goals + assists, then name.
      if (a.total !== b.total) return b.total - a.total;
      return a.player.localeCompare(b.player);
    });
    return list;
  }, [stats, sortBy, sortDirection]);
  const toggleSort = (column) => {
    if (sortBy === column) {
      setSortDirection((dir) => (dir === "desc" ? "asc" : "desc"));
      return;
    }
    setSortBy(column);
    setSortDirection("desc");
  };
  const statHeaders = [
    { key: "total", label: "Tot", full: "Total" },
    { key: "goals", label: "G", full: "Goals" },
    { key: "assists", label: "A", full: "Assists" },
    { key: "blocks", label: "B", full: "Blocks" },
    { key: "turnovers", label: "TO", full: "Turnovers" },
  ];

  return (
    <div>
      {production && (
        <div className="mb-1.5 grid grid-cols-3 gap-1.5 text-center sm:mb-3 sm:gap-3 sm:[grid-template-columns:repeat(auto-fit,minmax(5rem,1fr))]">
          {summaryStats.map((item) => (
            <div
              key={item.key}
              className="rounded-xl border border-border bg-surface px-2 py-1.5 sm:py-3"
            >
              <p className="text-lg font-semibold leading-tight text-ink sm:text-xl sm:leading-normal">
                {formatStatValue(item.value)}
              </p>
              <p className="text-xs font-semibold uppercase leading-tight tracking-wide text-ink-muted sm:text-xs sm:leading-normal">
                {item.label}
              </p>
            </div>
          ))}
        </div>
      )}
      {/* Players and Top connections span the same width as the tiles above:
          one under the other, side by side from 1024px. */}
      <div className="grid items-start gap-4 sm:gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          {players.length ? (
            <table className="w-full text-left text-sm leading-tight text-ink sm:leading-normal">
              <thead>
                <tr className="bg-accent/15 text-xs font-semibold uppercase tracking-wide text-ink">
                  <th className="py-0.5 pl-2 pr-1.5 text-center" aria-label="Rank">#</th>
                  <th className="py-0.5 pr-2">Player</th>
                  {statHeaders.map((col) => (
                    <th key={col.key} className="px-1.5 py-0.5 text-center sm:px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort(col.key)}
                        title={col.full}
                        className="inline-flex items-center gap-px text-xs font-semibold uppercase tracking-wide text-ink"
                      >
                        {col.label}
                        {sortBy === col.key ? <span>{sortDirection === "asc" ? "↑" : "↓"}</span> : null}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {players.map((row, index) => (
                  <tr key={row.player} className="border-t border-border text-sm [&>td]:py-1.5 sm:[&>td]:py-2">
                    <td className="pl-2 pr-1.5 text-center text-xs text-ink-muted">{index + 1}</td>
                    <td className="pr-2">
                      {playerIdByLabel?.get(row.player) ? (
                        <Link
                          to={playerPath(playerIdByLabel.get(row.player), { eventId })}
                          className="sc-theme-link"
                        >
                          <PlayerName label={row.player} />
                        </Link>
                      ) : (
                        <PlayerName label={row.player} />
                      )}
                      {row.callahan ? (
                        <span className="ml-1 text-gold-from" role="img" aria-label="Callahan" title="Callahan">
                          ★
                        </span>
                      ) : null}
                    </td>
                    <td className="px-1.5 text-center font-semibold tabular-nums sm:px-2">{row.total}</td>
                    <td className="px-1.5 text-center tabular-nums sm:px-2">{row.goals}</td>
                    <td className="px-1.5 text-center tabular-nums sm:px-2">{row.assists}</td>
                    <td className="px-1.5 text-center tabular-nums sm:px-2">{row.blocks}</td>
                    <td className="px-1.5 text-center tabular-nums sm:px-2">{row.turnovers}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-1 text-xs text-ink-muted">No player stats recorded.</p>
          )}
          {players.some((row) => row.callahan) ? (
            <p className="pt-1.5 text-xs text-ink">
              <span className="text-gold-from" aria-hidden="true">★</span> Scored a Callahan.
            </p>
          ) : null}
        </div>
        <div className="min-w-0">
        <p className="bg-accent/15 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-ink">Top connections</p>
        {connections.length ? (
          <div className="mt-0.5 text-sm text-ink sm:mt-1.5">
            <div className="flex items-center text-xs uppercase tracking-wide text-ink-muted">
              <span className="min-w-0 flex-1 py-0.5 pr-1.5 text-right">Assist</span>
              <span className="shrink-0" style={{ width: CONNECTOR_WIDTH }} aria-hidden="true" />
              <span className="flex min-w-0 flex-1 justify-between gap-2 py-0.5 pl-1">
                <span>Scorer</span>
                <span title="Count" aria-label="Count">#</span>
              </span>
            </div>
            <div className="space-y-1.5 sm:space-y-2">
              {groupConnections(connections).map((group) => (
                <ConnectionGroup key={group.key} group={group} />
              ))}
            </div>
          </div>
        ) : (
          <p className="mt-1 text-xs text-ink-muted sm:mt-1.5">No assisted goals recorded.</p>
        )}
        </div>
      </div>
    </div>
  );
}

function buildSpiritReport(scores, match) {
  if (!scores?.length || !match) return null;

  const byTeam = new Map();
  scores.forEach((row) => {
    if (!row?.rated_team_id) return;
    const list = byTeam.get(row.rated_team_id) || [];
    list.push(row);
    byTeam.set(row.rated_team_id, list);
  });

  const buildEntry = (teamId, teamName, tone) => {
    if (!teamId) return null;
    const rows = byTeam.get(teamId) || [];
    if (!rows.length) return null;
    const values = {};
    const notes = [];
    let total = 0;
    let totalCount = 0;

    rows.forEach((row) => {
      const note = typeof row?.comments === "string" ? row.comments.trim() : "";
      if (note) {
        notes.push(note);
      }
    });

    SPIRIT_DIMENSIONS.forEach((dim) => {
      let sum = 0;
      let count = 0;
      rows.forEach((row) => {
        // Number(null) is 0, which counted a missing category as a zero score.
        const raw = row?.[dim.key];
        const value = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
        if (Number.isFinite(value)) {
          sum += value;
          count += 1;
        }
      });
      if (count > 0) {
        const avg = sum / count;
        values[dim.key] = avg;
        total += avg;
        totalCount += 1;
      } else {
        values[dim.key] = null;
      }
    });

    const maxTotal = totalCount * SPIRIT_MAX_SCORE;
    const hasData = totalCount > 0;

    if (!hasData) return null;

    return {
      teamId,
      teamName,
      tone,
      values,
      total,
      maxTotal,
      totalCount,
      notes,
    };
  };

  const entries = [
    buildEntry(match?.team_a?.id, match?.team_a?.name || "Team A", "teamA"),
    buildEntry(match?.team_b?.id, match?.team_b?.name || "Team B", "teamB"),
  ].filter(Boolean);

  if (!entries.length) return null;

  return {
    entries,
    // Each chart is keyed by rated team: what that team RECEIVED from its opponent.
    totalLabel: "Score each team received from its opponent",
  };
}

const MVP_SHORT_LABELS = { male: "Male", female: "Female", spirit: "Spirit" };

function buildSpiritCards(spiritReport, match, mvpsByKey) {
  if (!match?.id) return [];
  const entryByTeam = new Map((spiritReport?.entries || []).map((entry) => [entry.teamId, entry]));
  return [
    { team: match.team_a, fallback: "Team A", tone: "teamA" },
    { team: match.team_b, fallback: "Team B", tone: "teamB" },
  ]
    .map(({ team, fallback, tone }) => {
      if (!team?.id) return null;
      const awards = mvpsByKey?.get(`${match.id}:${team.id}`) || {};
      const mvps = MVP_CATEGORY_ORDER.map((category) => awards[category]).filter((row) => row?.player);
      const spirit = entryByTeam.get(team.id) || null;
      if (!spirit && !mvps.length) return null;
      return { teamId: team.id, teamName: team.name || fallback, tone, spirit, mvps };
    })
    .filter(Boolean);
}

function SpiritRadarCard({ title, data, tone, mvps = [], eventId = null }) {
  const totalLabel =
    Number.isFinite(data?.total) && Number.isFinite(data?.maxTotal)
      ? Math.round(data.total).toString()
      : "--";

  return (
    <div className="rounded-2xl bg-white p-0">
      <div className="mt-0">
        {data ? (
          <SpiritRadarChart values={data.values} tone={tone} title={title} totalLabel={totalLabel} />
        ) : (
          <p className="px-1 pt-2 text-base font-semibold text-slate-800">{title}</p>
        )}
        {data?.notes?.length ? (
          <div className="mt-2 border-t border-slate-200 px-1 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Notes</p>
            <div className="mt-2 space-y-2 text-sm text-slate-800">
              {data.notes.map((note, index) => (
                <p key={`${title}-note-${index}`} className="leading-relaxed">
                  {note}
                </p>
              ))}
            </div>
          </div>
        ) : null}
        {mvps.length ? (
          <div className="mt-2 border-t border-slate-200 px-1 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">MVPs</p>
            <div className="mt-2 space-y-1 text-sm text-slate-800">
              {mvps.map((row) => (
                <p key={row.category}>
                  {/* The heading says MVPs, so only the category is named; the
                      single per-team MVP needs no label at all. */}
                  {MVP_SHORT_LABELS[row.category] ? (
                    <span className="text-slate-500">{MVP_SHORT_LABELS[row.category]}: </span>
                  ) : null}
                  <Link to={playerPath(row.player.id, { eventId })} className="sc-link-underlined">
                    {formatPlayerLabel(row.player)}
                  </Link>
                </p>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PointLogTable({ rows }) {
  if (!rows.length) {
    return (
      <div className="sc-card-muted p-5 text-center text-sm text-ink-muted">No match events recorded yet.</div>
    );
  }
  const getEventSymbol = (row) => {
    const description = (row.description || "").toLowerCase();
    if (row.eventTypeId === 11) return "♻️";
    if (description.includes("block")) return "🛡️";
    if (description.includes("turnover")) return "🗑️";
    if (description.includes("match start")) return "▶️";
    if (description.includes("match end")) return "🏁";
    if (description.includes("timeout")) return "⏸️";
    if (description.includes("halftime")) return "⏱️";
    if (description.includes("stoppage")) return "⛔";
    if (row.variant === "callahan") return "+1 🤩";
    if (
      row.variant === "goalA" ||
      row.variant === "goalB" ||
      row.variant === "callahan" ||
      description.includes("score")
    ) {
      return "+1";
    }
    return "•";
  };
  return (
    <div className="w-full overflow-x-auto px-0 sm:mx-0 sm:px-0">
      <table className="w-full table-auto text-left text-xs sm:text-sm text-black">
        <thead className="text-white">
          <tr className="uppercase tracking-wide text-xs">
            <th className="px-1 py-0.5 sm:px-2 sm:py-1.5">Time</th>
            <th className="px-1 py-0.5 text-center sm:px-2 sm:py-1.5">Event</th>
            <th className="px-1 py-0.5 sm:px-2 sm:py-1.5">Team</th>
            <th className="px-1 py-0.5 text-center sm:px-2 sm:py-1.5">Assist → Score</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            // Rows with a dark background (stoppage red, halftime/match-start
            // green) need light text; the lighter fills read fine in black.
            const isDarkRow = row.variant === "stoppage" || row.variant === "halftime";
            // Turnover/block rows sit on a light fill and must stay black even
            // if the dark-row logic above ever expands to cover more variants.
            const isTurnoverRow = row.variant?.startsWith("turnover");
            const rowTextClass = isDarkRow && !isTurnoverRow ? "text-white" : "text-black";
            const metaTextClass = isDarkRow && !isTurnoverRow
              ? "text-white/80"
              : isTurnoverRow
                ? "text-black"
                : "text-ink-muted";
            // The Halftime row itself (not match start/end, which also carry
            // the "halftime" variant for colouring) is a match divider, so give
            // it double the vertical padding to stand out from the flow.
            const isHalftimeBreakRow = row.description === "Halftime";
            const rowPaddingClass = isHalftimeBreakRow ? "py-1 sm:py-3" : "py-0.5 sm:py-1.5";
            return (
            <tr
              key={`${row.index}-${row.timestamp}`}
              className={`border-b border-border last:border-none ${
                row.variant === "timeout"
                  ? "bg-ev-timeout"
                : row.variant === "stoppage"
                  ? "bg-ev-stoppage"
                : row.variant === "halftime"
                  ? "bg-ev-halftime"
                : row.variant === "callahan"
                  ? "bg-ev-callahan"
                : row.variant === "goalA"
                  ? "bg-ev-goal-a"
                : row.variant === "goalB"
                  ? "bg-ev-goal-b"
                : row.variant === "turnoverA" || row.variant === "turnoverB"
                  ? "bg-ev-turnover"
                  : ""
              }`}
            >
              <td className={`px-1 sm:px-2 whitespace-nowrap ${rowPaddingClass} ${rowTextClass}`}>{row.formattedTime}
                {row.gap && row.gap !== "-" && row.gap !== "0:00" ? (
                  <div className={`font-mono text-xs ${rowTextClass}`}>(+{row.gap})</div>
                ) : null}
              </td>
              <td className={`px-1 sm:px-2 text-center text-base ${rowPaddingClass}`}>
                <span aria-label={row.description || "Event"} title={row.description || "Event"}>
                  {getEventSymbol(row)}
                </span>
              </td>
              <td className={`px-1 sm:px-2 font-semibold ${rowPaddingClass} ${rowTextClass}`}>{row.teamLabel}</td>
              <td className={`px-1 sm:px-2 text-center ${rowPaddingClass}`}>
                {row.description === "Timeout" ||
                row.description === "Halftime" ||
                row.description === "Match start" ||
                row.description === "Match end" ||
                row.description === "Stoppage" ||
                row.variant?.startsWith("turnover") ? (
                  <div className={`text-center text-xs font-semibold sm:text-sm ${rowTextClass}`}>
                    {!row.variant?.startsWith("turnover") && <div>{row.description}</div>}
                    {row.metaDetails && (
                      <p className={`text-xs font-normal sm:text-xs ${metaTextClass}`}>
                        {row.metaDetails}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="grid auto-rows-min items-center gap-0.5 leading-tight sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-1.5 sm:leading-normal">
                    <span className={`text-xs leading-tight sm:text-sm sm:leading-normal sm:text-right ${rowTextClass}`}>{row.assist || "-"}</span>
                    <svg
                      viewBox="0 0 24 24"
                      className={`h-4 w-4 shrink-0 justify-self-center rotate-90 sm:h-5 sm:w-5 sm:rotate-0 ${rowTextClass}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="square"
                      strokeLinejoin="miter"
                      aria-hidden="true"
                    >
                      <path d="M4 12h14M13 6l6 6-6 6" />
                    </svg>
                    <span className={`font-semibold leading-tight sm:leading-normal sm:text-left ${rowTextClass}`}>{row.scorer || "-"}</span>
                  </div>
                )}
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function deriveMatchInsights(match, logs) {
  if (!match) return null;
  const teamAId = match.team_a?.id || null;
  const teamBId = match.team_b?.id || null;
  const teamAName = match.team_a?.name || "Team A";
  const teamBName = match.team_b?.name || "Team B";
  const teamAShort = match.team_a?.short_name || teamAName;
  const teamBShort = match.team_b?.short_name || teamBName;
  const createStats = () => ({
    goalCounts: new Map(),
    callahanCounts: new Map(),
    assistCounts: new Map(),
    turnoverCounts: new Map(),
    blockCounts: new Map(),
    connectionCounts: new Map(),
  });
  const teamStats = {
    teamA: createStats(),
    teamB: createStats(),
  };
  const createProductionTotals = () => ({
    holds: 0,
    cleanHolds: 0,
    breaks: 0,
    breakChances: 0,
    totalTurnovers: 0,
    blocks: 0,
  });
  const teamProduction = {
    teamA: createProductionTotals(),
    teamB: createProductionTotals(),
  };
  const incrementCount = (map, name) => {
    const normalized = typeof name === "string" ? name.trim() : "";
    if (!normalized) return;
    map.set(normalized, (map.get(normalized) || 0) + 1);
  };
  const recordConnection = (stats, assist, scorer) => {
    const cleanedAssist = typeof assist === "string" ? assist.trim() : "";
    const cleanedScorer = typeof scorer === "string" ? scorer.trim() : "";
    if (!cleanedAssist || !cleanedScorer) return;
    const key = `${cleanedAssist}:::${cleanedScorer}`;
    stats.connectionCounts.set(key, (stats.connectionCounts.get(key) || 0) + 1);
  };
  const toTeamKey = (teamId) => {
    if (!teamId) return null;
    if (teamId === teamAId) return "teamA";
    if (teamId === teamBId) return "teamB";
    return null;
  };
  const getOppositeTeam = (teamKey) => {
    if (teamKey === "teamA") return "teamB";
    if (teamKey === "teamB") return "teamA";
    return null;
  };
  const inferInitialOffense = () => {
    if (match.starting_team_id === teamAId) return "teamB";
    if (match.starting_team_id === teamBId) return "teamA";
    return "teamA";
  };
  const normalizeTeamKey = (teamKey) => (teamKey === "teamA" || teamKey === "teamB" ? teamKey : null);
  const fallbackOffense = normalizeTeamKey(inferInitialOffense()) || "teamA";
  let pointStartingOffense = fallbackOffense;
  let pointStartingDefense = getOppositeTeam(pointStartingOffense);
  let currentPossession = pointStartingOffense;
  let pointTurnovers = 0;
  const resetPointState = (nextOffense) => {
    const normalized = normalizeTeamKey(nextOffense) || fallbackOffense;
    pointStartingOffense = normalized;
    pointStartingDefense = getOppositeTeam(normalized);
    currentPossession = pointStartingOffense;
    pointTurnovers = 0;
  };
  resetPointState(fallbackOffense);

  let scoreA = 0;
  let scoreB = 0;
  const snapshots = [];
  const scoringPoints = [];
  const turnovers = [];
  const timestamps = [];
  const pendingBands = {
    timeout: null,
    stoppage: null,
    halftime: null,
  };
  const bands = [];
  const logRows = [];
  let matchStartLogged = false;
  let previousTime = null;
  let pointIndex = 1;
  const halftimeEvents = [];

  const toClockMs = (value) => {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.getTime();
  };

  let timelineStart = toClockMs(match.start_time);
  let timelineEnd = null;
  let matchStartEventTime = null;
  let matchEndEventTime = null;

  const pushSnapshot = (time) => {
    if (!Number.isFinite(time)) return;
    timestamps.push(time);
    snapshots.push({ time, scoreA, scoreB });
  };

  // The scheduled start time is not added as a 0-0 point: a match started
  // early, with a score before its scheduled time, then dipped back to 0 at
  // that time. The axis start below adds the one 0-0 point the line needs.

  for (const log of logs) {
    const code = log.event?.code;
    const typeId = Number(log.event_type_id) || null;
    const timestamp = toClockMs(log.created_at);
    if (!Number.isFinite(timestamp)) {
      continue;
    }

    const formattedTime = formatTimeLabel(timestamp, true);
    const gap = previousTime ? formatGap(timestamp - previousTime) : "0:00";

    const isMatchStart =
      code === MATCH_LOG_EVENT_CODES.MATCH_START || typeId === MATCH_EVENT_ID_HINTS.MATCH_START;
    const isMatchEnd =
      code === MATCH_LOG_EVENT_CODES.MATCH_END || typeId === MATCH_EVENT_ID_HINTS.MATCH_END;

    if (isMatchStart) {
      const allowStartEvent =
        !matchStartEventTime || timestamp <= matchStartEventTime + 60 * 1000;
      if (allowStartEvent) {
        if (!matchStartEventTime || timestamp < matchStartEventTime) {
          matchStartEventTime = timestamp;
        }
        timelineStart = matchStartEventTime;
        snapshots.unshift({ time: matchStartEventTime, scoreA: 0, scoreB: 0 });
        timestamps.push(matchStartEventTime);
        if (!matchStartLogged) {
          const pullingTeamId = match.starting_team_id || log.team_id || null;
          // Pulling means giving the disc away, so the puller's opponent starts
          // on offence. Attribute the row to the receiving team, since that is
          // who actually has the disc once play begins.
          const receivingTeamKey = getOppositeTeam(toTeamKey(pullingTeamId));
          const receivingTeamLabel =
            receivingTeamKey === "teamA"
              ? teamAName
              : receivingTeamKey === "teamB"
                ? teamBName
                : null;
          const receivingTeamShort =
            receivingTeamKey === "teamA"
              ? teamAShort
              : receivingTeamKey === "teamB"
                ? teamBShort
                : "Unassigned";
          logRows.unshift({
            label: "Start",
            index: 0,
            timestamp,
            formattedTime,
            eventTypeId: typeId,
            teamLabel: receivingTeamShort,
            scorer: "-",
            assist: "-",
            description: "Match start",
            metaDetails: receivingTeamLabel ? `${receivingTeamLabel} receives` : null,
            gap: "-",
            variant: "halftime",
          });
          matchStartLogged = true;
        }
        previousTime = matchStartEventTime;
      }
      continue;
    }
    if (isMatchEnd) {
      if (!matchEndEventTime || timestamp > matchEndEventTime) {
        matchEndEventTime = timestamp;
      }
      const lastEventTime =
        previousTime ??
        snapshots[snapshots.length - 1]?.time ??
        timelineStart ??
        timestamp;
      if (Number.isFinite(lastEventTime)) {
        timelineEnd = lastEventTime;
      }
      logRows.push({
        label: "End",
        index: 0,
        timestamp,
        formattedTime,
        eventTypeId: typeId,
        teamLabel: "-",
        scorer: "-",
        assist: "-",
        description: "Match end",
        gap: "-",
        variant: "halftime",
      });
      previousTime = timestamp;
      continue;
    }

    if (code === MATCH_LOG_EVENT_CODES.SCORE || code === MATCH_LOG_EVENT_CODES.CALAHAN) {
      const teamLabel = log.team_id === teamAId ? teamAShort : teamBShort;
      const teamKey = toTeamKey(log.team_id);
      if (teamKey) {
        if (teamKey === pointStartingOffense) {
          teamProduction[teamKey].holds += 1;
          if (pointTurnovers === 0) {
            teamProduction[teamKey].cleanHolds += 1;
          }
        } else if (teamKey === pointStartingDefense) {
          teamProduction[teamKey].breaks += 1;
        }
      }
      if (log.team_id === teamAId) {
        scoreA += 1;
        scoringPoints.push({ team: "teamA", time: timestamp, score: scoreA });
      } else if (log.team_id === teamBId) {
        scoreB += 1;
        scoringPoints.push({ team: "teamB", time: timestamp, score: scoreB });
      }
      const scorerName = log.actor?.name ?? log.scorer_name ?? "N/A";
      let assistName = log.secondary_actor?.name ?? log.assist_name ?? "";
      pushSnapshot(timestamp);
      logRows.push({
        label: pointIndex.toString(),
        index: pointIndex,
        timestamp,
        formattedTime,
        eventTypeId: typeId,
        teamLabel,
        scorer: scorerName,
        assist: assistName,
        description: code === MATCH_LOG_EVENT_CODES.CALAHAN ? "Callahan goal" : "Scored",
        gap,
        variant:
          code === MATCH_LOG_EVENT_CODES.CALAHAN
            ? "callahan"
            : log.team_id === teamAId
              ? "goalA"
              : "goalB",
      });
      if (teamKey) {
        const stats = teamStats[teamKey];
        incrementCount(stats.goalCounts, scorerName);
        if (code === MATCH_LOG_EVENT_CODES.CALAHAN) incrementCount(stats.callahanCounts, scorerName);
        if (assistName && assistName !== "Callahan") {
          incrementCount(stats.assistCounts, assistName);
          recordConnection(stats, assistName, scorerName);
        }
      }
      const nextOffense = teamKey
        ? getOppositeTeam(teamKey)
        : getOppositeTeam(pointStartingOffense);
      resetPointState(nextOffense);
      previousTime = timestamp;
      pointIndex += 1;
      continue;
    }

    const eventCodeLower = (code || "").toLowerCase();

    if (eventCodeLower === MATCH_LOG_EVENT_CODES.TURNOVER || eventCodeLower === "block") {
      const eventLabel = (log.event?.description || "").trim();
      const actorName = log.actor?.name ?? log.scorer_name ?? "";
      const normalizedLabel = eventLabel.toLowerCase();
      const isBlockEvent = eventCodeLower === "block" || normalizedLabel.includes("block");
      const reportedTeamKey = toTeamKey(log.team_id);
      const previouslyHoldingTeam = currentPossession;
      // The log row is the record: a turnover is stamped with the thrower's
      // team, a block with the defender's. Show and count exactly that, never a
      // team re-worked from the possession story (an entry left out by
      // accident would make the story wrong). Possession is only a fallback
      // for a row with no team.
      let gainingTeamKey;
      let losingTeamKey;
      if (reportedTeamKey) {
        gainingTeamKey = isBlockEvent ? reportedTeamKey : getOppositeTeam(reportedTeamKey);
        losingTeamKey = isBlockEvent ? getOppositeTeam(reportedTeamKey) : reportedTeamKey;
      } else {
        losingTeamKey = previouslyHoldingTeam || null;
        gainingTeamKey = losingTeamKey ? getOppositeTeam(losingTeamKey) : null;
      }
      if (losingTeamKey) {
        teamProduction[losingTeamKey].totalTurnovers += 1;
      }
      pointTurnovers += 1;
      if (pointStartingDefense && gainingTeamKey === pointStartingDefense) {
        teamProduction[pointStartingDefense].breakChances += 1;
      }
      if (gainingTeamKey) {
        currentPossession = gainingTeamKey;
      }

      const creditedTeamKey = isBlockEvent ? gainingTeamKey : losingTeamKey;
      if (creditedTeamKey) {
        const creditedStats = teamStats[creditedTeamKey];
        const creditedMap = isBlockEvent ? creditedStats?.blockCounts : creditedStats?.turnoverCounts;
        if (creditedMap && actorName) {
          incrementCount(creditedMap, actorName);
        }
      }
      if (isBlockEvent && gainingTeamKey) {
        teamProduction[gainingTeamKey].blocks += 1;
      }

      const gainingTeamLabel =
        gainingTeamKey === "teamA" ? teamAName : gainingTeamKey === "teamB" ? teamBName : "-";
      const losingTeamLabel =
        losingTeamKey === "teamA" ? teamAName : losingTeamKey === "teamB" ? teamBName : "-";
      const variant =
        gainingTeamKey === "teamA" ? "turnoverA" : gainingTeamKey === "teamB" ? "turnoverB" : "turnover";

      turnovers.push({
        time: timestamp,
        team: gainingTeamKey,
        source: isBlockEvent ? "block" : "turnover",
      });

      // Attribute the event to the side that caused it rather than narrating who
      // now holds the disc. For a block that is the gaining team; for a plain
      // turnover the actor is the thrower who turfed it (see the possession
      // replay in modularScoreKeeperData.js), so name their team as the cause.
      const causingTeamLabel = isBlockEvent ? gainingTeamLabel : losingTeamLabel;
      const metaDetails = actorName
        ? isBlockEvent
          ? `Blocked by ${actorName}`
          : `Turnover by ${actorName}`
        : isBlockEvent
          ? `Block by ${causingTeamLabel || "Team"}`
          : `${causingTeamLabel || "Team"} caused a turnover`;

      // The Team column names the side responsible for the event, matching
      // metaDetails: the blocking team on a block, the team that gave the disc
      // away on a turnover. The colour variant still tracks who gains it.
      const causingTeamKey = isBlockEvent ? gainingTeamKey : losingTeamKey;
      logRows.push({
        label: "TO",
        index: pointIndex,
        timestamp,
        formattedTime,
        eventTypeId: typeId,
        teamLabel:
          causingTeamKey === "teamA"
            ? teamAShort
            : causingTeamKey === "teamB"
              ? teamBShort
              : "-",
        scorer: "-",
        assist: "-",
        description: eventLabel || (isBlockEvent ? "Block" : "Turnover"),
        metaDetails,
        gap,
        variant,
      });
      previousTime = timestamp;
      continue;
    }

    if (code === MATCH_LOG_EVENT_CODES.TIMEOUT_START) {
      const timeoutTeamKey = toTeamKey(log.team_id);
      pendingBands.timeout = { start: timestamp, team: timeoutTeamKey };
      pushSnapshot(timestamp);
      logRows.push({
        label: "TO",
        index: pointIndex,
        timestamp,
        formattedTime,
        eventTypeId: typeId,
        teamLabel: log.team_id === teamAId ? teamAShort : teamBShort,
        scorer: "-",
        assist: "-",
        description: "Timeout",
        gap,
        variant: "timeout",
      });
      previousTime = timestamp;
      continue;
    }
    if (code === MATCH_LOG_EVENT_CODES.TIMEOUT_END && pendingBands.timeout) {
      bands.push({
        type: "timeout",
        start: pendingBands.timeout.start,
        end: timestamp,
        team: pendingBands.timeout.team,
      });
      pendingBands.timeout = null;
      pushSnapshot(timestamp);
      previousTime = timestamp;
      continue;
    }
    if (code === MATCH_LOG_EVENT_CODES.STOPPAGE_START) {
      pendingBands.stoppage = timestamp;
      pushSnapshot(timestamp);
      logRows.push({
        label: "ST",
        index: pointIndex,
        timestamp,
        formattedTime,
        eventTypeId: typeId,
        teamLabel: "-",
        scorer: "-",
        assist: "-",
        description: "Stoppage",
        gap,
        variant: "stoppage",
      });
      previousTime = timestamp;
      continue;
    }
    if (code === MATCH_LOG_EVENT_CODES.STOPPAGE_END && pendingBands.stoppage) {
      bands.push({ type: "stoppage", start: pendingBands.stoppage, end: timestamp });
      pendingBands.stoppage = null;
      pushSnapshot(timestamp);
      previousTime = timestamp;
      continue;
    }
    if (code === MATCH_LOG_EVENT_CODES.HALFTIME_START) {
      // Possession resets at halftime: the pull flips, so the team that pulled
      // to open the match receives to open the second half (as the console's
      // derivePossession). Without this the first second-half turnover was
      // credited to the wrong team.
      resetPointState(getOppositeTeam(fallbackOffense));
      pendingBands.halftime = timestamp;
      const halftimeReason = scoringPoints.some((point) => point.time === timestamp)
        ? "point"
        : "time";
      halftimeEvents.push({ time: timestamp, reason: halftimeReason });
      pushSnapshot(timestamp);
      logRows.push({
        label: "HT",
        index: pointIndex,
        timestamp,
        formattedTime,
        eventTypeId: typeId,
        teamLabel: "-",
        scorer: "-",
        assist: "-",
        description: "Halftime",
        gap,
        variant: "halftime",
      });
      previousTime = timestamp;
      continue;
    }
    if (code === MATCH_LOG_EVENT_CODES.HALFTIME_END && pendingBands.halftime) {
      bands.push({ type: "halftime", start: pendingBands.halftime, end: timestamp });
      pendingBands.halftime = null;
      pushSnapshot(timestamp);
      previousTime = timestamp;
      continue;
    }
  }

  // A break still running has no end yet, so it is drawn at half its
  // standard length; once it ends it takes its real length.
  const standardBreakMs = getStandardBreakMs(match?.event?.rules);
  Object.entries(pendingBands).forEach(([type, pending]) => {
    if (!pending) return;
    const start = type === "timeout" ? pending.start : pending;
    const team = type === "timeout" ? pending.team : undefined;
    if (!start) return;
    bands.push({
      type,
      start,
      end: start + standardBreakMs[type] / 2,
      active: true,
      ...(team ? { team } : {}),
    });
  });

  const earliestLogged = timestamps.length > 0 ? Math.min(...timestamps) : null;
  const defaultStart = Number.isFinite(timelineStart)
    ? Number.isFinite(earliestLogged)
      ? Math.min(timelineStart, earliestLogged)
      : timelineStart
    : Number.isFinite(earliestLogged)
      ? earliestLogged
      : toClockMs(new Date().toISOString());

  let defaultEnd = Number.isFinite(timelineEnd)
    ? timelineEnd
    : timestamps.length > 0
      ? Math.max(...timestamps)
      : defaultStart + 5 * 60_000;

  if (defaultEnd <= defaultStart) {
    defaultEnd = defaultStart + 5 * 60_000;
  }

  const axisStart = Number.isFinite(matchStartEventTime) ? matchStartEventTime : defaultStart;
  let axisEnd = Number.isFinite(timelineEnd)
    ? timelineEnd
    : Number.isFinite(matchEndEventTime)
      ? matchEndEventTime
      : defaultEnd;
  if (!Number.isFinite(matchEndEventTime)) {
    // Extend a live match's axis to cover a break that is still running.
    bands.forEach((band) => {
      if (band.active && band.end > axisEnd) axisEnd = band.end;
    });
  }
  if (axisEnd <= axisStart) {
    axisEnd = axisStart + 5 * 60_000;
  }

  if (!snapshots.some((snap) => snap.time === axisStart)) {
    snapshots.unshift({ time: axisStart, scoreA: 0, scoreB: 0 });
    timestamps.push(axisStart);
  }
  if (!snapshots.some((snap) => snap.time === axisEnd)) {
    snapshots.push({ time: axisEnd, scoreA, scoreB });
    timestamps.push(axisEnd);
  }

  const boundedSnapshots = [...snapshots]
    .sort((a, b) => a.time - b.time)
    .filter((snap) => snap.time >= axisStart && snap.time <= axisEnd);

  const boundedScoringPoints = scoringPoints.filter(
    (point) => point.time >= axisStart && point.time <= axisEnd,
  );

  const boundedBands = bands
    .map((band) => {
      const start = Math.max(axisStart, band.start);
      const end = Math.min(axisEnd, band.end);
      if (!(Number.isFinite(start) && Number.isFinite(end))) {
        return null;
      }
      return start < end
        ? {
            ...band,
            start,
            end,
          }
        : null;
    })
    .filter(Boolean);

  const halftimeBand = boundedBands.find((band) => band.type === "halftime");
  const halftimeScoreSnapshot = halftimeBand
    ? [...boundedSnapshots].reverse().find((snap) => snap.time <= halftimeBand.start)
    : null;

  const timeline = {
    minTime: axisStart,
    maxTime: axisEnd,
    maxScore: Math.max(scoreA, scoreB),
    series: {
      teamA: boundedSnapshots.map((snap) => ({ time: snap.time, score: snap.scoreA })),
      teamB: boundedSnapshots.map((snap) => ({ time: snap.time, score: snap.scoreB })),
    },
    scoringPoints: boundedScoringPoints,
    bands: boundedBands,
    timeTicks: buildTimeTicks(axisStart, axisEnd, getTimeCapTick(match?.event?.rules, axisStart, boundedBands)),
    halftimeScore: halftimeScoreSnapshot
      ? { time: halftimeBand.start, scoreA: halftimeScoreSnapshot.scoreA, scoreB: halftimeScoreSnapshot.scoreB }
      : null,
    finalScore: { time: axisEnd, scoreA, scoreB },
  };

  const mapToSortedList = (map) =>
    Array.from(map.entries())
      .map(([player, count]) => ({ player, count }))
      .sort((a, b) => b.count - a.count || a.player.localeCompare(b.player));

  // Top connections: most links first. Ties go to the assister with the most
  // assists, which also puts their tied links side by side so the list can
  // collate them.
  const mapToConnections = (stats) =>
    Array.from(stats.connectionCounts.entries())
      .map(([key, count]) => {
        const [assist, scorer] = key.split(":::");
        return { assist, scorer, count };
      })
      .sort(
        (a, b) =>
          b.count - a.count ||
          (stats.assistCounts.get(b.assist) || 0) - (stats.assistCounts.get(a.assist) || 0) ||
          a.assist.localeCompare(b.assist) ||
          a.scorer.localeCompare(b.scorer),
      );

  const possessionTimeline = buildPossessionTimeline({
    turnovers,
    scoringPoints,
    axisStart,
    axisEnd,
    timeTicks: timeline.timeTicks,
    bands: boundedBands,
    startingTeamId: match.starting_team_id,
    teamAId,
    teamBId,
  });

  const matchInsights = buildMatchInsights({
    match,
    axisStart,
    axisEnd,
    scoringPoints,
    teamAName,
    teamBName,
    possessionTimeline,
    turnoverCount: turnovers.length,
    matchStartEventTime,
    halftimeEvents,
  });

  const summaries = {
    teamA: {
      goals: mapToSortedList(teamStats.teamA.goalCounts),
      callahans: mapToSortedList(teamStats.teamA.callahanCounts),
      assists: mapToSortedList(teamStats.teamA.assistCounts),
      turnovers: mapToSortedList(teamStats.teamA.turnoverCounts),
      blocks: mapToSortedList(teamStats.teamA.blockCounts),
      connections: mapToConnections(teamStats.teamA),
      production: { ...teamProduction.teamA },
    },
    teamB: {
      goals: mapToSortedList(teamStats.teamB.goalCounts),
      callahans: mapToSortedList(teamStats.teamB.callahanCounts),
      assists: mapToSortedList(teamStats.teamB.assistCounts),
      turnovers: mapToSortedList(teamStats.teamB.turnoverCounts),
      blocks: mapToSortedList(teamStats.teamB.blockCounts),
      connections: mapToConnections(teamStats.teamB),
      production: { ...teamProduction.teamB },
    },
  };

  return { timeline, possessionTimeline, logRows, summaries, insights: matchInsights };
}

function buildPossessionTimeline({
  turnovers,
  scoringPoints,
  axisStart,
  axisEnd,
  timeTicks,
  bands,
  startingTeamId,
  teamAId,
  teamBId,
}) {
  if (!Number.isFinite(axisStart) || !Number.isFinite(axisEnd) || axisEnd <= axisStart) {
    return null;
  }

  const scoreFlipTurnovers = (scoringPoints || [])
    .filter((point) => Number.isFinite(point.time))
    .map((point) => ({
      time: Math.min(Math.max(point.time, axisStart), axisEnd),
      team: point.team === "teamA" ? "teamB" : point.team === "teamB" ? "teamA" : null,
      source: "score",
    }))
    .filter((entry) => entry.team && entry.time >= axisStart && entry.time <= axisEnd);

  const normalizedTurnovers = (turnovers || [])
    .filter((entry) => Number.isFinite(entry.time))
    .map((entry) => ({
      ...entry,
      time: Math.min(Math.max(entry.time, axisStart), axisEnd),
      source: entry.source || "turnover",
    }))
    .filter((entry) => entry.time >= axisStart && entry.time <= axisEnd);

  const sortedTurnovers = [...normalizedTurnovers, ...scoreFlipTurnovers].sort(
    (a, b) => a.time - b.time,
  );

  const inferInitialTeam = () => {
    if (startingTeamId && startingTeamId === teamAId) return "teamB";
    if (startingTeamId && startingTeamId === teamBId) return "teamA";
    const firstTeam = sortedTurnovers[0]?.team;
    if (firstTeam === "teamA") return "teamB";
    if (firstTeam === "teamB") return "teamA";
    return null;
  };

  let currentTeam = inferInitialTeam();
  let cursor = axisStart;
  const segments = [];

  const pushSegment = (endTime, team) => {
    if (!Number.isFinite(endTime) || endTime <= cursor) return;
    segments.push({ start: cursor, end: endTime, team: team || null });
  };

  for (const turnover of sortedTurnovers) {
    pushSegment(turnover.time, currentTeam);
    currentTeam = turnover.team || null;
    cursor = turnover.time;
  }
  // Carry the last possession to the end of the axis, or the strip stopped at
  // the last score or turnover.
  pushSegment(axisEnd, currentTeam);

  const interruptionBands = (bands || []).filter(
    (band) => band.type === "timeout" || band.type === "stoppage" || band.type === "halftime",
  );

  const applyBands = (baseSegments) => {
    if (!interruptionBands.length) return baseSegments;
    const output = [];
    for (const segment of baseSegments) {
      let pending = [segment];
      for (const band of interruptionBands) {
        const next = [];
        for (const piece of pending) {
          if (band.end <= piece.start || band.start >= piece.end) {
            next.push(piece);
            continue;
          }
          if (band.start > piece.start) {
            next.push({ ...piece, end: band.start });
          }
          const bandStart = Math.max(piece.start, band.start);
          const bandEnd = Math.min(piece.end, band.end);
          if (bandEnd > bandStart) {
            next.push({ start: bandStart, end: bandEnd, team: "band" });
          }
          if (band.end < piece.end) {
            next.push({ ...piece, start: band.end });
          }
        }
        pending = next;
      }
      output.push(...pending.filter((p) => p.end > p.start));
    }
    return output;
  };

  const cleanedSegments = applyBands(segments);
  const scoreMarkers = (scoringPoints || [])
    .filter((point) => Number.isFinite(point.time))
    .map((point) => ({
      ...point,
      time: Math.min(Math.max(point.time, axisStart), axisEnd),
    }))
    .filter((point) => point.time >= axisStart && point.time <= axisEnd);

  return {
    minTime: axisStart,
    maxTime: axisEnd,
    segments: cleanedSegments,
    turnovers: sortedTurnovers,
    scores: scoreMarkers,
    timeTicks: timeTicks || buildTimeTicks(axisStart, axisEnd),
  };
}

// Minute labels every 5 minutes. Past the time cap they count overtime from
// the cap instead (+5, +10 ...), with the cap itself labelled in minutes.
// `cap` is { time, minutes }: the cap moment on this wall-clock axis.
function buildTimeTicks(start, end, cap = null) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return [];
  }
  const intervalMs = 5 * 60000;
  const durationMs = end - start;
  const minGapMs = durationMs * TICK_MIN_GAP_RATIO;
  const hasCap = cap && Number.isFinite(cap.time) && cap.time > start && cap.time < end;
  const regularEnd = hasCap ? cap.time : end;
  const ticks = [];

  for (let offset = 0; start + offset <= regularEnd; offset += intervalMs) {
    ticks.push({ value: start + offset, label: `${Math.round(offset / 60000)}'` });
  }

  // A tick too close to the next fixed label (e.g. 90' beside 91', or 95'
  // just before a cap at 96) would overlap it, so the fixed label replaces it.
  const pushFixed = (value, label) => {
    const lastTick = ticks[ticks.length - 1];
    if (lastTick && lastTick.value === value) {
      ticks[ticks.length - 1] = { value, label, fixed: true };
      return;
    }
    if (lastTick && !lastTick.fixed && ticks.length > 1 && value - lastTick.value < minGapMs) {
      ticks.pop();
    }
    const previous = ticks[ticks.length - 1];
    // The cap label outranks the end label when the two are too close.
    if (previous?.fixed && value - previous.value < minGapMs) return;
    ticks.push({ value, label, fixed: true });
  };

  if (hasCap) {
    pushFixed(cap.time, `${cap.minutes}'`);
    for (let offset = intervalMs; cap.time + offset <= end; offset += intervalMs) {
      const value = cap.time + offset;
      const lastTick = ticks[ticks.length - 1];
      if (lastTick && value - lastTick.value < minGapMs) continue;
      ticks.push({ value, label: `+${Math.round(offset / 60000)}` });
    }
    pushFixed(end, `+${Math.round((end - cap.time) / 60000)}`);
  } else {
    pushFixed(end, `${Math.round(durationMs / 60000)}'`);
  }

  return ticks.map(({ value, label }) => ({ value, label }));
}

// About 24 chart units at the chart's 806-unit plot width.
const TICK_MIN_GAP_RATIO = 0.03;

// The rules hold no stoppage length, so a running stoppage is drawn as
// 2 minutes: half of this 4-minute standard (user's choice, 2026-11-25).
const FALLBACK_STOPPAGE_MS = 4 * 60_000;

function parseEventRules(rawRules) {
  if (typeof rawRules !== "string") return rawRules || null;
  try {
    return JSON.parse(rawRules);
  } catch {
    return null;
  }
}

function getStandardBreakMs(rawRules) {
  const rules = parseEventRules(rawRules);
  const timeoutSeconds = Number(rules?.timeouts?.durationSeconds);
  const halftimeMinutes = Number(rules?.half?.halftimeBreakMinutes ?? rules?.half?.breakMinutes);
  return {
    timeout: (timeoutSeconds > 0 ? timeoutSeconds : 75) * 1000,
    halftime: (halftimeMinutes > 0 ? halftimeMinutes : 7) * 60_000,
    // The rules hold no standard stoppage length.
    stoppage: FALLBACK_STOPPAGE_MS,
  };
}

// The time cap runs on game time, which stoppages pause, so on this
// wall-clock axis it falls later by every stoppage that began before it.
// `game.hardCapMinutes` holds the time cap on old events.
function getTimeCapTick(rawRules, axisStart, bands) {
  const rules = parseEventRules(rawRules);
  const minutes = Number(rules?.game?.timeCapMinutes ?? rules?.game?.hardCapMinutes);
  if (!(minutes > 0) || !Number.isFinite(axisStart)) return null;
  let time = axisStart + minutes * 60_000;
  const stoppages = (bands || [])
    .filter((band) => band.type === "stoppage")
    .sort((a, b) => a.start - b.start);
  for (const band of stoppages) {
    if (band.start >= time) break;
    time += band.end - band.start;
  }
  return { time, minutes };
}

const MATCH_OPTION_STATUS_LABELS = {
  [MATCH_STATUS.LIVE]: "Live",
  [MATCH_STATUS.HALFTIME]: "Halftime",
  [MATCH_STATUS.COMPLETED]: "Final",
  [MATCH_STATUS.FINISHED]: "Final",
  [MATCH_STATUS.SCHEDULED]: "Scheduled",
  [MATCH_STATUS.INITIALIZED]: "Starting",
  [MATCH_STATUS.POSTPONED]: "Postponed",
  [MATCH_STATUS.CANCELED]: "Cancelled",
};

// "14 Oct 18:30 · Live · TeamA 6 – 5 TeamB". The score sits between the names
// once there is one worth showing (finished or under way); otherwise "vs".
// A finished match with a score drops its status and kick-off time: the score
// already says it is over, and only the day matters for finding it.
function formatMatchLabel(match) {
  const teamA = match.team_a?.short_name || match.team_a?.name || "TBC";
  const teamB = match.team_b?.short_name || match.team_b?.name || "TBC";
  const hasScore = Number.isFinite(match.score_a) && Number.isFinite(match.score_b);
  const concluded = isConcludedStatus(match.status);
  const showScore = (concluded || isInProgressStatus(match.status)) && hasScore;
  const fixture = showScore ? `${teamA} ${match.score_a} – ${match.score_b} ${teamB}` : `${teamA} vs ${teamB}`;
  if (concluded && showScore) {
    return [formatShortKickoff(match.start_time, { includeTime: false }), fixture].join(" · ");
  }
  const status = isForfeitStatus(match.status) ? "Forfeit" : MATCH_OPTION_STATUS_LABELS[(match.status || "").toLowerCase()];
  return [formatShortKickoff(match.start_time), status, fixture].filter(Boolean).join(" · ");
}

function formatShortKickoff(timestamp, { includeTime = true } = {}) {
  if (!timestamp) return "TBC";
  const date = new Date(timestamp);
  const day = date.toLocaleDateString([], { day: "numeric", month: "short" });
  if (!includeTime) return day;
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${day} ${time}`;
}

function formatFullDate(timestamp) {
  return new Date(timestamp).toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatKickoff(timestamp) {
  if (!timestamp) return "TBC";
  const date = new Date(timestamp);
  return date.toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatGap(diffMs) {
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "0:00";
  const minutes = Math.floor(diffMs / 60000);
  const seconds = Math.floor((diffMs % 60000) / 1000)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function formatTimeLabel(ms, includeSeconds = false) {
  if (!Number.isFinite(ms)) return "--:--";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
    hour12: false,
  });
}

function formatDurationLong(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "--";
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${String(hours).padStart(1, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatMatchDate(timestamp) {
  if (!timestamp) return "TBC";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "TBC";
  return date.toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function buildMatchInsights({
  match,
  axisStart,
  axisEnd,
  scoringPoints,
  teamAName,
  teamBName,
  possessionTimeline,
  turnoverCount,
  matchStartEventTime,
  halftimeEvents,
}) {
  if (!match) return null;
  const sortedPoints = [...scoringPoints].sort((a, b) => a.time - b.time);
  const firstPoint = sortedPoints[0]?.time ?? null;
  const lastPoint = sortedPoints[sortedPoints.length - 1]?.time ?? null;
  const duration = Number.isFinite(axisEnd) && Number.isFinite(axisStart) ? axisEnd - axisStart : null;
  const matchStartLabel = Number.isFinite(matchStartEventTime)
    ? formatTimeLabel(matchStartEventTime, true)
    : match.start_time
      ? new Date(match.start_time).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      : "--";

  const matchRows = [
    { label: "Match date", value: formatMatchDate(match.start_time) },
    { label: "Match start", value: matchStartLabel },
  ];

  if (Array.isArray(halftimeEvents) && halftimeEvents.length) {
    halftimeEvents.forEach((half, index) => {
      const elapsedMs =
        Number.isFinite(half.time) && Number.isFinite(matchStartEventTime)
          ? half.time - matchStartEventTime
          : null;
      const elapsedMinutes =
        Number.isFinite(elapsedMs) && elapsedMs >= 0 ? Math.round(elapsedMs / 60000) : null;
      const elapsedLabel = Number.isFinite(elapsedMinutes) ? `${elapsedMinutes} min` : "--";
      const label = halftimeEvents.length > 1 ? `Halftime ${index + 1}` : "Halftime";
      matchRows.push({
        label,
        value: elapsedLabel,
      });
    });
  }

  matchRows.push(
    { label: "First point", value: formatTimeLabel(firstPoint, true) },
    { label: "Last point", value: formatTimeLabel(lastPoint, true) },
    {
      label: "Match duration",
      value: (() => {
        const base = formatDurationLong(duration);
        const minutes = Number.isFinite(duration) ? Math.round(duration / 60000) : null;
        return Number.isFinite(minutes) ? `${base} (${minutes} min)` : base;
      })(),
    },
  );

  // Where the field is, then the field ("Coetzenburg, Field 2"), last. Left
  // out with no venue (a scrimmage has none).
  const fieldName =
    [match.venue?.location, match.venue?.name || match.venue?.city]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean)
      .join(", ") || null;
  if (fieldName) {
    const mapsUrl = buildVenueMapsUrl(match.venue);
    matchRows.push({
      label: "Field",
      value: mapsUrl ? (
        <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="sc-theme-link">
          {fieldName}
        </a>
      ) : (
        fieldName
      ),
    });
  }

  const averageTempo = (() => {
    if (sortedPoints.length < 2 || !Number.isFinite(firstPoint) || !Number.isFinite(lastPoint)) return null;
    return (lastPoint - firstPoint) / (sortedPoints.length - 1);
  })();

  const teamAverageGap = (teamKey) => {
    const times = sortedPoints.filter((point) => point.team === teamKey).map((point) => point.time);
    if (times.length < 2) return null;
    let total = 0;
    for (let i = 1; i < times.length; i += 1) {
      total += times[i] - times[i - 1];
    }
    return total / (times.length - 1);
  };

  const teamAGap = teamAverageGap("teamA");
  const teamBGap = teamAverageGap("teamB");

  const formatMsShort = (ms) => (Number.isFinite(ms) && ms > 0 ? formatGap(ms) : "--");
  const formatRatio = (value, decimals = 2) =>
    Number.isFinite(value) && value >= 0 ? value.toFixed(decimals) : "--";
  const formatPercent = (value, decimals = 1) =>
    Number.isFinite(value) && value >= 0 ? `${value.toFixed(decimals)}%` : "--";

  const possessionMetrics = (() => {
    if (!turnoverCount || turnoverCount <= 0) return null;
    const segments = possessionTimeline?.segments || [];
    if (!segments.length) return null;
    const totals = { teamA: { duration: 0, count: 0 }, teamB: { duration: 0, count: 0 } };
    segments.forEach((segment) => {
      if (segment.team === "teamA" || segment.team === "teamB") {
        const span = segment.end - segment.start;
        if (span > 0) {
          totals[segment.team].duration += span;
          totals[segment.team].count += 1;
        }
      }
    });
    const totalDuration = totals.teamA.duration + totals.teamB.duration;
    return {
      averages: {
        teamA: totals.teamA.count > 0 ? totals.teamA.duration / totals.teamA.count : null,
        teamB: totals.teamB.count > 0 ? totals.teamB.duration / totals.teamB.count : null,
      },
      shares: {
        teamA: totalDuration > 0 ? (totals.teamA.duration / totalDuration) * 100 : null,
        teamB: totalDuration > 0 ? (totals.teamB.duration / totalDuration) * 100 : null,
      },
    };
  })();

  const avgTurnsPerPoint = (() => {
    const points = sortedPoints.length;
    if (!points || !Number.isFinite(turnoverCount) || turnoverCount <= 0) return null;
    return turnoverCount / points;
  })();

  const tempoRows = [
    { label: "Avg time per point", value: averageTempo ? formatGap(averageTempo) : "--" },
    { label: `${teamAName} scoring gap`, value: teamAGap ? formatGap(teamAGap) : "--" },
    { label: `${teamBName} scoring gap`, value: teamBGap ? formatGap(teamBGap) : "--" },
  ];

  if (possessionMetrics?.averages) {
    tempoRows.push(
      {
        label: `${teamAName} avg possession`,
        value: formatMsShort(possessionMetrics.averages.teamA),
      },
      {
        label: `${teamBName} avg possession`,
        value: formatMsShort(possessionMetrics.averages.teamB),
      },
    );
  }

  if (possessionMetrics?.shares) {
    tempoRows.push(
      {
        label: `${teamAName} possession %`,
        value: formatPercent(possessionMetrics.shares.teamA),
      },
      {
        label: `${teamBName} possession %`,
        value: formatPercent(possessionMetrics.shares.teamB),
      },
    );
  }

  if (turnoverCount > 0 && Number.isFinite(avgTurnsPerPoint)) {
    tempoRows.push({ label: "Avg turns per point", value: formatRatio(avgTurnsPerPoint) });
  }

  return { match: matchRows, tempo: tempoRows };
}
