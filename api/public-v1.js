import { createClient } from "@supabase/supabase-js";
import { authoriseRequest } from "./_lib/publicApi/auth.js";
import { API_VERSION, ApiError, sendData, sendDocument, sendError, sendPreflight } from "./_lib/publicApi/http.js";
import { API_GUIDE_URL, DATA_LICENCE, OPENAPI_DOCUMENT, OPENAPI_URL } from "./_lib/publicApi/openapi.js";
import { ROUTES, matchRoute } from "./_lib/publicApi/resources.js";

// The public read-only API, v1: GET /api/v1/<path>.
//
// vercel.json rewrites /api/v1/<path> here as ?path=<path> (one function for
// every endpoint keeps the Vercel function count down). Handlers live in
// api/_lib/publicApi/resources.js; the contract (field names, status words) is
// fixed by serialise.js and vocab.js. See "Public API" in CLAUDE.md.
//
// Reads use the anon key, so RLS applies exactly as for a signed-out visitor.
// Every endpoint except the index and /api/v1/openapi.json (openapi.js) needs
// an API key (X-Api-Key). Set the
// environment variable PUBLIC_API=off to switch the whole API off (503).

const env = globalThis.process?.env || {};
const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;

let client = null;
function getClient() {
  if (!client) {
    client = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

function readSegments(req) {
  const raw = req.query?.path;
  const path = Array.isArray(raw) ? raw.join("/") : String(raw ?? "");
  return path
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));
}

const INDEX = {
  name: "StallCount API",
  version: API_VERSION,
  authentication: "Send your API key in the X-Api-Key header.",
  documentation: API_GUIDE_URL,
  openapi: OPENAPI_URL,
  licence: { id: DATA_LICENCE.id, url: DATA_LICENCE.url, attribution: DATA_LICENCE.attribution },
  endpoints: ROUTES.map(([pattern]) =>
    `/api/v1/${pattern
      .map((part, index) => (part === "*" ? (pattern[index - 1] === "events" ? "{event}" : "{id}") : part))
      .join("/")}`,
  ),
};

/**
 * `authorise` is injectable so the handler can be exercised locally without
 * the api_authorise database function ("Testing locally" under Public API in
 * CLAUDE.md); production always uses authoriseRequest.
 */
export function createPublicApiHandler({ getDb = getClient, authorise = authoriseRequest } = {}) {
  return async function handler(req, res) {
    try {
      if (req.method === "OPTIONS") {
        sendPreflight(res);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendError(res, 405, "method_not_allowed", "The API is read-only: use GET.", { Allow: "GET, HEAD, OPTIONS" });
        return;
      }
      const segments = readSegments(req);
      // The OpenAPI description needs no key, and stays up while the API is
      // switched off: it is documentation, and costs no database read.
      if (segments.length === 1 && segments[0] === "openapi.json") {
        sendDocument(req, res, OPENAPI_DOCUMENT);
        return;
      }
      if (String(env.PUBLIC_API || "").toLowerCase() === "off") {
        sendError(res, 503, "unavailable", "The API is switched off for maintenance.", { "Retry-After": "600" });
        return;
      }
      if (!supabaseUrl || !anonKey) {
        sendError(res, 500, "misconfigured", "The API is not configured.");
        return;
      }

      if (!segments.length) {
        sendData(req, res, INDEX, { cache: "reference" });
        return;
      }

      const route = matchRoute(segments);
      if (!route) {
        sendError(res, 404, "not_found", "No such endpoint. See /api/v1 for the list.");
        return;
      }

      const db = getDb();
      const { headers } = await authorise(db, req);
      const { data, cache } = await route.handler(db, route.params, req.query || {});
      sendData(req, res, data, { cache, headers });
    } catch (error) {
      if (error instanceof ApiError) {
        sendError(res, error.status, error.code, error.message, error.headers);
        return;
      }
      console.error("[public-api] unexpected error", error);
      sendError(res, 500, "internal_error", "Something went wrong. Please try again shortly.");
    }
  };
}

export default createPublicApiHandler();
