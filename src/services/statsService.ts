import { supabase } from "./supabaseClient";
import { getCachedQuery } from "../utils/queryCache";

const TABLE_COUNT_CACHE_TTL_MS = 2 * 60 * 1000;

export async function getTableCount(
  tableName: string,
  options: { forceRefresh?: boolean } = {},
): Promise<number> {
  return getCachedQuery(
    `stats:count:${tableName}`,
    async () => {
      const { count, error } = await supabase
        .from(tableName)
        // Count on "id", not "*": a "*" select names every column, and
        // player.birthday is not granted to API roles, so it fails.
        .select("id", { count: "exact", head: true });

      if (error) {
        throw new Error(error.message || `Failed to count ${tableName}`);
      }

      return count ?? 0;
    },
    { ttlMs: TABLE_COUNT_CACHE_TTL_MS, forceRefresh: Boolean(options.forceRefresh) },
  );
}

// The home page's "By the numbers" counts beyond plain table sizes.
// KEEP IN STEP with countMatchesPlayed / countPointsLogged /
// countFinalSpiritScores / readFirstEventYear in api/_lib/homeSummary.js.

async function countQuery(cacheKey: string, build: () => PromiseLike<{ count: number | null; error: { message?: string } | null }>, forceRefresh?: boolean): Promise<number> {
  return getCachedQuery(
    cacheKey,
    async () => {
      const { count, error } = await build();
      if (error) throw new Error(error.message || `Failed to read ${cacheKey}`);
      return count ?? 0;
    },
    { ttlMs: TABLE_COUNT_CACHE_TTL_MS, forceRefresh: Boolean(forceRefresh) },
  );
}

/** Matches with a final result (completed or finished). */
export function getMatchesPlayedCount(options: { forceRefresh?: boolean } = {}): Promise<number> {
  return countQuery(
    "stats:count:matches-played",
    () => supabase.from("matches").select("id", { count: "exact", head: true }).in("status", ["completed", "finished"]),
    options.forceRefresh,
  );
}

/** Points logged by scorekeepers: score and callahan rows in match_logs. */
export function getPointsLoggedCount(options: { forceRefresh?: boolean } = {}): Promise<number> {
  return countQuery(
    "stats:count:points-logged",
    () =>
      supabase
        .from("match_logs")
        .select("id, event:match_events!inner(code)", { count: "exact", head: true })
        .in("event.code", ["score", "callahan"]),
    options.forceRefresh,
  );
}

/** Final spirit score submissions. */
export function getFinalSpiritScoreCount(options: { forceRefresh?: boolean } = {}): Promise<number> {
  return countQuery(
    "stats:count:spirit-scores",
    () => supabase.from("spirit_scores").select("id", { count: "exact", head: true }).eq("is_final", true),
    options.forceRefresh,
  );
}

/** The year of the earliest dated event, or null. */
export async function getFirstEventYear(options: { forceRefresh?: boolean } = {}): Promise<number | null> {
  return getCachedQuery(
    "stats:first-event-year",
    async () => {
      const { data, error } = await supabase
        .from("events")
        .select("start_date")
        .not("start_date", "is", null)
        .order("start_date", { ascending: true })
        .limit(1);
      if (error) throw new Error(error.message || "Failed to read the first event");
      const year = Number.parseInt(String(data?.[0]?.start_date ?? "").slice(0, 4), 10);
      return Number.isFinite(year) ? year : null;
    },
    { ttlMs: TABLE_COUNT_CACHE_TTL_MS, forceRefresh: Boolean(options.forceRefresh) },
  );
}
