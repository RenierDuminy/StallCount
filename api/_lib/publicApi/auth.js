// API keys for the public API.
//
// A key looks like `sc_live_<40 hex characters>`. Only its SHA-256 hash is
// stored (public.api_clients.key_hash); the key is shown once, when an admin
// creates it (admins on /admin/system, users on /user/api). Callers send it in the X-Api-Key header, never
// in Authorization: Vercel's edge never caches a request that carries an
// Authorization header, which would send every call to the database.
//
// public.api_authorise(key_hash) checks the key and counts the call in one
// round trip (SECURITY DEFINER, executable by anon: it reveals nothing to
// someone without a valid key). It runs only on edge cache misses, which are
// exactly the calls that cost a database read.

import { createHash } from "node:crypto";
import { API_KEY_HEADER, ApiError } from "./http.js";

export const API_KEY_PATTERN = /^sc_live_[0-9a-f]{40}$/;

export const hashApiKey = (key) => createHash("sha256").update(key).digest("hex");

export function readApiKey(req) {
  const raw = req.headers?.[API_KEY_HEADER];
  const key = String(Array.isArray(raw) ? raw[0] : raw ?? "").trim();
  if (!key) {
    throw new ApiError(
      401,
      "missing_api_key",
      "Send your API key in the X-Api-Key header. Signed-in StallCount users create keys on their profile page: https://stallcount.vercel.app/user/api",
    );
  }
  if (!API_KEY_PATTERN.test(key)) {
    throw new ApiError(401, "invalid_api_key", "The API key is not valid.");
  }
  return key;
}

const secondsToNextMinute = () => 60 - new Date().getUTCSeconds();
const secondsToNextUtcDay = () => {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
};

/**
 * Check a key and count the call. Returns rate-limit headers to send with the
 * response; throws an ApiError (401 / 429 / 503) otherwise.
 */
export async function authoriseRequest(supabase, req) {
  const key = readApiKey(req);
  const { data, error } = await supabase.rpc("api_authorise", { p_key_hash: hashApiKey(key) });
  if (error) {
    console.error("[public-api] api_authorise failed", error);
    throw new ApiError(503, "unavailable", "The API is temporarily unavailable. Please try again shortly.");
  }
  const row = Array.isArray(data) ? data[0] : data;
  const outcome = row?.out_outcome || "unknown";

  if (outcome === "unknown") {
    throw new ApiError(401, "invalid_api_key", "The API key is not valid.");
  }
  if (outcome === "revoked") {
    throw new ApiError(401, "revoked_api_key", "This API key has been cancelled. Create a new one at https://stallcount.vercel.app/user/api");
  }

  const minuteLimit = Number(row.out_per_minute_limit) || 0;
  const dayLimit = Number(row.out_per_day_limit) || 0;

  if (outcome === "over_minute") {
    throw new ApiError(429, "rate_limited", `Limit of ${minuteLimit} requests a minute reached.`, {
      "Retry-After": String(secondsToNextMinute()),
      "X-RateLimit-Limit": String(minuteLimit),
      "X-RateLimit-Remaining": "0",
    });
  }
  if (outcome === "over_day") {
    throw new ApiError(429, "daily_limit_reached", `Limit of ${dayLimit} requests a day reached.`, {
      "Retry-After": String(secondsToNextUtcDay()),
      "X-RateLimit-Limit": String(dayLimit),
      "X-RateLimit-Remaining": "0",
    });
  }

  // No "remaining" counts on a success: the response is cached at the edge and
  // replayed to this key, so a count would be out of date on every hit.
  return {
    clientId: row.out_client_id,
    headers: { "X-RateLimit-Limit": String(minuteLimit) },
  };
}
