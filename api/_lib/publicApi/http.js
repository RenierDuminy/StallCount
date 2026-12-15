// Response plumbing for the public API: the envelope, errors, CORS, ETags and
// edge cache headers. Every response the API sends goes through here.

import { createHash } from "node:crypto";
import { DATA_LICENCE, OPENAPI_URL } from "./openapi.js";

export const API_VERSION = "1";

// Edge cache lifetimes by how fast the data changes. `s-maxage` is how long
// Vercel's edge serves its copy without calling the function; past that,
// `stale-while-revalidate` keeps serving the old copy while one call refreshes
// it. `max-age=0`: integrators' own HTTP caches revalidate (cheap with ETags).
//
// Responses vary by X-Api-Key, so each key has its own cached copy: a request
// without a valid key can never be answered from another key's copy, and a
// key's cache misses are what the database (and the per-key limits) see.
export const CACHE_PROFILES = Object.freeze({
  live: { sMaxAge: 15, swr: 15 },
  standings: { sMaxAge: 60, swr: 60 },
  reference: { sMaxAge: 600, swr: 3600 },
  finished: { sMaxAge: 3600, swr: 86400 },
});

export const API_KEY_HEADER = "x-api-key";

function setCommonHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "X-Api-Key, If-None-Match");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "ETag, Link, X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After, X-StallCount-Api-Version",
  );
  // RFC 8631 service-desc: where the OpenAPI description is; rel=license: the
  // data licence. Lets tools find both from any response, errors included.
  res.setHeader("Link", `<${OPENAPI_URL}>; rel="service-desc", <${DATA_LICENCE.url}>; rel="license"`);
  res.setHeader("Vary", "X-Api-Key");
  res.setHeader("X-StallCount-Api-Version", API_VERSION);
  res.setHeader("X-Robots-Tag", "noindex");
}

export function sendPreflight(res) {
  setCommonHeaders(res);
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.status(204).end();
}

export class ApiError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function sendError(res, status, code, message, headers = {}) {
  setCommonHeaders(res);
  Object.entries(headers).forEach(([name, value]) => res.setHeader(name, value));
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.status(status).send(JSON.stringify({ error: { code, message } }));
}

const META_LICENCE = Object.freeze({
  id: DATA_LICENCE.id,
  url: DATA_LICENCE.url,
  attribution: DATA_LICENCE.attribution,
});

/**
 * Send a JSON document as it is, without the envelope: the OpenAPI
 * description, which tools expect bare. Same CORS, cache and ETag handling.
 */
export function sendDocument(req, res, document, { cache = "reference" } = {}) {
  const profile = CACHE_PROFILES[cache] || CACHE_PROFILES.reference;
  const json = JSON.stringify(document);
  const etag = `"${createHash("sha1").update(json).digest("base64url")}"`;
  setCommonHeaders(res);
  res.setHeader(
    "Cache-Control",
    `public, max-age=0, s-maxage=${profile.sMaxAge}, stale-while-revalidate=${profile.swr}`,
  );
  res.setHeader("ETag", etag);
  const ifNoneMatch = String(req.headers?.["if-none-match"] ?? "");
  if (ifNoneMatch && ifNoneMatch.split(",").map((value) => value.trim()).includes(etag)) {
    res.status(304).end();
    return;
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.status(200).send(json);
}

/**
 * Send `data` in the standard envelope. The ETag is a hash of the data alone
 * (not `generated_at`), so an unchanged result answers `304 Not Modified` to a
 * client that sends it back in If-None-Match.
 */
export function sendData(req, res, data, { cache = "reference", meta = {}, headers = {} } = {}) {
  const profile = CACHE_PROFILES[cache] || CACHE_PROFILES.reference;
  const dataJson = JSON.stringify(data);
  const etag = `"${createHash("sha1").update(dataJson).digest("base64url")}"`;

  setCommonHeaders(res);
  Object.entries(headers).forEach(([name, value]) => res.setHeader(name, value));
  res.setHeader(
    "Cache-Control",
    `public, max-age=0, s-maxage=${profile.sMaxAge}, stale-while-revalidate=${profile.swr}`,
  );
  res.setHeader("ETag", etag);

  const ifNoneMatch = String(req.headers?.["if-none-match"] ?? "");
  if (ifNoneMatch && ifNoneMatch.split(",").map((value) => value.trim()).includes(etag)) {
    res.status(304).end();
    return;
  }

  const body = {
    data,
    meta: {
      api_version: API_VERSION,
      generated_at: new Date().toISOString(),
      next_cursor: null,
      licence: META_LICENCE,
      ...meta,
    },
  };
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.status(200).send(JSON.stringify(body));
}

// ---------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------

// Parameters added by the rewrite in vercel.json, never by a caller.
const INTERNAL_PARAMS = new Set(["path"]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const isUuid = (value) => UUID_PATTERN.test(String(value ?? ""));
export const isSlug = (value) => SLUG_PATTERN.test(String(value ?? ""));

/**
 * Read the query string against an allow-list. Unknown parameters are refused,
 * so a caller cannot add junk to get past the edge cache, and a typo is
 * reported instead of silently ignored. Each parameter appears at most once.
 */
export function readParams(query, allowed = {}) {
  const params = {};
  for (const [name, raw] of Object.entries(query || {})) {
    if (INTERNAL_PARAMS.has(name)) continue;
    const spec = allowed[name];
    if (!spec) {
      throw new ApiError(400, "unknown_parameter", `Unknown query parameter "${name}".`);
    }
    if (Array.isArray(raw)) {
      throw new ApiError(400, "invalid_parameter", `Query parameter "${name}" may appear only once.`);
    }
    const value = String(raw ?? "").trim();
    if (!value) continue;
    params[name] = spec(value, name);
  }
  return params;
}

export const oneOf = (options) => (value, name) => {
  if (!options.includes(value)) {
    throw new ApiError(400, "invalid_parameter", `"${name}" must be one of: ${options.join(", ")}.`);
  }
  return value;
};

export const uuidParam = (value, name) => {
  if (!isUuid(value)) {
    throw new ApiError(400, "invalid_parameter", `"${name}" must be an id (UUID).`);
  }
  return value.toLowerCase();
};

export const timestampParam = (value, name) => {
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    throw new ApiError(400, "invalid_parameter", `"${name}" must be an ISO 8601 date and time.`);
  }
  return new Date(time).toISOString();
};

export const notFound = (what) => new ApiError(404, "not_found", `${what} not found.`);
