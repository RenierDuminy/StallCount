import { getEventsList } from "./leagueService";
import {
  getOpenMatches,
  getRecentFinalMatches,
  getRecentMatches,
  getRecentMatchesWithMedia,
} from "./matchService";
import { getRecentLiveEvents } from "./liveEventService";
import {
  getFinalSpiritScoreCount,
  getFirstEventYear,
  getMatchesPlayedCount,
  getPointsLoggedCount,
  getTableCount,
} from "./statsService";
import { getCachedQuery } from "../utils/queryCache";

export const HOME_HERO_SUMMARY_CACHE_TTL_MS = 15 * 1000;
export const HOME_BELOW_FOLD_SUMMARY_CACHE_TTL_MS = 60 * 1000;
export const HOME_STREAMING_SUMMARY_CACHE_TTL_MS = 30 * 1000;
export const HOME_FINALS_SUMMARY_CACHE_TTL_MS = 60 * 1000;
export const HOME_RECAP_CACHE_TTL_MS = 10 * 60 * 1000;

const DEFAULT_HOME_HERO_LIMITS = {
  openMatches: 12,
  liveEvents: 24,
};

const DEFAULT_HOME_BELOW_FOLD_LIMITS = {
  events: 16,
};

const DEFAULT_HOME_STREAMING_LIMITS = {
  recentMatches: 12,
  broadcastMatches: 5,
};

const DEFAULT_HOME_FINALS_LIMITS = {
  finalMatches: 16,
};

