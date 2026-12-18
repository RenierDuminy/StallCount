// Turns raw fetch/Supabase failures into short, specific, actionable messages.
//
// The browser's native network failure is "TypeError: NetworkError when attempting
// to fetch resource" (Firefox) / "TypeError: Failed to fetch" (Chrome) / "Load
// failed" (Safari). That tells an operator on a field nothing. These helpers name
// the action that failed, why it failed, and what happens next — on one line.

// Postgres / PostgREST codes worth distinguishing to a scorekeeper.
const CODE_HINTS = {
  // Postgres
  "23502": { label: "missing required field", advice: "A value the database requires wasn't sent." },
  "23503": { label: "linked record missing", advice: "The team, player or match it points at no longer exists." },
  "23505": { label: "already recorded", advice: "This entry was already saved — refresh the log." },
  "22P02": { label: "invalid value", advice: "A field has the wrong format." },
  "40001": { label: "conflicting update", advice: "Someone else changed this at the same time. Retry." },
  "42501": { label: "permission denied", advice: "Your role can't perform this. Ask a tournament director." },
  "42P01": { label: "table missing", advice: "The database is missing a table. Contact an admin." },
  "42703": { label: "column missing", advice: "The database schema is out of date. Contact an admin." },
  // PostgREST
  PGRST116: { label: "not found", advice: "The record no longer exists — refresh." },
  PGRST301: { label: "session expired", advice: "Sign in again to continue." },
  PGRST204: { label: "column missing", advice: "The database schema is out of date. Contact an admin." },
};

// Hints raised by the scorekeeper rules in the database; their messages are
// written for the scorekeeper.
const SCORING_ROLE_HINTS = new Set([
  "not_primary_scorekeeper",
  "match_closed",
  "score_team_locked",
  "score_type_locked",
]);

/**
 * Why the database refused a new log entry for good, or null: "not_primary"
 * (made after someone else took over scoring) or "match_closed" (a former
 * primary's queued entry arriving after the match was closed out). Such an
 * entry is never retried.
 */
export function scoringRefusalReason(error) {
  const hint = String(error?.hint || "");
  if (hint === "not_primary_scorekeeper") return "not_primary";
  if (hint === "match_closed") return "match_closed";
  return null;
}

export function isNotPrimaryScorekeeperError(error) {
  return scoringRefusalReason(error) !== null;
}

const HTTP_HINTS = {
  400: { label: "rejected by server", advice: "The request was malformed." },
  401: { label: "not signed in", advice: "Sign in again to continue." },
  403: { label: "permission denied", advice: "Your role can't perform this." },
  404: { label: "not found", advice: "The record no longer exists — refresh." },
  409: { label: "conflict", advice: "This clashes with an existing record." },
  413: { label: "payload too large", advice: "Too much data in one request." },
  429: { label: "rate limited", advice: "Too many requests — wait a moment." },
  500: { label: "server error", advice: "Supabase failed. Try again shortly." },
  502: { label: "bad gateway", advice: "Supabase is unreachable. Try again shortly." },
  503: { label: "service unavailable", advice: "Supabase is down or paused. Try again shortly." },
  504: { label: "server timeout", advice: "Supabase took too long. Try again." },
};

/**
 * Rewrap a Supabase/PostgREST error as an Error while preserving the fields that
 * make a message specific. `throw new Error(error.message)` discards code/details/
 * hint/status, which collapses every failure into the same generic string.
 */
export function fromSupabaseError(error, fallbackMessage = "Request failed") {
  const wrapped = new Error(error?.message || fallbackMessage);
  if (error?.code) wrapped.code = error.code;
  if (error?.details) wrapped.details = error.details;
  if (error?.hint) wrapped.hint = error.hint;
  if (error?.status) wrapped.status = error.status;
  return wrapped;
}

export function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function isNetworkError(error) {
  if (!error) return false;
  const name = String(error.name || "");
  const message = String(error.message || "").toLowerCase();
  if (name === "AbortError") return true;
  if (
    name === "TypeError" &&
    (message.includes("fetch") ||
      message.includes("network") ||
      message.includes("load failed"))
  ) {
    return true;
  }
  return message.includes("networkerror") || message.includes("failed to fetch");
}

function getStatus(error) {
  const status = error?.status ?? error?.statusCode ?? error?.originalError?.status;
  return Number.isFinite(Number(status)) ? Number(status) : null;
}

// Our own thrown errors are already written for operators — don't rewrite them.
function isAuthoredMessage(error) {
  const message = String(error?.message || "");
  if (!message) return false;
  if (isNetworkError(error)) return false;
  if (error?.code) return false;
  if (getStatus(error)) return false;
  // Heuristic: authored messages read as sentences, driver noise does not.
  return /[a-z]\s[a-z]/i.test(message) && message.length < 200;
}

/**
 * Build a one-line, specific description of a failure.
 *
 * @param {unknown} error   The caught error.
 * @param {object} options
 * @param {string} options.action   What was being attempted, e.g. "Save score".
 * @param {string} [options.queued] Text describing offline fallback, e.g. "queued to sync".
 * @param {boolean} [options.technical] Append driver `details`/`hint` (admin surfaces).
 * @returns {string}
 */
export function describeError(error, options = {}) {
  const { action = null, queued = null, technical = false } = options;
  const prefix = action ? `${action} failed` : "Request failed";

  if (isOffline()) {
    return queued
      ? `${prefix}: you're offline — ${queued}.`
      : `${prefix}: you're offline. Reconnect and try again.`;
  }

  if (isNetworkError(error)) {
    const timedOut = String(error?.name) === "AbortError";
    const why = timedOut ? "the request timed out" : "can't reach the server";
    return queued
      ? `${prefix}: ${why} — ${queued}. Check your signal.`
      : `${prefix}: ${why}. Check your signal, then retry.`;
  }

  // Admin surfaces want the underlying constraint/column, which is the whole
  // answer for an operator who can act on it. Field surfaces don't — the advice
  // line is what a scorekeeper needs. Opt in with `technical: true`.
  const technicalTail = technical
    ? [String(error?.details || "").trim(), String(error?.hint || "").trim()]
        .filter(Boolean)
        .join(" ")
    : "";
  const withTechnical = (text) => (technicalTail ? `${text} ${technicalTail}` : text);

  const code = error?.code ? String(error.code) : null;

  // A 23503 naming `matches_status_fkey` specifically is a lookup-table spelling
  // mismatch, not a missing team/player/match row (the generic 23503 hint below).
  // This happens whenever `public.match_status.code` is edited without updating
  // the matching literal in `src/constants/statusCodes.js` — the two must always
  // agree on exact spelling, and nothing enforces that automatically. Name the
  // rejected value so the fix (edit statusCodes.js, or revert the DB edit) is
  // obvious instead of "linked record missing", which reads as a data problem.
  if (code === "23503" && /matches_status_fkey/i.test(String(error?.message || error?.details || ""))) {
    const rejected = String(error?.details || error?.message || "").match(/\(status\)=\(([^)]+)\)/i)?.[1];
    return withTechnical(
      `${prefix}: unknown match status${rejected ? ` "${rejected}"` : ""} (23503). ` +
        "public.match_status doesn't have this code — it was likely renamed in the " +
        "database without updating src/constants/statusCodes.js to match."
    );
  }

  // The primary/secondary scorekeeper rules (docs/scorekeeper-roles.sql) say
  // in plain words what was refused and what to do instead.
  if (SCORING_ROLE_HINTS.has(String(error?.hint || ""))) {
    return `${prefix}: ${String(error?.message || "").trim()}`;
  }

  const hint = code ? CODE_HINTS[code] : null;
  if (hint) {
    return withTechnical(`${prefix}: ${hint.label} (${code}). ${hint.advice}`);
  }

  const status = getStatus(error);
  const httpHint = status ? HTTP_HINTS[status] : null;
  if (httpHint) {
    return withTechnical(`${prefix}: ${httpHint.label} (${status}). ${httpHint.advice}`);
  }

  if (isAuthoredMessage(error)) {
    return error.message;
  }

  const raw = String(error?.message || "").trim();
  const detail = String(error?.details || "").trim();
  const tail = [raw, detail].filter(Boolean).join(" — ") || "unknown error";
  return `${prefix}: ${code ? `${tail} (${code})` : tail}`;
}

/**
 * A load failure worded for a public visitor: plain words, no codes, no driver
 * text. `subject` names what could not load ("this match", "events").
 * Staff pages keep describeError, whose detail an operator can act on.
 */
export function describePublicError(error, subject = "this page") {
  if (isOffline()) {
    return "You're offline. Reconnect and try again.";
  }
  if (isNetworkError(error)) {
    return "We couldn't reach StallCount. Check your connection and try again.";
  }
  return `We couldn't load ${subject}. Please try again.`;
}

// Compact banner text for the offline/queue state, shown outside a catch block.
export function describeQueuedWrite(action = "Changes") {
  return isOffline()
    ? `${action} queued — you're offline. They'll sync when you reconnect.`
    : `${action} queued — the server didn't respond. Retrying automatically.`;
}