function normalizeLimit(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function normalizeHomeHeroLimits(limits = {}) {
  return {
    openMatches: normalizeLimit(limits.openMatches, DEFAULT_HOME_HERO_LIMITS.openMatches),
    liveEvents: normalizeLimit(limits.liveEvents, DEFAULT_HOME_HERO_LIMITS.liveEvents),
  };
}

function normalizeHomeBelowFoldLimits(limits = {}) {
  return {
    events: normalizeLimit(limits.events, DEFAULT_HOME_BELOW_FOLD_LIMITS.events),
  };
}

function normalizeHomeStreamingLimits(limits = {}) {
  return {
    recentMatches: normalizeLimit(limits.recentMatches, DEFAULT_HOME_STREAMING_LIMITS.recentMatches),
    broadcastMatches: normalizeLimit(limits.broadcastMatches, DEFAULT_HOME_STREAMING_LIMITS.broadcastMatches),
  };
}

function normalizeHomeFinalsLimits(limits = {}) {
  return {
    finalMatches: normalizeLimit(limits.finalMatches, DEFAULT_HOME_FINALS_LIMITS.finalMatches),
  };
}

function buildHomeHeroSummaryCacheKey(limits) {
  return [
    "home-summary:hero",
    `open=${limits.openMatches}`,
    `live=${limits.liveEvents}`,
  ].join(":");
}

function buildHomeBelowFoldSummaryCacheKey(limits) {
  return [
    "home-summary:below-fold",
    `events=${limits.events}`,
  ].join(":");
}

function buildHomeStreamingSummaryCacheKey(limits) {
  return [
    "home-summary:streaming",
    `recent=${limits.recentMatches}`,
    `broadcast=${limits.broadcastMatches}`,
  ].join(":");
}

function buildHomeFinalsSummaryCacheKey(limits) {
  return [
    "home-summary:finals",
    `final=${limits.finalMatches}`,
  ].join(":");
}

// The raw cache keys, so `useCachedQuery` can read and watch the same entries
// these functions write.
export function getHomeHeroSummaryKey(limits) {
  return buildHomeHeroSummaryCacheKey(normalizeHomeHeroLimits(limits));
}

export function getHomeBelowFoldSummaryKey(limits) {
  return buildHomeBelowFoldSummaryCacheKey(normalizeHomeBelowFoldLimits(limits));
}

export function getHomeStreamingSummaryKey(limits) {
  return buildHomeStreamingSummaryCacheKey(normalizeHomeStreamingLimits(limits));
}

export function getHomeFinalsSummaryKey(limits) {
  return buildHomeFinalsSummaryCacheKey(normalizeHomeFinalsLimits(limits));
}

// The shared, edge-cached copy of each summary (api/home-summary.js). Every
// visitor reads the same copy, so a crowd on the home page costs about one
// database read per section every 15-60 s instead of one per browser. Any
// failure (endpoint missing, 502, timeout, wrong shape) returns null and the
// caller reads Supabase directly as before, so the endpoint can never take the
// home page down. Skipped in `vite dev`, which has no /api routes, and when
// VITE_HOME_SUMMARY_EDGE is "off".
const EDGE_SUMMARY_TIMEOUT_MS = 5000;
const EDGE_SUMMARY_ENABLED =
  !import.meta.env.DEV && String(import.meta.env.VITE_HOME_SUMMARY_EDGE ?? "").toLowerCase() !== "off";

// The array each section must carry for its edge copy to be trusted.
const EDGE_SUMMARY_REQUIRED_FIELD = {
  hero: "openMatches",
  "below-fold": "events",
  streaming: "latestMatches",
  finals: "recentFinalMatches",
  recap: "divisions",
};

async function readEdgeSummary(section, limits) {
  if (!EDGE_SUMMARY_ENABLED || typeof fetch !== "function") return null;
  const params = new URLSearchParams({ section });
  Object.entries(limits).forEach(([name, value]) => params.set(name, String(value)));
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), EDGE_SUMMARY_TIMEOUT_MS) : null;
  try {
    const response = await fetch(`/api/home-summary?${params.toString()}`, {
      headers: { Accept: "application/json" },
      signal: controller?.signal,
    });
    if (!response.ok) return null;
    if (!(response.headers.get("content-type") || "").includes("application/json")) return null;
    const body = await response.json();
    if (!body || !Array.isArray(body[EDGE_SUMMARY_REQUIRED_FIELD[section]])) return null;
    return { ...body, failures: Array.isArray(body.failures) ? body.failures : [] };
  } catch (error) {
    console.warn(`[homeSummary] Shared ${section} summary unavailable; reading directly.`, error);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function toSettled(promise) {
  return promise
    .then((value) => ({ status: "fulfilled", value }))
    .catch((reason) => ({ status: "rejected", reason }));
}

function getFulfilledValue(result, fallback) {
  return result.status === "fulfilled" ? result.value : fallback;
}

// A summary whose essential read failed must not be cached: it would replace
// good data with an empty list, and a background refresh would now put that
// empty list on screen. Throwing leaves the previous entry in place.
function throwIfRejected(result) {
  if (result.status === "rejected") {
    throw result.reason instanceof Error ? result.reason : new Error(String(result.reason));
  }
}

function collectHomeSummaryFailures(results, labels) {
  return results
    .map((result, index) => {
      if (result.status === "fulfilled") return null;
      console.error(`[homeSummary] Failed to load ${labels[index]}:`, result.reason);
      return {
        key: labels[index],
        message: result.reason?.message || `Failed to load ${labels[index]}.`,
      };
    })
    .filter(Boolean);
}

export async function getHomeSummary(options = {}) {
  const heroSummary = await getHomeHeroSummary(options);
  const belowFoldSummary = await getHomeBelowFoldSummary(options);

  return {
    ...belowFoldSummary,
    openMatches: heroSummary.openMatches,
    liveEvents: heroSummary.liveEvents,
    failures: [...heroSummary.failures, ...belowFoldSummary.failures],
    loadedAt: new Date().toISOString(),
  };
}

export async function getHomeHeroSummary(options = {}) {
  const limits = normalizeHomeHeroLimits(options.limits);
  const cacheKey = buildHomeHeroSummaryCacheKey(limits);

  return getCachedQuery(
    cacheKey,
    async () => {
      const shared = await readEdgeSummary("hero", limits);
      if (shared) return shared;
      // Whenever this summary actually fetches, the reads underneath must skip
      // their own caches too — otherwise the summary refetches but gets handed
      // the same cached rows it already had, and data ends up two TTLs old.
      const readOptions = { forceRefresh: true };
      const results = await Promise.all([
        toSettled(getOpenMatches(limits.openMatches, readOptions)),
        toSettled(getRecentLiveEvents(limits.liveEvents, readOptions)),
      ]);

      const [
        openMatchesResult,
        liveEventsResult,
      ] = results;
      throwIfRejected(openMatchesResult);

      return {
        openMatches: getFulfilledValue(openMatchesResult, []),
        liveEvents: getFulfilledValue(liveEventsResult, []),
        failures: collectHomeSummaryFailures(results, ["upcoming matches", "live events"]),
        loadedAt: new Date().toISOString(),
      };
    },
    {
      ttlMs: HOME_HERO_SUMMARY_CACHE_TTL_MS,
      refreshOnPageReload: false,
      forceRefresh: Boolean(options.forceRefresh),
    },
  );
}

export async function getHomeBelowFoldSummary(options = {}) {
  const limits = normalizeHomeBelowFoldLimits(options.limits);
  const cacheKey = buildHomeBelowFoldSummaryCacheKey(limits);

  return getCachedQuery(
    cacheKey,
    async () => {
      const shared = await readEdgeSummary("below-fold", limits);
      if (shared) return shared;
      const readOptions = { forceRefresh: true };
      const results = await Promise.all([
        toSettled(getEventsList(limits.events, readOptions)),
        toSettled(getTableCount("player", readOptions)),
        toSettled(getTableCount("teams", readOptions)),
        toSettled(getTableCount("events", readOptions)),
        toSettled(getMatchesPlayedCount(readOptions)),
        toSettled(getPointsLoggedCount(readOptions)),
        toSettled(getFinalSpiritScoreCount(readOptions)),
        toSettled(getFirstEventYear(readOptions)),
      ]);

      const [
        eventsResult,
        playersCountResult,
        teamsCountResult,
        eventsCountResult,
        matchesPlayedResult,
        pointsResult,
        spiritScoresResult,
        firstYearResult,
      ] = results;
      throwIfRejected(eventsResult);

      return {
        events: getFulfilledValue(eventsResult, []),
        stats: {
          players: getFulfilledValue(playersCountResult, 0),
          teams: getFulfilledValue(teamsCountResult, 0),
          events: getFulfilledValue(eventsCountResult, 0),
          matchesPlayed: getFulfilledValue(matchesPlayedResult, 0),
          points: getFulfilledValue(pointsResult, 0),
          spiritScores: getFulfilledValue(spiritScoresResult, 0),
          firstYear: getFulfilledValue(firstYearResult, null),
        },
        failures: collectHomeSummaryFailures(results, [
          "events",
          "players count",
          "teams count",
          "events count",
          "matches played count",
          "points count",
          "spirit scores count",
          "first event year",
        ]),
        loadedAt: new Date().toISOString(),
      };
    },
    {
      ttlMs: HOME_BELOW_FOLD_SUMMARY_CACHE_TTL_MS,
      refreshOnPageReload: false,
      forceRefresh: Boolean(options.forceRefresh),
    },
  );
}

export async function getHomeStreamingSummary(options = {}) {
  const limits = normalizeHomeStreamingLimits(options.limits);
  const cacheKey = buildHomeStreamingSummaryCacheKey(limits);

  return getCachedQuery(
    cacheKey,
    async () => {
      const shared = await readEdgeSummary("streaming", limits);
      if (shared) return shared;
      const readOptions = { forceRefresh: true };
      const results = await Promise.all([
        toSettled(getRecentMatches(limits.recentMatches, readOptions)),
        toSettled(getRecentMatchesWithMedia(limits.broadcastMatches, readOptions)),
      ]);

      const [
        latestMatchesResult,
        recentBroadcastMatchesResult,
      ] = results;
      if (results.every((result) => result.status === "rejected")) {
        throwIfRejected(latestMatchesResult);
      }

      return {
        latestMatches: getFulfilledValue(latestMatchesResult, []),
        recentBroadcastMatches: getFulfilledValue(recentBroadcastMatchesResult, []),
        failures: collectHomeSummaryFailures(results, ["recent matches", "matches with media"]),
        loadedAt: new Date().toISOString(),
      };
    },
    {
      ttlMs: HOME_STREAMING_SUMMARY_CACHE_TTL_MS,
      refreshOnPageReload: false,
      forceRefresh: Boolean(options.forceRefresh),
    },
  );
}

export async function getHomeFinalsSummary(options = {}) {
  const limits = normalizeHomeFinalsLimits(options.limits);
  const cacheKey = buildHomeFinalsSummaryCacheKey(limits);

  return getCachedQuery(
    cacheKey,
    async () => {
      const shared = await readEdgeSummary("finals", limits);
      if (shared) return shared;
      const results = await Promise.all([
        toSettled(getRecentFinalMatches(limits.finalMatches, { forceRefresh: true })),
      ]);

      const [recentFinalMatchesResult] = results;
      throwIfRejected(recentFinalMatchesResult);

      return {
        recentFinalMatches: getFulfilledValue(recentFinalMatchesResult, []),
        failures: collectHomeSummaryFailures(results, ["recent final matches"]),
        loadedAt: new Date().toISOString(),
      };
    },
    {
      ttlMs: HOME_FINALS_SUMMARY_CACHE_TTL_MS,
      refreshOnPageReload: false,
      forceRefresh: Boolean(options.forceRefresh),
    },
  );
}

const HOME_RECAP_CACHE_KEY = "home-summary:recap";

export function getHomeRecapKey() {
  return HOME_RECAP_CACHE_KEY;
}

/**
 * The off-season recap of the most recent event (api/_lib/homeRecap.js), read
 * only while nothing is live or scheduled. The edge copy first; otherwise the
 * same builder runs here against Supabase, loaded on demand so it adds nothing
 * to the home page's first download.
 */
export async function getHomeRecap(options = {}) {
  return getCachedQuery(
    HOME_RECAP_CACHE_KEY,
    async () => {
      const shared = await readEdgeSummary("recap", {});
      if (shared) return shared;
      const [{ buildHomeRecap }, { supabase }] = await Promise.all([
        import("../../api/_lib/homeRecap.js"),
        import("./supabaseClient"),
      ]);
      return buildHomeRecap(supabase);
    },
    {
      ttlMs: HOME_RECAP_CACHE_TTL_MS,
      refreshOnPageReload: false,
      forceRefresh: Boolean(options.forceRefresh),
    },
  );
}
