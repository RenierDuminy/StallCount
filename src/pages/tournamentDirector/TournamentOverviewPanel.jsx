import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import usePersistentState from "../../hooks/usePersistentState";
import useAccessScope from "../../hooks/useAccessScope";
import { Card, Panel, SectionHeader, Chip } from "../../components/ui/primitives";
import { getEventHierarchy } from "../../services/leagueService";
import { getTournamentOverview, invalidateTournamentOverview } from "../../services/tournamentDirectorService";
import { createMatch, deleteMatch, updateMatch } from "../../services/matchService";
import { getBracketNodeForMatch, isNodePinned, pinBracketNodeTeams } from "../../services/playoffStructureService";
import { saveTournamentDirectorSpiritScores } from "../../services/spiritScoreService";
import { SPIRIT_DIMENSIONS, SPIRIT_MAX_SCORE } from "../../utils/spirit";
import MatchMvpEditor from "./MatchMvpEditor";
import BulkRosterDialog from "./BulkRosterDialog";
import { EditSection, SpiritScoreTable } from "./MatchEditSections";
import { summariseConfirmation, summariseMedia, summariseMvps, summariseSpirit } from "./matchEditSummaries";
import {
  getEventMvpConfig,
  getMatchMvps,
  getMvpCandidates,
  getMvpCategories,
  mvpSelection,
  saveOfficialMatchMvps,
} from "../../services/matchMvpService";
import { getEventLinkedUsers, getProfileNameById } from "../../services/userService";
import { matchHasLogRows } from "../../services/matchCorrectionsService";
import { displayProfileName } from "../../utils/profilePrivacy";
import { TOURNAMENT_DIRECTOR_ACCESS_PERMISSIONS } from "../../utils/accessControl";
import {
  TOURNAMENT_DIRECTOR_SELECTED_EVENT_KEY,
  getScheduleFiltersStorageKey,
} from "./persistenceKeys";
import {
  ALL_STATUS_CODES,
  MATCH_STATUS,
  isForfeitStatus,
  isPendingStatus,
  toDisplayStatusWord,
} from "../../constants/statusCodes";
import { matchPath } from "../../utils/links";

const LIGHT_INPUT_CLASS =
  "rounded-lg border border-[var(--sc-surface-light-border)] bg-white px-3 py-1.5 text-sm text-[var(--sc-surface-light-ink)] focus:border-[var(--sc-border-strong)] focus:outline-none";
const OVERVIEW_LABEL = "text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/60";
const EDIT_FIELD_LABEL = "text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70";
// Straight from match_status(code). These are written to the database, so they
// must match exactly — "ready"/"pending" were never valid codes. (The
// "Initialized" row was capitalised in the DB; it has since been renamed to
// lowercase "initialized" to match every other code.)
//
// Plain `forfeit` is not offered (2026-11-28): it names no team, so it gives no
// winner and blocks playoff resolution. `forfeit_teamA` / `forfeit_teamB` name
// the team that forfeited. A match already stored as `forfeit` still shows it
// (statusOptions below prepends a current value missing from this list).
const MATCH_STATUS_OPTIONS = ALL_STATUS_CODES.filter((code) => code !== MATCH_STATUS.FORFEIT);

// The label shown for a status code; the option value stays the stored code.
function describeStatusOption(status, teamAName, teamBName) {
  if (status === MATCH_STATUS.FORFEIT_TEAM_A) return `Forfeit: ${teamAName || "Team A"} forfeited`;
  if (status === MATCH_STATUS.FORFEIT_TEAM_B) return `Forfeit: ${teamBName || "Team B"} forfeited`;
  if (status === MATCH_STATUS.FORFEIT) return "Forfeit (team not recorded)";
  const word = toDisplayStatusWord(status);
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}
// Keyed by the spirit_scores column, in WFDF order, with the shared wording.
// This editor used to call `self_control` "Self-control" and list it last, so
// a director changing "self-control" was changing the Fair-mindedness score
// every other page shows. Never relabel a category from its column name.
const SPIRIT_CATEGORIES = SPIRIT_DIMENSIONS;

const emptySpiritScores = () => Object.fromEntries(SPIRIT_CATEGORIES.map(({ key }) => [key, ""]));

const EMPTY_SPIRIT_SCORES = {
  teamA: emptySpiritScores(),
  teamB: emptySpiritScores(),
};

const EMPTY_MATCH_EDIT_FORM = {
  date: "",
  time: "",
  divisionId: "",
  poolId: "",
  venueId: "",
  status: "scheduled",
  teamAId: "",
  teamBId: "",
  scoreA: "0",
  scoreB: "0",
  teamAConfirmed: false,
  teamBConfirmed: false,
  scorekeeperId: "",
  startingTeamId: "",
  abbaPattern: "",
  mediaProvider: "",
  mediaUrl: "",
  mediaStatus: "",
  hasMedia: false,
  mediaLinkJson: "",
  spiritScores: EMPTY_SPIRIT_SCORES,
};

const EMPTY_MATCH_CREATE_FORM = {
  date: "",
  time: "",
  divisionId: "",
  poolId: "",
  venueId: "",
  status: "scheduled",
  teamAId: "",
  teamBId: "",
  scoreA: "0",
  scoreB: "0",
  captainsConfirmed: false,
  confirmedDate: "",
  confirmedTime: "",
  scorekeeperId: "",
  startingTeamId: "",
  abbaPattern: "",
  mediaProvider: "",
  mediaUrl: "",
  mediaStatus: "",
  hasMedia: false,
  mediaLinkJson: "",
};
const SCHEDULE_FILTER_FIELDS = [
  { key: "date", label: "Date", placeholder: "Dates" },
  { key: "time", label: "Time", placeholder: "Times" },
  { key: "venue", label: "Venue", placeholder: "Venues" },
  { key: "division", label: "Division", placeholder: "Divisions" },
  { key: "status", label: "Status", placeholder: "Statuses" },
  // Team, score and spirit are one list for both sides (`sides`): a match
  // shows when either side's value is ticked, so choosing a team (or a score)
  // lists every match it appears in, whichever side (filteredMatches).
  { key: "team", label: "Team", placeholder: "Teams", sides: ["teamA", "teamB"] },
  { key: "score", label: "Score", placeholder: "Scores", sides: ["scoreA", "scoreB"] },
  { key: "spirit", label: "Spirit", placeholder: "Spirit", sides: ["spiritA", "spiritB"] },
  { key: "captain", label: "Captain", placeholder: "Confirmations" },
];

// Filters track the values that are *excluded*, so values that appear later (after a
// refresh adds matches) stay included by default without needing to be re-checked.
function createEmptyScheduleFilters() {
  return SCHEDULE_FILTER_FIELDS.reduce((acc, field) => ({ ...acc, [field.key]: [] }), {});
}

// Rebuilds filters from a stored blob, keeping only the fields that still exist
// and discarding anything malformed, so a stale or hand-edited entry cannot
// leave the table filtered by a key the UI no longer renders.
function normalizeScheduleFilters(stored) {
  const empty = createEmptyScheduleFilters();
  if (!stored || typeof stored !== "object") {
    return empty;
  }

  return SCHEDULE_FILTER_FIELDS.reduce((acc, field) => {
    const values = stored[field.key];
    return {
      ...acc,
      [field.key]: Array.isArray(values) ? values.filter((value) => typeof value === "string") : [],
    };
  }, empty);
}

function readStoredScheduleFilters(eventId) {
  if (typeof window === "undefined" || !eventId) {
    return createEmptyScheduleFilters();
  }

  try {
    const raw = window.localStorage.getItem(getScheduleFiltersStorageKey(eventId));
    return raw === null ? createEmptyScheduleFilters() : normalizeScheduleFilters(JSON.parse(raw));
  } catch {
    return createEmptyScheduleFilters();
  }
}

function createEmptySpiritScores() {
  return {
    teamA: { ...EMPTY_SPIRIT_SCORES.teamA },
    teamB: { ...EMPTY_SPIRIT_SCORES.teamB },
  };
}

function createEmptyMatchEditForm() {
  return {
    ...EMPTY_MATCH_EDIT_FORM,
    spiritScores: createEmptySpiritScores(),
  };
}

function createEmptyMatchCreateForm() {
  return { ...EMPTY_MATCH_CREATE_FORM };
}

function formatVenueLabel(venue) {
  const parts = [venue?.name, venue?.location, venue?.city]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean);
  return parts.length ? parts.join(", ") : "Unnamed venue";
}

function formatDateParts(timestamp) {
  if (!timestamp) {
    return { date: "TBD", time: "TBD" };
  }

  const value = new Date(timestamp);
  if (Number.isNaN(value.getTime())) {
    return { date: "TBD", time: "TBD" };
  }

  return {
    date: new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(value),
    time: new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    }).format(value),
  };
}

// events.Status code ("scheduled", "live", "completed", ...) as a label.
function formatEventStatus(status) {
  const value = typeof status === "string" ? status.trim().replace(/_/g, " ") : "";
  return value ? toDisplayStatusWord(value.charAt(0).toUpperCase() + value.slice(1)) : "Not set";
}

function formatDateRange(startDate, endDate) {
  if (!startDate && !endDate) return "Dates not set";
  const formatter = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const start = startDate ? formatter.format(new Date(startDate)) : null;
  const end = endDate ? formatter.format(new Date(endDate)) : null;
  if (start && end) return start === end ? start : `${start} to ${end}`;
  return start || end || "Dates not set";
}

function getLocalDateTimeParts(timestamp) {
  if (!timestamp) {
    return { date: "", time: "" };
  }

  const value = new Date(timestamp);
  if (Number.isNaN(value.getTime())) {
    return { date: "", time: "" };
  }

  const pad = (part) => String(part).padStart(2, "0");
  return {
    date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    time: `${pad(value.getHours())}:${pad(value.getMinutes())}`,
  };
}

function buildStartTime(date, time) {
  if (!date && !time) {
    return null;
  }

  if (!date) {
    throw new Error("Select a date before saving a match time.");
  }

  const value = new Date(`${date}T${time || "00:00"}`);
  if (Number.isNaN(value.getTime())) {
    throw new Error("Enter a valid date and time.");
  }

  return value.toISOString();
}

function buildSpiritScores(teamAScores, teamBScores) {
  const resolveScores = (scores) =>
    SPIRIT_CATEGORIES.reduce(
      (acc, category) => ({
        ...acc,
        [category.key]: scores?.[category.key] === null || scores?.[category.key] === undefined
          ? ""
          : String(scores[category.key]),
      }),
      {},
    );

  return {
    teamA: resolveScores(teamAScores),
    teamB: resolveScores(teamBScores),
  };
}

function normalizeEditForm(form) {
  if (!form || typeof form !== "object") {
    return createEmptyMatchEditForm();
  }

  return {
    ...createEmptyMatchEditForm(),
    ...form,
    spiritScores: buildSpiritScores(form.spiritScores?.teamA, form.spiritScores?.teamB),
  };
}

/**
 * When each side confirmed the result. Matches confirmed before per-team
 * confirmation existed only carry captains_confirmed + confirmed_at, so those
 * read as both sides confirmed at confirmed_at.
 */
function getTeamConfirmations(match) {
  const legacy = match?.captains_confirmed ? match?.confirmed_at || null : null;
  return {
    teamA: match?.team_a_confirmed_at || legacy,
    teamB: match?.team_b_confirmed_at || legacy,
  };
}

/** "Yes" when both captains confirmed, "1/2" when one has, "No" otherwise. */
function getConfirmationLabel(match) {
  if (match?.captains_confirmed) return "Yes";
  const { teamA, teamB } = getTeamConfirmations(match);
  const count = Number(Boolean(teamA)) + Number(Boolean(teamB));
  return count === 2 ? "Yes" : count === 1 ? "1/2" : "No";
}

/**
 * Resolve one side's confirmation from the edit form's tick box. The time is
 * never typed: a standing confirmation keeps its time, a new tick is stamped
 * now, and unticking clears it. The confirming user is kept only while the
 * confirmation stands — a TD tick has no captain to name.
 */
function resolveTeamConfirmation(confirmed, existingAt, existingBy) {
  if (!confirmed) return { at: null, by: null };
  if (existingAt) return { at: existingAt, by: existingBy || null };
  return { at: new Date().toISOString(), by: null };
}

function formatConfirmationStamp(timestamp) {
  if (!timestamp) return "";
  const value = new Date(timestamp);
  if (Number.isNaN(value.getTime())) return "";
  return value.toLocaleString([], {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildEditForm(match) {
  const { date, time } = getLocalDateTimeParts(match?.start_time);
  const confirmations = getTeamConfirmations(match);
  return {
    date,
    time,
    divisionId: match?.division_id || "",
    poolId: match?.pool_id || "",
    venueId: match?.venue?.id || "",
    status: match?.status || "scheduled",
    teamAId: match?.team_a?.id || "",
    teamBId: match?.team_b?.id || "",
    scoreA: String(match?.score_a ?? 0),
    scoreB: String(match?.score_b ?? 0),
    teamAConfirmed: Boolean(confirmations.teamA),
    teamBConfirmed: Boolean(confirmations.teamB),
    scorekeeperId: match?.scorekeeper || "",
    startingTeamId: match?.starting_team_id || "",
    abbaPattern: match?.abba_pattern || "",
    mediaProvider: match?.media_provider || "",
    mediaUrl: match?.media_url || "",
    mediaStatus: match?.media_status || "",
    hasMedia: Boolean(match?.has_media || match?.media_link || match?.media_url),
    mediaLinkJson: match?.media_link ? JSON.stringify(match.media_link, null, 2) : "",
    spiritScores: buildSpiritScores(match?.spiritCategoriesA, match?.spiritCategoriesB),
  };
}

function normalizeMatchScore(value, label) {
  if (value === "" || value === null || value === undefined) {
    return 0;
  }

  const score = Number(value);
  if (!Number.isInteger(score) || score < 0) {
    throw new Error(`${label} must be a non-negative whole number.`);
  }

  return score;
}

// matches.media_provider / media_url / media_status / has_media are generated
// from media_link.primary, so the Provider, URL and Status fields must be
// written into media_link. The raw JSON box is pre-filled with the stored
// value; it wins only when it was itself edited. Otherwise the fields are
// merged into the stored JSON (before 2026-11-28 the pre-filled JSON always
// won, so editing the fields had no effect).
function buildCreateMediaLink(form, originalLink = null) {
  const rawJson = typeof form.mediaLinkJson === "string" ? form.mediaLinkJson.trim() : "";
  const originalJson = originalLink ? JSON.stringify(originalLink, null, 2).trim() : "";
  let base = null;
  if (rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      throw new Error("Media link JSON is invalid.", { cause: err });
    }
    if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") {
      throw new Error("Media link JSON must be an object.");
    }
    if (rawJson !== originalJson) {
      return parsed;
    }
    base = parsed;
  }

  const provider = typeof form.mediaProvider === "string" ? form.mediaProvider.trim() : "";
  const url = typeof form.mediaUrl === "string" ? form.mediaUrl.trim() : "";
  const status = typeof form.mediaStatus === "string" ? form.mediaStatus.trim() : "";

  if (!provider && !url && !status) {
    if (!base) return null;
    const rest = { ...base };
    delete rest.primary;
    return Object.keys(rest).length ? rest : null;
  }

  return {
    ...(base || {}),
    primary: {
      ...(base?.primary && typeof base.primary === "object" ? base.primary : {}),
      provider: provider || null,
      url: url || null,
      status: status || null,
    },
  };
}

function normalizeSpiritCategoryScores(scores, teamLabel) {
  const hasAnyScore = SPIRIT_CATEGORIES.some((category) => {
    const value = scores?.[category.key];
    return value !== "" && value !== null && value !== undefined;
  });

  if (!hasAnyScore) {
    return null;
  }

  return SPIRIT_CATEGORIES.reduce((acc, category) => {
    const value = scores?.[category.key];
    if (value === "" || value === null || value === undefined) {
      return { ...acc, [category.key]: null };
    }

    const score = Number(value);
    if (!Number.isFinite(score) || score < 0 || score > SPIRIT_MAX_SCORE) {
      throw new Error(`${teamLabel}: ${category.label} must be a number from 0 to ${SPIRIT_MAX_SCORE}.`);
    }

    return { ...acc, [category.key]: Math.round(score) };
  }, {});
}

/**
 * The scores to save for one team, or null to leave its spirit score alone:
 * unchanged from what was loaded, or blank (clearing a stored score is not
 * done here). A changed score must have all five categories filled, as on the
 * Spirit Scores page.
 */
function getChangedSpiritScores(scores, loadedScores, teamLabel) {
  const isBlank = (value) => value === "" || value === null || value === undefined;
  const changed = SPIRIT_CATEGORIES.some(
    (category) => String(scores?.[category.key] ?? "") !== String(loadedScores?.[category.key] ?? ""),
  );
  if (!changed || !hasSpiritScoreValues(scores)) {
    return null;
  }
  if (SPIRIT_CATEGORIES.some((category) => isBlank(scores?.[category.key]))) {
    throw new Error(`Fill in every spirit category for ${teamLabel}, or leave all of them blank.`);
  }
  return normalizeSpiritCategoryScores(scores, teamLabel);
}

/** The team's spirit total, or null when no category is filled. */
function getSpiritScoreTotal(scores) {
  if (!hasSpiritScoreValues(scores)) {
    return null;
  }

  return SPIRIT_CATEGORIES.reduce((total, category) => {
    const value = scores[category.key];
    const numericValue = value === "" || value === null || value === undefined ? 0 : Number(value);
    return total + (Number.isFinite(numericValue) ? Math.round(numericValue) : 0);
  }, 0);
}

function hasSpiritScoreValues(scores) {
  return SPIRIT_CATEGORIES.some((category) => {
    const value = scores?.[category.key];
    return value !== "" && value !== null && value !== undefined;
  });
}

function getTeamOptionName(teamOptions, teamId, fallback) {
  const team = teamOptions.find((option) => option.id === teamId);
  return team?.short_name || team?.name || fallback;
}

function getStatusBadgeClass(status) {
  const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";

  if (normalized === "live") {
    return "border-rose-200 bg-rose-50 text-rose-700";
  }
  if (normalized === "completed") {
    return "border-emerald-700 bg-emerald-700 text-white";
  }
  if (normalized === "finished") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700";
  }
  if (normalized === "canceled" || isForfeitStatus(normalized)) {
    return "border-rose-200 bg-rose-50 text-rose-700";
  }
  if (normalized === "initialized") {
    // The scorekeeper's amber for an initialised match ("Match needs to be
    // initialised" notice), so it no longer reads like scheduled.
    return "border-amber-300 bg-amber-50 text-amber-900";
  }
  if (normalized === "scheduled") {
    return "border-slate-300 bg-slate-100 text-slate-600";
  }

  return "border-slate-300 bg-slate-100 text-slate-600";
}

function formatDivisionLabel(match, divisionLookup, poolLookup) {
  const pool = match?.pool_id ? poolLookup?.get(match.pool_id) || null : null;
  const divisionName =
    (match?.division_id ? divisionLookup?.get(match.division_id) : null) || pool?.divisionName || "";
  const poolName = pool?.name || "";

  if (divisionName && poolName) return `${divisionName} (${poolName})`;
  if (divisionName) return divisionName;
  if (poolName) return `(${poolName})`;
  return "Unassigned";
}

function getScheduleRowValues(match, divisionLookup, poolLookup) {
  const timestamp = match?.start_time || match?.confirmed_at || null;
  const localParts = getLocalDateTimeParts(timestamp);
  const formattedParts = formatDateParts(timestamp);
  const spiritValue =
    match?.spiritScoreA !== null || match?.spiritScoreB !== null
      ? `${match?.spiritScoreA ?? "-"} / ${match?.spiritScoreB ?? "-"}`
      : "-";

  return {
    date: localParts.date || "TBD",
    dateLabel: formattedParts.date,
    time: localParts.time || "TBD",
    timeLabel: formattedParts.time,
    venue: match?.displayVenue || "Unassigned",
    division: formatDivisionLabel(match, divisionLookup, poolLookup),
    status: match?.status || "Unknown",
    teamA: match?.displayTeamA || "TBD",
    scoreA: String(match?.score_a ?? 0),
    scoreB: String(match?.score_b ?? 0),
    teamB: match?.displayTeamB || "TBD",
    spirit: spiritValue,
    // Each side's spirit total on its own, for the spirit filter ("-" = none).
    spiritA: match?.spiritScoreA === null || match?.spiritScoreA === undefined ? "-" : String(match.spiritScoreA),
    spiritB: match?.spiritScoreB === null || match?.spiritScoreB === undefined ? "-" : String(match.spiritScoreB),
    captain: getConfirmationLabel(match),
  };
}

function compareScheduleValues(left, right) {
  const compareText = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });
  const compareDateOrTime = (a, b) => {
    if (a === "TBD" && b === "TBD") return 0;
    if (a === "TBD") return 1;
    if (b === "TBD") return -1;
    return compareText(a, b);
  };

  return (
    compareDateOrTime(left.date, right.date) ||
    compareDateOrTime(left.time, right.time) ||
    compareText(left.status, right.status) ||
    compareText(left.venue, right.venue) ||
    compareText(left.teamA, right.teamA) ||
    compareText(left.teamB, right.teamB)
  );
}

function ScheduleFilterMenu({
  field,
  options,
  excludedValues,
  isOpen,
  onToggleOpen,
  onClose,
  onToggleValue,
  onSelectAll,
  onSelectNone,
}) {
  const containerRef = useRef(null);
  const panelRef = useRef(null);
  // Keeps the open list inside the screen: it hangs from the button's right
  // edge, which on a phone can push it off the left. Nudged with a transform,
  // set on the element itself (no re-render), and again on resize.
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const fit = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const margin = 8;
      // The panel's place without a nudge: right-aligned to the button.
      const buttonRight = containerRef.current?.getBoundingClientRect().right ?? 0;
      const left = buttonRight - panel.offsetWidth;
      const viewportWidth = document.documentElement.clientWidth;
      let shift = 0;
      if (left < margin) shift = margin - left;
      else if (buttonRight > viewportWidth - margin) shift = viewportWidth - margin - buttonRight;
      panel.style.transform = shift ? `translateX(${shift}px)` : "";
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const handlePointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        onClose();
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  const excludedSet = useMemo(() => new Set(excludedValues || []), [excludedValues]);
  const includedCount = options.filter((option) => !excludedSet.has(option.value)).length;
  const isFiltered = excludedSet.size > 0;
  const buttonLabel = isFiltered
    ? `${field.label}: ${includedCount}/${options.length}`
    : field.placeholder;

  return (
    <div ref={containerRef} className="relative min-w-[7.5rem] flex-[1_1_8rem] sm:flex-initial">
      <button
        type="button"
        onClick={onToggleOpen}
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-label={`Filter schedule by ${field.label.toLowerCase()}`}
        title={buttonLabel}
        className={`${LIGHT_INPUT_CLASS} flex w-full items-center justify-between gap-1.5 text-left ${
          isFiltered ? "border-light-primary font-semibold text-light-primary" : ""
        }`}
      >
        <span className="truncate">{buttonLabel}</span>
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-3 w-3 shrink-0" fill="none">
          <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {isOpen ? (
        <div
          ref={panelRef}
          className="absolute right-0 z-30 mt-1 w-56 max-w-[calc(100vw-1rem)] rounded-lg border border-[var(--sc-surface-light-border)] bg-white p-2"
          role="group"
          aria-label={`${field.label} values`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--sc-surface-light-border)] pb-1.5">
            <span className="text-xs font-semibold uppercase tracking-[0.1em] text-[var(--sc-surface-light-ink)]/55">
              {field.label}
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={onSelectAll}
                className="rounded px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-light-primary transition hover:bg-light-tint"
              >
                All
              </button>
              <button
                type="button"
                onClick={onSelectNone}
                className="rounded px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70 transition hover:bg-light-tint"
              >
                None
              </button>
            </div>
          </div>
          <div className="max-h-56 overflow-auto py-1">
            {options.length === 0 ? (
              <p className="px-1 py-1 text-xs text-[var(--sc-surface-light-ink)]/60">No values</p>
            ) : (
              options.map((option) => (
                <label
                  key={`${field.key}:${option.value}`}
                  className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs text-[var(--sc-surface-light-ink)] transition hover:bg-light-tint"
                >
                  <input
                    type="checkbox"
                    checked={!excludedSet.has(option.value)}
                    onChange={() => onToggleValue(option.value)}
                    className="h-3.5 w-3.5 shrink-0 accent-light-primary"
                  />
                  <span className="truncate" title={option.label}>
                    {option.label}
                  </span>
                </label>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SummaryMetric({ label, value, detail }) {
  return (
    <div className="min-w-0">
      <dt className={OVERVIEW_LABEL}>{label}</dt>
      <dd className="mt-1 text-xl font-bold tabular-nums">
        {value}
        {detail ? (
          <span className="ml-1.5 text-xs font-normal text-[var(--sc-surface-light-ink)]/65">{detail}</span>
        ) : null}
      </dd>
    </div>
  );
}

export default function TournamentOverviewPanel({ eventsList = [], eventsReady = true }) {
  const navigate = useNavigate();
  const { filterEvents, ready: accessReady } = useAccessScope(
    TOURNAMENT_DIRECTOR_ACCESS_PERMISSIONS,
  );
  const [selectedEventId, setSelectedEventId] = usePersistentState(TOURNAMENT_DIRECTOR_SELECTED_EVENT_KEY, "");
  const [bulkRosterOpen, setBulkRosterOpen] = useState(false);
  const [eventSummary, setEventSummary] = useState(null);
  const [overview, setOverview] = useState({ matches: [], summary: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [editingMatch, setEditingMatch] = useState(null);
  const [editForm, setEditForm] = useState(() => createEmptyMatchEditForm());
  // A match with a log keeps its score in step with it (set by the database),
  // so the form shows it read-only. Null while it is being checked.
  const [editLogCheck, setEditLogCheck] = useState({ matchId: null, hasLog: null });
  const [editError, setEditError] = useState("");
  // The bracket game the match being edited is linked to, if any. A director
  // changing its teams can keep them: playoff resolution otherwise replaces
  // the teams of a game that has not started.
  const [editBracketNode, setEditBracketNode] = useState(null);
  useEffect(() => {
    const matchId = editingMatch?.id;
    setEditBracketNode(null);
    if (!matchId) return undefined;
    let ignore = false;
    getBracketNodeForMatch(matchId)
      .then((node) => {
        if (!ignore) setEditBracketNode(node);
      })
      .catch(() => {
        if (!ignore) setEditBracketNode(null);
      });
    return () => {
      ignore = true;
    };
  }, [editingMatch?.id]);
  // MVPs of the match being edited, when the event records them: the event's
  // awards, the stored picks and the edits (`selection`, keyed by team id),
  // and the rosters to pick from (read per team, so a team changed in the form
  // gets its own roster).
  const [editMvp, setEditMvp] = useState({ matchId: null, categories: [], selection: {}, error: "" });
  const [mvpRosters, setMvpRosters] = useState({});
  useEffect(() => {
    const matchId = editingMatch?.id;
    setEditMvp({ matchId: null, categories: [], selection: {}, error: "" });
    if (!matchId || !selectedEventId) return undefined;
    let ignore = false;
    (async () => {
      try {
        const categories = getMvpCategories(await getEventMvpConfig(selectedEventId));
        const stored = categories.length ? await getMatchMvps([matchId]) : new Map();
        const teamIds = [editingMatch.team_a?.id, editingMatch.team_b?.id].filter(Boolean);
        if (!ignore) {
          setEditMvp({
            matchId,
            categories,
            selection: Object.fromEntries(teamIds.map((teamId) => [teamId, mvpSelection(stored, matchId, teamId)])),
            error: "",
          });
        }
      } catch (err) {
        if (!ignore) {
          setEditMvp({
            matchId,
            categories: [],
            selection: {},
            error: err instanceof Error ? err.message : "Unable to load the MVPs.",
          });
        }
      }
    })();
    return () => {
      ignore = true;
    };
  }, [editingMatch, selectedEventId]);
  const editMvpTeamA = editForm?.teamAId || "";
  const editMvpTeamB = editForm?.teamBId || "";
  useEffect(() => {
    if (!editMvp.categories.length || !selectedEventId) return;
    [editMvpTeamA, editMvpTeamB].forEach((teamId) => {
      // A key present (null while loading) means it is loaded or on its way.
      if (!teamId || teamId in mvpRosters) return;
      setMvpRosters((current) => ({ ...current, [teamId]: null }));
      getMvpCandidates(selectedEventId, teamId)
        .then((players) => setMvpRosters((current) => ({ ...current, [teamId]: players })))
        .catch(() => setMvpRosters((current) => ({ ...current, [teamId]: [] })));
    });
  }, [editMvp.categories.length, editMvpTeamA, editMvpTeamB, mvpRosters, selectedEventId]);
  useEffect(() => {
    setMvpRosters({});
  }, [selectedEventId]);
  const [editSaving, setEditSaving] = useState(false);
  const [editDeleting, setEditDeleting] = useState(false);
  const [creatingMatch, setCreatingMatch] = useState(false);
  const [createForm, setCreateForm] = useState(() => createEmptyMatchCreateForm());
  const [createError, setCreateError] = useState("");
  const [createSaving, setCreateSaving] = useState(false);
  const [linkedUsers, setLinkedUsers] = useState([]);
  const [scheduleFilters, setScheduleFilters] = useState(() =>
    readStoredScheduleFilters(selectedEventId),
  );
  const [openFilterKey, setOpenFilterKey] = useState("");

  // Most-recent event first, so the default selection is the one a director is
  // most likely to be running right now.
  const accessibleEvents = useMemo(
    () =>
      [...filterEvents(eventsList)].sort((a, b) => {
        const aDate = a?.start_date || "";
        const bDate = b?.start_date || "";
        if (aDate && bDate) return bDate.localeCompare(aDate);
        if (aDate) return -1;
        if (bDate) return 1;
        return (a?.name || "").localeCompare(b?.name || "", undefined, { sensitivity: "base" });
      }),
    [filterEvents, eventsList],
  );

  const eventOptionsReady = eventsReady && accessReady;

  useEffect(() => {
    if (!eventOptionsReady) {
      return;
    }

    if (!accessibleEvents.length) {
      if (selectedEventId) {
        setSelectedEventId("");
      }
      return;
    }

    if (!selectedEventId || !accessibleEvents.some((event) => event.id === selectedEventId)) {
      setSelectedEventId(accessibleEvents[0].id);
    }
  }, [accessibleEvents, eventOptionsReady, selectedEventId, setSelectedEventId]);

  const selectedEvent = useMemo(
    () => accessibleEvents.find((event) => event.id === selectedEventId) || null,
    [accessibleEvents, selectedEventId],
  );

  const loadOverview = useCallback(
    async ({ forceRefresh = false, isActive = () => true } = {}) => {
      if (!eventOptionsReady) {
        return;
      }

      if (!selectedEventId || !selectedEvent) {
        if (isActive()) {
          setOverview({ matches: [], summary: null });
          setEventSummary(null);
        }
        return;
      }

      setLoading(true);
      setError("");

      try {
        const [hierarchy, overviewData] = await Promise.all([
          getEventHierarchy(selectedEventId),
          getTournamentOverview(selectedEventId, forceRefresh ? { forceRefresh: true } : undefined),
        ]);

        if (!isActive()) return;
        setEventSummary(hierarchy);
        setOverview(overviewData);
      } catch (err) {
        if (!isActive()) return;
        setError(err instanceof Error ? err.message : "Unable to load tournament overview.");
        setEventSummary(null);
        setOverview({ matches: [], summary: null });
      } finally {
        if (isActive()) setLoading(false);
      }
    },
    [eventOptionsReady, selectedEvent, selectedEventId],
  );

  useEffect(() => {
    let active = true;
    loadOverview({ isActive: () => active });

    return () => {
      active = false;
    };
  }, [loadOverview]);

  useEffect(() => {
    let active = true;

    const loadLinkedUsers = async () => {
      if (!selectedEventId) {
        setLinkedUsers([]);
        return;
      }

      try {
        const users = await getEventLinkedUsers(selectedEventId);
        if (active) {
          setLinkedUsers(Array.isArray(users) ? users : []);
        }
      } catch (err) {
        console.warn("[TD] Failed to load event-linked scorekeepers", err);
        if (active) {
          setLinkedUsers([]);
        }
      }
    };

    loadLinkedUsers();

    return () => {
      active = false;
    };
  }, [selectedEventId]);

  // Switching events swaps in that event's saved filters (empty if it has none).
  useEffect(() => {
    setScheduleFilters(readStoredScheduleFilters(selectedEventId));
    setOpenFilterKey("");
  }, [selectedEventId]);

  useEffect(() => {
    if (typeof window === "undefined" || !selectedEventId) {
      return;
    }

    try {
      window.localStorage.setItem(
        getScheduleFiltersStorageKey(selectedEventId),
        JSON.stringify(scheduleFilters),
      );
    } catch {
      // Ignore quota/serialization failures; filters still work for this session.
    }
  }, [scheduleFilters, selectedEventId]);

  const summary = overview.summary;
  const totalMatches = summary?.totalMatches || 0;
  const divisionCount = eventSummary?.divisions?.length || 0;
  const venueCount = eventSummary?.venues?.length || 0;
  const dateRangeLabel = formatDateRange(selectedEvent?.start_date, selectedEvent?.end_date);
  const teamOptions = useMemo(() => {
    const lookup = new Map();
    const addTeam = (team) => {
      if (!team?.id) return;
      lookup.set(team.id, {
        id: team.id,
        name: team.name || team.short_name || "Unnamed team",
        short_name: team.short_name || null,
      });
    };

    (eventSummary?.divisions || []).forEach((division) => {
      (division.pools || []).forEach((pool) => {
        (pool.teams || []).forEach((entry) => addTeam(entry.team));
      });
    });
    (overview.matches || []).forEach((match) => {
      addTeam(match.team_a);
      addTeam(match.team_b);
    });

    return Array.from(lookup.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [eventSummary, overview.matches]);
  const divisionOptions = useMemo(
    () =>
      (eventSummary?.divisions || [])
        .filter((division) => division?.id)
        .map((division) => ({
          id: division.id,
          name: division.name || "Division",
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [eventSummary],
  );
  const poolOptions = useMemo(() => {
    const rows = [];
    (eventSummary?.divisions || []).forEach((division) => {
      (division?.pools || []).forEach((pool) => {
        if (!pool?.id) return;
        rows.push({
          id: pool.id,
          name: pool.name || "Pool",
          divisionId: division.id,
          divisionName: division.name || "Division",
          teams: Array.isArray(pool.teams) ? pool.teams : [],
        });
      });
    });
    return rows.sort((a, b) => `${a.divisionName} ${a.name}`.localeCompare(`${b.divisionName} ${b.name}`));
  }, [eventSummary]);
  const normalizedEditForm = useMemo(() => normalizeEditForm(editForm), [editForm]);
  const editMatchHasLog =
    editingMatch?.id && editLogCheck.matchId === editingMatch.id ? editLogCheck.hasLog : null;
  const createPoolOptions = useMemo(
    () =>
      createForm.divisionId
        ? poolOptions.filter((pool) => pool.divisionId === createForm.divisionId)
        : poolOptions,
    [createForm.divisionId, poolOptions],
  );
  const editPoolOptions = useMemo(
    () =>
      normalizedEditForm.divisionId
        ? poolOptions.filter((pool) => pool.divisionId === normalizedEditForm.divisionId)
        : poolOptions,
    [normalizedEditForm.divisionId, poolOptions],
  );
  const createTeamOptions = useMemo(() => {
    const selectedPool = createForm.poolId
      ? poolOptions.find((pool) => pool.id === createForm.poolId)
      : null;
    const poolTeams = selectedPool?.teams
      ?.map((entry) => entry?.team)
      .filter((team) => team?.id)
      .map((team) => ({
        id: team.id,
        name: team.name || team.short_name || "Unnamed team",
        short_name: team.short_name || null,
      }));
    return poolTeams?.length ? poolTeams : teamOptions;
  }, [createForm.poolId, poolOptions, teamOptions]);
  const editTeamOptions = useMemo(() => {
    const selectedPool = normalizedEditForm.poolId
      ? poolOptions.find((pool) => pool.id === normalizedEditForm.poolId)
      : null;
    const poolTeams = selectedPool?.teams
      ?.map((entry) => entry?.team)
      .filter((team) => team?.id)
      .map((team) => ({
        id: team.id,
        name: team.name || team.short_name || "Unnamed team",
        short_name: team.short_name || null,
      }));
    return poolTeams?.length ? poolTeams : teamOptions;
  }, [normalizedEditForm.poolId, poolOptions, teamOptions]);
  const startingTeamOptions = useMemo(() => {
    const selected = [createForm.teamAId, createForm.teamBId].filter(Boolean);
    return selected
      .map((teamId) => createTeamOptions.find((team) => team.id === teamId))
      .filter(Boolean);
  }, [createForm.teamAId, createForm.teamBId, createTeamOptions]);
  const editStartingTeamOptions = useMemo(() => {
    const selected = [normalizedEditForm.teamAId, normalizedEditForm.teamBId].filter(Boolean);
    return selected
      .map((teamId) => editTeamOptions.find((team) => team.id === teamId))
      .filter(Boolean);
  }, [normalizedEditForm.teamAId, normalizedEditForm.teamBId, editTeamOptions]);
  // A match's scorekeeper whose event link has lapsed is not in `linkedUsers`;
  // without this the box would read "Unassigned" although one is stored.
  const [lapsedScorekeeper, setLapsedScorekeeper] = useState(null);
  const editScorekeeperId = normalizedEditForm.scorekeeperId;
  const editScorekeeperIsLinked = (linkedUsers || []).some((user) => user?.id === editScorekeeperId);
  useEffect(() => {
    if (!editScorekeeperId || editScorekeeperIsLinked) return undefined;
    let active = true;
    getProfileNameById(editScorekeeperId).then((name) => {
      if (active) setLapsedScorekeeper({ id: editScorekeeperId, name });
    });
    return () => {
      active = false;
    };
  }, [editScorekeeperId, editScorekeeperIsLinked]);
  const scorekeeperOptions = useMemo(() => {
    const options = (linkedUsers || [])
      .filter((user) => user?.id)
      .map((user) => ({
        id: user.id,
        label: user.fullName || user.email || "Linked user",
        email: user.email || "",
      }));
    if (
      editScorekeeperId &&
      !editScorekeeperIsLinked &&
      lapsedScorekeeper?.id === editScorekeeperId
    ) {
      options.push({
        id: editScorekeeperId,
        label: `${displayProfileName({ fullName: lapsedScorekeeper.name }, "Former crew member")} (no longer linked)`,
        email: "",
      });
    }
    return options.sort((a, b) => a.label.localeCompare(b.label));
  }, [linkedUsers, editScorekeeperId, editScorekeeperIsLinked, lapsedScorekeeper]);
  const venueOptions = useMemo(() => {
    const lookup = new Map();
    (eventSummary?.venues || []).forEach((venue) => {
      if (venue?.id) lookup.set(venue.id, venue);
    });
    (overview.matches || []).forEach((match) => {
      if (match?.venue?.id && !lookup.has(match.venue.id)) {
        lookup.set(match.venue.id, {
          id: match.venue.id,
          name: match.venue.name || "Venue",
          city: match.venue.city || null,
          location: match.venue.location || null,
        });
      }
    });
    const compare = (a, b) =>
      (a || "").localeCompare(b || "", undefined, { sensitivity: "base" });
    return Array.from(lookup.values()).sort(
      (a, b) =>
        compare(a.city, b.city) || compare(a.location, b.location) || compare(a.name, b.name),
    );
  }, [eventSummary, overview.matches]);
  const statusOptions = useMemo(() => {
    if (!normalizedEditForm.status || MATCH_STATUS_OPTIONS.includes(normalizedEditForm.status)) {
      return MATCH_STATUS_OPTIONS;
    }

    return [normalizedEditForm.status, ...MATCH_STATUS_OPTIONS];
  }, [normalizedEditForm.status]);
  const createStatusOptions = useMemo(() => {
    if (!createForm.status || MATCH_STATUS_OPTIONS.includes(createForm.status)) {
      return MATCH_STATUS_OPTIONS;
    }

    return [createForm.status, ...MATCH_STATUS_OPTIONS];
  }, [createForm.status]);
  const divisionLookup = useMemo(
    () => new Map(divisionOptions.map((division) => [division.id, division.name])),
    [divisionOptions],
  );
  const poolLookup = useMemo(
    () =>
      new Map(
        poolOptions.map((pool) => [pool.id, { name: pool.name, divisionName: pool.divisionName }]),
      ),
    [poolOptions],
  );
  const scheduleRows = useMemo(
    () =>
      (overview.matches || [])
        .map((match) => ({
          ...match,
          scheduleValues: getScheduleRowValues(match, divisionLookup, poolLookup),
        }))
        .sort((left, right) => compareScheduleValues(left.scheduleValues, right.scheduleValues)),
    [divisionLookup, overview.matches, poolLookup],
  );
  const scheduleFilterOptions = useMemo(() => {
    const optionMaps = SCHEDULE_FILTER_FIELDS.reduce(
      (acc, field) => ({ ...acc, [field.key]: new Map() }),
      {},
    );

    scheduleRows.forEach((match) => {
      const values = match.scheduleValues;
      optionMaps.date.set(values.date, values.dateLabel);
      optionMaps.time.set(values.time, values.timeLabel);
      optionMaps.venue.set(values.venue, values.venue);
      optionMaps.division.set(values.division, values.division);
      optionMaps.status.set(values.status, values.status);
      ["teamA", "teamB"].forEach((key) => optionMaps.team.set(values[key], values[key]));
      ["scoreA", "scoreB"].forEach((key) => optionMaps.score.set(values[key], values[key]));
      ["spiritA", "spiritB"].forEach((key) =>
        optionMaps.spirit.set(values[key], values[key] === "-" ? "None" : values[key]),
      );
      optionMaps.captain.set(values.captain, values.captain);
    });

    return {
      date: Array.from(optionMaps.date.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => {
          if (a.value === "TBD") return 1;
          if (b.value === "TBD") return -1;
          return a.value.localeCompare(b.value);
        }),
      time: Array.from(optionMaps.time.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => {
          if (a.value === "TBD") return 1;
          if (b.value === "TBD") return -1;
          return a.value.localeCompare(b.value);
        }),
      venue: Array.from(optionMaps.venue.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      division: Array.from(optionMaps.division.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      status: Array.from(optionMaps.status.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      team: Array.from(optionMaps.team.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => {
          if (a.value === "TBD") return 1;
          if (b.value === "TBD") return -1;
          return a.label.localeCompare(b.label);
        }),
      score: Array.from(optionMaps.score.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => {
          if (a.value === "-") return 1;
          if (b.value === "-") return -1;
          return Number(a.value) - Number(b.value);
        }),
      spirit: Array.from(optionMaps.spirit.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => {
          if (a.value === "-") return 1;
          if (b.value === "-") return -1;
          return Number(a.value) - Number(b.value);
        }),
      captain: Array.from(optionMaps.captain.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    };
  }, [scheduleRows]);
  const excludedValueSets = useMemo(
    () =>
      SCHEDULE_FILTER_FIELDS.reduce(
        (acc, field) => ({ ...acc, [field.key]: new Set(scheduleFilters[field.key] || []) }),
        {},
      ),
    [scheduleFilters],
  );
  const filteredMatches = useMemo(() => {
    return scheduleRows.filter((match) =>
      SCHEDULE_FILTER_FIELDS.every((field) => {
        const excluded = excludedValueSets[field.key];
        if (field.sides) {
          return field.sides.some((key) => !excluded.has(match.scheduleValues[key]));
        }
        return !excluded.has(match.scheduleValues[field.key]);
      }),
    );
  }, [scheduleRows, excludedValueSets]);
  const hasActiveScheduleFilters = useMemo(
    () => Object.values(scheduleFilters).some((values) => (values || []).length > 0),
    [scheduleFilters],
  );
  const scheduleRowsLabel = loading
    ? "Loading"
    : hasActiveScheduleFilters
      ? `${filteredMatches.length} of ${totalMatches} rows`
      : `${totalMatches} rows`;

  const handleToggleScheduleFilterValue = useCallback((fieldKey, value) => {
    setScheduleFilters((prev) => {
      const excluded = prev[fieldKey] || [];
      return {
        ...prev,
        [fieldKey]: excluded.includes(value)
          ? excluded.filter((entry) => entry !== value)
          : [...excluded, value],
      };
    });
  }, []);

  const handleSelectAllScheduleFilterValues = useCallback((fieldKey) => {
    setScheduleFilters((prev) => ({ ...prev, [fieldKey]: [] }));
  }, []);

  const handleSelectNoScheduleFilterValues = useCallback((fieldKey, options) => {
    setScheduleFilters((prev) => ({ ...prev, [fieldKey]: options.map((option) => option.value) }));
  }, []);

  const closeScheduleFilterMenu = useCallback(() => setOpenFilterKey(""), []);

  const openMatchCreator = () => {
    if (!selectedEventId) return;
    setCreateForm(createEmptyMatchCreateForm());
    setCreateError("");
    setCreatingMatch(true);
  };

  const closeMatchCreator = () => {
    if (createSaving) return;
    setCreatingMatch(false);
    setCreateForm(createEmptyMatchCreateForm());
    setCreateError("");
  };

  const handleCreateField = (field, value) => {
    setCreateForm((prev) => {
      if (field === "divisionId") {
        const poolStillAvailable = value && poolOptions.some((pool) => pool.id === prev.poolId && pool.divisionId === value);
        return {
          ...prev,
          divisionId: value,
          poolId: poolStillAvailable ? prev.poolId : "",
        };
      }

      if (field === "poolId") {
        const selectedPool = poolOptions.find((pool) => pool.id === value);
        const allowedTeamIds = selectedPool
          ? new Set(selectedPool.teams.map((entry) => entry?.team?.id).filter(Boolean))
          : null;
        return {
          ...prev,
          poolId: value,
          divisionId: selectedPool?.divisionId || prev.divisionId,
          teamAId: allowedTeamIds && !allowedTeamIds.has(prev.teamAId) ? "" : prev.teamAId,
          teamBId: allowedTeamIds && !allowedTeamIds.has(prev.teamBId) ? "" : prev.teamBId,
          startingTeamId: allowedTeamIds && !allowedTeamIds.has(prev.startingTeamId) ? "" : prev.startingTeamId,
        };
      }

      if (field === "teamAId" || field === "teamBId") {
        const nextForm = { ...prev, [field]: value };
        if (nextForm.startingTeamId && ![nextForm.teamAId, nextForm.teamBId].includes(nextForm.startingTeamId)) {
          nextForm.startingTeamId = "";
        }
        return nextForm;
      }

      return { ...prev, [field]: value };
    });
  };

  const openMatchEditor = (match) => {
    setEditingMatch(match);
    matchHasLogRows(match?.id).then((hasLog) => {
      setEditLogCheck({ matchId: match?.id ?? null, hasLog });
    });
    setEditForm(buildEditForm(match));
    setEditError("");
    setEditDeleting(false);
  };

  const closeMatchEditor = () => {
    if (editSaving || editDeleting) return;
    setEditingMatch(null);
    setEditForm(createEmptyMatchEditForm());
    setEditError("");
    setEditDeleting(false);
  };

  const handleEditField = (field, value) => {
    setEditForm((prev) => {
      const nextForm = normalizeEditForm(prev);

      if (field === "divisionId") {
        const poolStillAvailable = value && poolOptions.some((pool) => pool.id === nextForm.poolId && pool.divisionId === value);
        return {
          ...nextForm,
          divisionId: value,
          poolId: poolStillAvailable ? nextForm.poolId : "",
        };
      }

      if (field === "poolId") {
        const selectedPool = poolOptions.find((pool) => pool.id === value);
        const allowedTeamIds = selectedPool
          ? new Set(selectedPool.teams.map((entry) => entry?.team?.id).filter(Boolean))
          : null;
        const updatedForm = {
          ...nextForm,
          poolId: value,
          divisionId: selectedPool?.divisionId || nextForm.divisionId,
          teamAId: allowedTeamIds && !allowedTeamIds.has(nextForm.teamAId) ? "" : nextForm.teamAId,
          teamBId: allowedTeamIds && !allowedTeamIds.has(nextForm.teamBId) ? "" : nextForm.teamBId,
          startingTeamId: allowedTeamIds && !allowedTeamIds.has(nextForm.startingTeamId) ? "" : nextForm.startingTeamId,
        };
        return updatedForm;
      }

      if (field === "teamAId" || field === "teamBId") {
        nextForm[field] = value;
        if (nextForm.startingTeamId && ![nextForm.teamAId, nextForm.teamBId].includes(nextForm.startingTeamId)) {
          nextForm.startingTeamId = "";
        }
        // A confirmation belongs to the team that gave it, not to the slot.
        const side = field === "teamAId" ? "teamA" : "teamB";
        nextForm[`${side}Confirmed`] = false;
        // A hand-picked team on a bracket game is kept by default (it is only
        // acted on when the match is linked to a bracket game).
        nextForm.keepBracketTeams = true;
        return nextForm;
      }

      return { ...nextForm, [field]: value };
    });
  };

  const handleSpiritField = (teamKey, categoryKey, value) => {
    setEditForm((prev) => ({
      ...normalizeEditForm(prev),
      spiritScores: {
        ...normalizeEditForm(prev).spiritScores,
        [teamKey]: {
          ...normalizeEditForm(prev).spiritScores[teamKey],
          [categoryKey]: value,
        },
      },
    }));
  };

  const handleSaveMatchCreate = async (event) => {
    event.preventDefault();
    if (!selectedEventId || createSaving) return;

    setCreateSaving(true);
    setCreateError("");

    try {
      const form = createForm || createEmptyMatchCreateForm();

      if (form.teamAId && form.teamBId && form.teamAId === form.teamBId) {
        throw new Error("Team A and Team B must be different teams.");
      }

      const startTime = buildStartTime(form.date, form.time);
      const scoreA = normalizeMatchScore(form.scoreA, "Team A score");
      const scoreB = normalizeMatchScore(form.scoreB, "Team B score");
      const confirmedAt = form.captainsConfirmed
        ? form.confirmedDate || form.confirmedTime
          ? buildStartTime(form.confirmedDate, form.confirmedTime)
          : new Date().toISOString()
        : null;
      const mediaLink = buildCreateMediaLink(form);

      await createMatch({
        eventId: selectedEventId,
        divisionId: form.divisionId,
        poolId: form.poolId,
        venueId: form.venueId,
        teamAId: form.teamAId,
        teamBId: form.teamBId,
        startingTeamId: form.startingTeamId,
        abbaPattern: form.abbaPattern,
        status: form.status,
        startTime,
        scoreA,
        scoreB,
        captainsConfirmed: form.captainsConfirmed,
        confirmedAt,
        teamAConfirmedAt: confirmedAt,
        teamBConfirmedAt: confirmedAt,
        scorekeeperId: form.scorekeeperId,
        mediaLink,
        mediaProvider: form.mediaProvider,
        mediaUrl: form.mediaUrl,
        mediaStatus: form.mediaStatus,
        hasMedia: form.hasMedia || Boolean(mediaLink),
      });

      invalidateTournamentOverview(selectedEventId);
      await loadOverview({ forceRefresh: true });
      setCreatingMatch(false);
      setCreateForm(createEmptyMatchCreateForm());
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Unable to create match.");
    } finally {
      setCreateSaving(false);
    }
  };

  const handleSaveMatchEdit = async (event) => {
    event.preventDefault();
    if (!editingMatch?.id) return;
    if (editDeleting) return;

    setEditSaving(true);
    setEditError("");

    try {
      const form = normalizeEditForm(editForm);

      if (form.teamAId && form.teamBId && form.teamAId === form.teamBId) {
        throw new Error("Team A and Team B must be different teams.");
      }

      const startTime = buildStartTime(form.date, form.time);
      const scoreA = normalizeMatchScore(form.scoreA, "Team A score");
      const scoreB = normalizeMatchScore(form.scoreB, "Team B score");
      // A spirit score is sent only when the director changed it, so saving a
      // match never resubmits (or makes final) a score nobody touched.
      const loadedSpirit = buildEditForm(editingMatch).spiritScores;
      const spiritScoresA = getChangedSpiritScores(
        form.spiritScores.teamA,
        loadedSpirit.teamA,
        getTeamOptionName(teamOptions, form.teamAId, "Team A"),
      );
      const spiritScoresB = getChangedSpiritScores(
        form.spiritScores.teamB,
        loadedSpirit.teamB,
        getTeamOptionName(teamOptions, form.teamBId, "Team B"),
      );
      const existingConfirmations = getTeamConfirmations(editingMatch);
      const teamAConfirmation = resolveTeamConfirmation(
        form.teamAConfirmed,
        existingConfirmations.teamA,
        editingMatch.team_a_confirmed_by,
      );
      const teamBConfirmation = resolveTeamConfirmation(
        form.teamBConfirmed,
        existingConfirmations.teamB,
        editingMatch.team_b_confirmed_by,
      );
      // The result is confirmed only when both sides are, exactly as the
      // captain portal's confirm function decides it. confirmed_at keeps an
      // existing value (other pages use it as a timestamp) and otherwise takes
      // the later of the two confirmations.
      const captainsConfirmed = Boolean(teamAConfirmation.at && teamBConfirmation.at);
      const confirmedAt = captainsConfirmed
        ? (editingMatch.captains_confirmed && editingMatch.confirmed_at) ||
          (new Date(teamAConfirmation.at) > new Date(teamBConfirmation.at)
            ? teamAConfirmation.at
            : teamBConfirmation.at)
        : null;
      const mediaLink = buildCreateMediaLink(form, editingMatch.media_link || null);

      await updateMatch(editingMatch.id, {
        divisionId: form.divisionId,
        poolId: form.poolId,
        startTime,
        venueId: form.venueId,
        status: form.status,
        teamAId: form.teamAId,
        teamBId: form.teamBId,
        scoreA,
        scoreB,
        captainsConfirmed,
        confirmedAt,
        teamAConfirmedAt: teamAConfirmation.at,
        teamAConfirmedBy: teamAConfirmation.by,
        teamBConfirmedAt: teamBConfirmation.at,
        teamBConfirmedBy: teamBConfirmation.by,
        scorekeeperId: form.scorekeeperId,
        startingTeamId: form.startingTeamId,
        abbaPattern: form.abbaPattern,
        mediaLink,
      });

      // Keep a director's teams on a bracket game that has not started: its
      // sources become these fixed teams, so playoff resolution leaves them.
      if (
        editBracketNode?.id &&
        form.keepBracketTeams &&
        form.teamAId &&
        form.teamBId &&
        isPendingStatus(form.status) &&
        !(
          isNodePinned(editBracketNode) &&
          editBracketNode.source_a?.teamId === form.teamAId &&
          editBracketNode.source_b?.teamId === form.teamBId
        )
      ) {
        try {
          await pinBracketNodeTeams(editBracketNode.id, {
            teamAId: form.teamAId,
            teamAName: getTeamOptionName(teamOptions, form.teamAId, "Team A"),
            teamBId: form.teamBId,
            teamBName: getTeamOptionName(teamOptions, form.teamBId, "Team B"),
          });
        } catch (pinError) {
          throw new Error(
            `The match was saved, but its bracket game could not be set to keep these teams, so playoff resolution may change them. ${
              pinError instanceof Error ? pinError.message : ""
            }`.trim(),
            { cause: pinError },
          );
        }
      }

      const spiritEntries = [];
      if (spiritScoresA && form.teamAId) {
        spiritEntries.push({ ratedTeamId: form.teamAId, scores: spiritScoresA });
      }
      if (spiritScoresB && form.teamBId) {
        spiritEntries.push({ ratedTeamId: form.teamBId, scores: spiritScoresB });
      }
      if (spiritEntries.length) {
        await saveTournamentDirectorSpiritScores(editingMatch.id, spiritEntries);
      }

      // MVPs: every award of the event is sent for each team, so a removed
      // pick deletes it. A team swapped out of the match loses its MVPs here.
      if (editMvp.matchId === editingMatch.id && editMvp.categories.length) {
        const fullSelection = (teamId) =>
          Object.fromEntries(
            editMvp.categories.map(({ key }) => [key, editMvp.selection[teamId]?.[key] || ""]),
          );
        const clearAll = Object.fromEntries(editMvp.categories.map(({ key }) => [key, ""]));
        try {
          for (const teamId of [form.teamAId, form.teamBId].filter(Boolean)) {
            await saveOfficialMatchMvps(editingMatch.id, teamId, fullSelection(teamId));
          }
          const removedTeams = [editingMatch.team_a?.id, editingMatch.team_b?.id].filter(
            (teamId) => teamId && teamId !== form.teamAId && teamId !== form.teamBId,
          );
          for (const teamId of removedTeams) {
            await saveOfficialMatchMvps(editingMatch.id, teamId, clearAll);
          }
        } catch (mvpError) {
          throw new Error(
            `The match was saved, but the MVPs were not. ${mvpError instanceof Error ? mvpError.message : ""}`.trim(),
            { cause: mvpError },
          );
        }
      }

      invalidateTournamentOverview(selectedEventId);
      await loadOverview({ forceRefresh: true });
      setEditingMatch(null);
      setEditForm(createEmptyMatchEditForm());
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Unable to update match.");
    } finally {
      setEditSaving(false);
    }
  };

  const handleDeleteMatch = async () => {
    if (!editingMatch?.id) return;

    const confirmed = window.confirm(
      `Delete ${editingMatch.displayTeamA} vs ${editingMatch.displayTeamB}? This cannot be undone.`,
    );
    if (!confirmed) return;

    setEditDeleting(true);
    setEditError("");

    try {
      await deleteMatch(editingMatch.id);
      invalidateTournamentOverview(selectedEventId);
      await loadOverview({ forceRefresh: true });
      setEditingMatch(null);
      setEditForm(createEmptyMatchEditForm());
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Unable to delete match.");
    } finally {
      setEditDeleting(false);
    }
  };

  return (
    <div className="space-y-3">
      <Card variant="light" className="space-y-3 p-4">
        <SectionHeader
          title="Overview"
          action={
            <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setBulkRosterOpen(true)}
              className="sc-button"
              disabled={!selectedEventId}
            >
              Bulk add players
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!selectedEventId) return;
                invalidateTournamentOverview(selectedEventId);
                await loadOverview({ forceRefresh: true });
              }}
              className="sc-button"
            >
              Refresh overview
            </button>
            </div>
          }
        />
        <div className="grid gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Event</p>
            <select
              value={selectedEventId}
              onChange={(event) => setSelectedEventId(event.target.value)}
              className={`${LIGHT_INPUT_CLASS} mt-2 w-full appearance-none`}
            >
              {!eventOptionsReady ? <option value="">Loading access...</option> : null}
              {eventOptionsReady && accessibleEvents.length === 0 ? (
                <option value="">No accessible events</option>
              ) : null}
              {accessibleEvents.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {selectedEvent ? (
          // Event facts and match counts as flat rows in this one card,
          // separated by rules rather than boxes of their own.
          <div className="border-t border-light-edge/15 pt-3">
            <dl className="grid gap-3 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-light-edge/15">
              <div className="min-w-0 sm:pr-4">
                <dt className={OVERVIEW_LABEL}>Tournament</dt>
                <dd className="mt-1 text-lg font-semibold">{selectedEvent.name}</dd>
                <dd className="mt-0.5 text-sm text-[var(--sc-surface-light-ink)]/70">
                  {selectedEvent.location || "Location not set"} · {formatEventStatus(selectedEvent.status)}
                </dd>
              </div>
              <div className="min-w-0 sm:px-4">
                <dt className={OVERVIEW_LABEL}>Dates</dt>
                <dd className="mt-1 text-lg font-semibold">{dateRangeLabel}</dd>
                <dd className="mt-0.5 text-sm text-[var(--sc-surface-light-ink)]/70">
                  {divisionCount} divisions, {venueCount} venues
                </dd>
              </div>
              <div className="min-w-0 sm:pl-4">
                <dt className={OVERVIEW_LABEL}>Participation</dt>
                <dd className="mt-1 text-lg font-semibold">{summary?.uniqueTeamCount || 0} teams</dd>
                <dd className="mt-0.5 text-sm text-[var(--sc-surface-light-ink)]/70">{totalMatches} matches loaded</dd>
              </div>
            </dl>
          </div>
        ) : null}
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-y-3 border-t border-light-edge/15 pt-3">
          <SummaryMetric label="Matches" value={totalMatches} />
          <SummaryMetric
            label="Completed"
            value={summary?.completedMatches || 0}
            detail={`of ${totalMatches}`}
          />
          <SummaryMetric
            label="Live"
            value={summary?.liveMatches || 0}
            detail={`of ${totalMatches}`}
          />
          <SummaryMetric
            label="Scheduled"
            value={summary?.scheduledMatches || 0}
            detail={`of ${totalMatches}`}
          />
          <SummaryMetric
            label="Captain confirmed"
            value={summary?.confirmedMatches || 0}
            detail={`of ${totalMatches}`}
          />
        </dl>
        {error ? (
          <Panel variant="light" className="border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
            {error}
          </Panel>
        ) : null}
      </Card>

      <Card variant="light" className="space-y-3 p-4 pb-0">
        <SectionHeader
          title="Chronological schedule"
          action={
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              {SCHEDULE_FILTER_FIELDS.map((field) => {
                const options = scheduleFilterOptions[field.key] || [];
                return (
                  <ScheduleFilterMenu
                    key={field.key}
                    field={field}
                    options={options}
                    excludedValues={scheduleFilters[field.key]}
                    isOpen={openFilterKey === field.key}
                    onToggleOpen={() =>
                      setOpenFilterKey((prev) => (prev === field.key ? "" : field.key))
                    }
                    onClose={closeScheduleFilterMenu}
                    onToggleValue={(value) => handleToggleScheduleFilterValue(field.key, value)}
                    onSelectAll={() => handleSelectAllScheduleFilterValues(field.key)}
                    onSelectNone={() => handleSelectNoScheduleFilterValues(field.key, options)}
                  />
                );
              })}
              {hasActiveScheduleFilters ? (
                <button
                  type="button"
                  onClick={() => setScheduleFilters(createEmptyScheduleFilters())}
                  className="sc-button"
                >
                  Clear
                </button>
              ) : null}
              <Chip variant="ghost" className="text-xs uppercase tracking-wide text-[var(--sc-surface-light-ink)]/80">
                {scheduleRowsLabel}
              </Chip>
              <button
                type="button"
                onClick={openMatchCreator}
                className="sc-button bg-light-primary text-white"
                disabled={!selectedEventId}
              >
                + Match
              </button>
            </div>
          }
        />
        <div className="-mx-4 overflow-hidden rounded-b-[inherit] border-t border-[var(--sc-surface-light-border)]">
          {loading && overview.matches.length === 0 ? (
            <p className="px-4 py-3 text-sm text-[var(--sc-surface-light-ink)]/70">Loading overview...</p>
          ) : overview.matches.length === 0 ? (
            <p className="px-4 py-3 text-sm text-[var(--sc-surface-light-ink)]/70">No matches found for this event.</p>
          ) : filteredMatches.length === 0 ? (
            <p className="px-4 py-3 text-sm text-[var(--sc-surface-light-ink)]/70">No matches match the current filters.</p>
          ) : (
            <div className="overflow-auto">
            <table className="min-w-full table-auto divide-y divide-[var(--sc-surface-light-border)] text-sm">
              <thead className="sticky top-0 z-10 bg-light-tint">
                <tr>
                  {[
                    { key: "date", label: "Date", mobileLabel: "Date / Time" },
                    { key: "division", label: "Division", mobileLabel: "Division / Venue" },
                    { key: "status", label: "Status", divider: true },
                    { key: "teamA", label: "Team A", align: "text-right", divider: true },
                    { key: "score", label: "Score", align: "text-center" },
                    { key: "teamB", label: "Team B" },
                    { key: "spirit", label: "Spirit", divider: true },
                    { key: "captain", label: "Captain" },
                    { key: "actions", label: "" },
                  ].map((column) => (
                    <th
                      key={column.key}
                      className={`whitespace-nowrap px-2 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-[var(--sc-surface-light-ink)]/55 first:pl-4 last:pr-4 ${
                        column.align || "text-left"
                      } ${column.divider ? "border-l border-[var(--sc-surface-light-border)]/60" : ""}`}
                    >
                      {column.mobileLabel ? (
                        <>
                          <span className="sm:hidden">{column.mobileLabel}</span>
                          <span className="hidden sm:inline">{column.label}</span>
                        </>
                      ) : (
                        column.label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sc-surface-light-border)]/70 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4">
                {filteredMatches.map((match, index) => {
                  const { date, time } = formatDateParts(match.start_time || match.confirmed_at);
                  return (
                    <tr
                      key={match.id}
                      className={`cursor-pointer transition hover:bg-light-tint ${index % 2 === 0 ? "bg-white" : "bg-light-zebra"}`}
                      onClick={() => navigate(matchPath(match.id))}
                    >
                      <td className="whitespace-nowrap px-2 py-1.5 text-[var(--sc-surface-light-ink)]">
                        <div className="flex flex-col items-start gap-px sm:flex-row sm:items-baseline sm:gap-2">
                          <span className="font-semibold leading-tight">{date}</span>
                          <span className="text-xs font-medium leading-tight tabular-nums text-[var(--sc-surface-light-ink)]/55">
                            {time}
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-[var(--sc-surface-light-ink)]">
                        <div className="flex flex-col items-start gap-px sm:flex-row sm:items-baseline sm:gap-2">
                          <span className="font-semibold leading-tight">{match.scheduleValues.division}</span>
                          <span className="text-xs leading-tight text-[var(--sc-surface-light-ink)]/55">
                            {match.displayVenue}
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap border-l border-[var(--sc-surface-light-border)]/60 px-2 py-1.5 text-[var(--sc-surface-light-ink)]">
                        <span
                          className={`inline-flex rounded-full border px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide ${getStatusBadgeClass(match.status)}`}
                        >
                          {match.status
                            ? isForfeitStatus(match.status)
                              ? "Forfeit"
                              : toDisplayStatusWord(match.status)
                            : "Unknown"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap border-l border-[var(--sc-surface-light-border)]/60 px-2 py-1.5 text-right font-medium text-[var(--sc-surface-light-ink)]">
                        {match.displayTeamA}
                      </td>
                      <td className="whitespace-nowrap py-1.5 pl-1.5 pr-0.5 text-center">
                        <span
                          className={`inline-flex min-w-[1.85rem] justify-center rounded-l-md border-y border-l border-[var(--sc-surface-light-border)]/70 bg-light-tint px-1.5 py-0.5 tabular-nums ${
                            (match.score_a ?? 0) >= (match.score_b ?? 0)
                              ? "font-bold text-[var(--sc-surface-light-ink)]"
                              : "font-medium text-[var(--sc-surface-light-ink)]/55"
                          }`}
                        >
                          {match.score_a ?? 0}
                        </span>
                        <span
                          className={`inline-flex min-w-[1.85rem] justify-center rounded-r-md border-y border-r border-[var(--sc-surface-light-border)]/70 bg-light-tint px-1.5 py-0.5 tabular-nums ${
                            (match.score_b ?? 0) >= (match.score_a ?? 0)
                              ? "font-bold text-[var(--sc-surface-light-ink)]"
                              : "font-medium text-[var(--sc-surface-light-ink)]/55"
                          }`}
                        >
                          {match.score_b ?? 0}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-medium text-[var(--sc-surface-light-ink)]">
                        {match.displayTeamB}
                      </td>
                      <td className="whitespace-nowrap border-l border-[var(--sc-surface-light-border)]/60 px-2 py-1.5 text-[var(--sc-surface-light-ink)]">
                        {match.spiritScoreA !== null || match.spiritScoreB !== null ? (
                          <span
                            title={`Spirit received: ${match.displayTeamA} ${match.spiritScoreA ?? "-"}, ${match.displayTeamB} ${match.spiritScoreB ?? "-"}`}
                            className="inline-flex items-center gap-1 rounded-full bg-light-tint px-1.5 py-0.5 font-semibold tabular-nums"
                          >
                            <span>{match.spiritScoreA ?? "-"}</span>
                            <span className="text-xs text-[var(--sc-surface-light-ink)]/45">/</span>
                            <span>{match.spiritScoreB ?? "-"}</span>
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full bg-slate-100 px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                            -
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5">
                        <span
                          className={`inline-flex rounded-full px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide ${
                            getConfirmationLabel(match) === "Yes"
                              ? "bg-emerald-100 text-emerald-800"
                              : getConfirmationLabel(match) === "1/2"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-slate-200 text-slate-700"
                          }`}
                          title="Captain confirmations"
                        >
                          {getConfirmationLabel(match)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            openMatchEditor(match);
                          }}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--sc-surface-light-border)] bg-white text-[var(--sc-surface-light-ink)] transition hover:bg-light-tint focus:outline-none focus:ring-2 focus:ring-light-primary/40"
                          aria-label={`Edit match ${match.displayTeamA} vs ${match.displayTeamB}`}
                          title="Edit match"
                        >
                          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none">
                            <path
                              d="M4 14.5V16h1.5l8.85-8.85-1.5-1.5L4 14.5Z"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinejoin="round"
                            />
                            <path
                              d="m12.4 4.6 1-1a1.4 1.4 0 0 1 2 2l-1 1"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                            />
                          </svg>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          )}
        </div>
      </Card>

      {bulkRosterOpen && selectedEventId ? (
        <BulkRosterDialog
          eventId={selectedEventId}
          eventName={selectedEvent?.name || ""}
          onClose={() => {
            setBulkRosterOpen(false);
            invalidateTournamentOverview(selectedEventId);
            loadOverview({ forceRefresh: true });
          }}
        />
      ) : null}

      {creatingMatch ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 px-3 py-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="td-create-match-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeMatchCreator();
            }
          }}
        >
          <Card
            as="form"
            variant="light"
            className="relative max-h-[94vh] w-full max-w-3xl overflow-auto p-4"
            onSubmit={handleSaveMatchCreate}
          >
            <button
              type="button"
              onClick={closeMatchCreator}
              className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--sc-surface-light-border)] bg-white text-[var(--sc-surface-light-ink)] transition hover:bg-light-tint"
              disabled={createSaving}
              aria-label="Close create match"
              title="Close"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>

            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--sc-surface-light-border)] pb-3 pr-10">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/60">Create match</p>
                <h3 id="td-create-match-title" className="text-lg font-bold text-[var(--sc-surface-light-ink)]">
                  {selectedEvent?.name || "Selected event"}
                </h3>
                <p className="mt-1 break-all text-xs text-[var(--sc-surface-light-ink)]/65">
                  Event ID: {selectedEventId}
                </p>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-3">
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Event</span>
                <select value={selectedEventId} disabled className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}>
                  <option value={selectedEventId}>{selectedEvent?.name || selectedEventId}</option>
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Division</span>
                <select
                  value={createForm.divisionId}
                  onChange={(event) => handleCreateField("divisionId", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  <option value="">Unassigned</option>
                  {divisionOptions.map((division) => (
                    <option key={division.id} value={division.id}>
                      {division.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Pool</span>
                <select
                  value={createForm.poolId}
                  onChange={(event) => handleCreateField("poolId", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  <option value="">Unassigned</option>
                  {createPoolOptions.map((pool) => (
                    <option key={pool.id} value={pool.id}>
                      {pool.divisionName} - {pool.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Venue</span>
                <select
                  value={createForm.venueId}
                  onChange={(event) => handleCreateField("venueId", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  <option value="">Unassigned</option>
                  {venueOptions.map((venue) => (
                    <option key={venue.id} value={venue.id}>
                      {formatVenueLabel(venue)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Date</span>
                <input
                  type="date"
                  value={createForm.date}
                  onChange={(event) => handleCreateField("date", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                />
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Time</span>
                <input
                  type="time"
                  value={createForm.time}
                  onChange={(event) => handleCreateField("time", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                />
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Status</span>
                <select
                  value={createForm.status}
                  onChange={(event) => handleCreateField("status", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  {createStatusOptions.map((status) => (
                    <option key={status} value={status}>
                      {describeStatusOption(
                        status,
                        teamOptions.find((team) => team.id === createForm.teamAId)?.name,
                        teamOptions.find((team) => team.id === createForm.teamBId)?.name,
                      )}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Scorekeeper</span>
                <select
                  value={createForm.scorekeeperId}
                  onChange={(event) => handleCreateField("scorekeeperId", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  <option value="">Unassigned</option>
                  {scorekeeperOptions.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.email ? `${user.label} - ${user.email}` : user.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_5.5rem]">
                <label className="block min-w-0">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Team A</span>
                  <select
                    value={createForm.teamAId}
                    onChange={(event) => handleCreateField("teamAId", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                  >
                    <option value="">Unassigned</option>
                    {createTeamOptions.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.short_name ? `${team.short_name} - ${team.name}` : team.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Score</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    value={createForm.scoreA}
                    onChange={(event) => handleCreateField("scoreA", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full tabular-nums`}
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_5.5rem]">
                <label className="block min-w-0">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Team B</span>
                  <select
                    value={createForm.teamBId}
                    onChange={(event) => handleCreateField("teamBId", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                  >
                    <option value="">Unassigned</option>
                    {createTeamOptions.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.short_name ? `${team.short_name} - ${team.name}` : team.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Score</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    value={createForm.scoreB}
                    onChange={(event) => handleCreateField("scoreB", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full tabular-nums`}
                  />
                </label>
              </div>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Starting team</span>
                <select
                  value={createForm.startingTeamId}
                  onChange={(event) => handleCreateField("startingTeamId", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                >
                  <option value="">Unassigned</option>
                  {startingTeamOptions.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.short_name || team.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">ABBA pattern</span>
                <input
                  type="text"
                  value={createForm.abbaPattern}
                  onChange={(event) => handleCreateField("abbaPattern", event.target.value)}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                  placeholder="ABBA"
                />
              </label>
            </div>

            <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-3 rounded-lg border border-[var(--sc-surface-light-border)] bg-white p-3">
              <label className="flex items-center gap-3 text-sm font-semibold text-[var(--sc-surface-light-ink)]">
                <input
                  type="checkbox"
                  checked={createForm.captainsConfirmed}
                  onChange={(event) => handleCreateField("captainsConfirmed", event.target.checked)}
                  className="h-4 w-4"
                  style={{ accentColor: "var(--sc-light-primary)" }}
                />
                Both captains confirmed
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Confirmed date</span>
                <input
                  type="date"
                  value={createForm.confirmedDate}
                  onChange={(event) => handleCreateField("confirmedDate", event.target.value)}
                  disabled={!createForm.captainsConfirmed}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full disabled:bg-slate-100`}
                />
              </label>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Confirmed time</span>
                <input
                  type="time"
                  value={createForm.confirmedTime}
                  onChange={(event) => handleCreateField("confirmedTime", event.target.value)}
                  disabled={!createForm.captainsConfirmed}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full disabled:bg-slate-100`}
                />
              </label>
            </div>

            <div className="mt-3 space-y-3 rounded-lg border border-[var(--sc-surface-light-border)] bg-white p-3">
              <label className="flex items-center gap-3 text-sm font-semibold text-[var(--sc-surface-light-ink)]">
                <input
                  type="checkbox"
                  checked={createForm.hasMedia}
                  onChange={(event) => handleCreateField("hasMedia", event.target.checked)}
                  className="h-4 w-4"
                  style={{ accentColor: "var(--sc-light-primary)" }}
                />
                Has media
              </label>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-3">
                <label className="block">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Media provider</span>
                  <input
                    type="text"
                    value={createForm.mediaProvider}
                    onChange={(event) => handleCreateField("mediaProvider", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                    placeholder="youtube"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Media URL</span>
                  <input
                    type="url"
                    value={createForm.mediaUrl}
                    onChange={(event) => handleCreateField("mediaUrl", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                    placeholder="https://"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Media status</span>
                  <input
                    type="text"
                    value={createForm.mediaStatus}
                    onChange={(event) => handleCreateField("mediaStatus", event.target.value)}
                    className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                    placeholder="ready"
                  />
                </label>
              </div>
              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">Media link JSON</span>
                <textarea
                  value={createForm.mediaLinkJson}
                  onChange={(event) => handleCreateField("mediaLinkJson", event.target.value)}
                  rows={3}
                  className={`${LIGHT_INPUT_CLASS} mt-1 w-full font-mono text-xs`}
                  placeholder='{"primary":{"provider":"youtube","url":"https://...","status":"ready"}}'
                  spellCheck={false}
                />
              </label>
            </div>

            {createError ? (
              <Panel variant="light" className="mt-3 border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                {createError}
              </Panel>
            ) : null}

            <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-[var(--sc-surface-light-border)] pt-3">
              <button type="button" onClick={closeMatchCreator} className="sc-button" disabled={createSaving}>
                Cancel
              </button>
              <button type="submit" className="sc-button bg-light-primary text-white" disabled={createSaving}>
                {createSaving ? "Creating..." : "Create match"}
              </button>
            </div>
          </Card>
        </div>
      ) : null}

      {editingMatch ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 px-3 py-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="td-edit-match-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeMatchEditor();
            }
          }}
        >
          <Card
            as="form"
            variant="light"
            className="relative max-h-[94vh] w-full max-w-3xl overflow-auto p-4"
            onSubmit={handleSaveMatchEdit}
          >
            <button
              type="button"
              onClick={closeMatchEditor}
              className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full border border-[var(--sc-surface-light-border)] bg-white text-[var(--sc-surface-light-ink)] transition hover:bg-light-tint"
              disabled={editSaving || editDeleting}
              aria-label="Close edit match"
              title="Close"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
            <div className="border-b border-[var(--sc-surface-light-border)] pb-3 pr-10">
              <h3 id="td-edit-match-title" className="text-lg font-bold text-[var(--sc-surface-light-ink)]">
                {editingMatch.displayTeamA} vs {editingMatch.displayTeamB}
              </h3>
              <p className="mt-0.5 text-sm text-[var(--sc-surface-light-ink)]/70">
                {selectedEvent?.name || "Selected event"}
              </p>
              <p className="mt-0.5 break-all text-xs text-[var(--sc-surface-light-ink)]/55">
                Match ID: {editingMatch.id}
              </p>
            </div>

            {(() => {
              const teamAName = getTeamOptionName(teamOptions, normalizedEditForm.teamAId, "Team A");
              const teamBName = getTeamOptionName(teamOptions, normalizedEditForm.teamBId, "Team B");
              const teamFields = [
                { key: "A", teamField: "teamAId", scoreField: "scoreA", name: teamAName },
                { key: "B", teamField: "teamBId", scoreField: "scoreB", name: teamBName },
              ];
              const mvpTeams = [
                { teamId: normalizedEditForm.teamAId, name: teamAName },
                { teamId: normalizedEditForm.teamBId, name: teamBName },
              ];
              const showMvps = editMvp.matchId === editingMatch.id && editMvp.categories.length > 0;
              const mediaSummary = summariseMedia(normalizedEditForm.hasMedia, normalizedEditForm.mediaProvider);
              return (
                <>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    {teamFields.map(({ key, teamField, scoreField, name }) => (
                      <div
                        key={key}
                        className={`grid gap-2 ${
                          editMatchHasLog === true ? "grid-cols-[minmax(0,1fr)_3.5rem]" : "grid-cols-[minmax(0,1fr)_5rem]"
                        }`}
                      >
                        <label className="block min-w-0">
                          <span className={EDIT_FIELD_LABEL}>Team {key}</span>
                          <select
                            value={normalizedEditForm[teamField]}
                            onChange={(event) => handleEditField(teamField, event.target.value)}
                            className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                          >
                            <option value="">Unassigned</option>
                            {editTeamOptions.map((team) => (
                              <option key={team.id} value={team.id}>
                                {team.short_name ? `${team.short_name} - ${team.name}` : team.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block">
                          <span className={EDIT_FIELD_LABEL}>Score</span>
                          {/* Set by the match log: a plain text box, narrow and without
                              the number box's up and down arrows, so it reads as fixed. */}
                          <input
                            type={editMatchHasLog === true ? "text" : "number"}
                            min="0"
                            step="1"
                            inputMode="numeric"
                            value={normalizedEditForm[scoreField]}
                            onChange={(event) => handleEditField(scoreField, event.target.value)}
                            readOnly={editMatchHasLog === true}
                            title={editMatchHasLog === true ? "Set by the match log. Change it in Match corrections." : undefined}
                            className={`${LIGHT_INPUT_CLASS} mt-1 w-full tabular-nums ${editMatchHasLog === true ? "cursor-default text-center opacity-60" : ""}`}
                            aria-label={`${name} score`}
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                  {editMatchHasLog === true ? (
                    <p className="mt-1 text-xs text-[var(--sc-surface-light-ink)]/60">
                      The score is set by the match log. Change it in Match corrections.
                    </p>
                  ) : null}

                  {editBracketNode && isPendingStatus(normalizedEditForm.status) ? (
                    <div className="mt-3 rounded-lg border border-[var(--sc-surface-light-border)] px-3 py-2 text-sm text-[var(--sc-surface-light-ink)]">
                      {isNodePinned(editBracketNode) &&
                      editBracketNode.source_a?.teamId === normalizedEditForm.teamAId &&
                      editBracketNode.source_b?.teamId === normalizedEditForm.teamBId ? (
                        <p>
                          This is {editBracketNode.name || "a bracket game"}
                          {editBracketNode.bracket?.name ? ` in ${editBracketNode.bracket.name}` : ""}. Its teams are fixed,
                          so playoff resolution will not change them.
                        </p>
                      ) : (
                        <label className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={Boolean(normalizedEditForm.keepBracketTeams)}
                            onChange={(event) => handleEditField("keepBracketTeams", event.target.checked)}
                            disabled={!normalizedEditForm.teamAId || !normalizedEditForm.teamBId}
                          />
                          <span>
                            Keep these teams. This is {editBracketNode.name || "a bracket game"}
                            {editBracketNode.bracket?.name ? ` in ${editBracketNode.bracket.name}` : ""}, and playoff
                            resolution replaces the teams of a game that has not started. Ticked, the game is set to these
                            two teams and resolution leaves it alone. To undo, set its sources again on Playoff structure.
                          </span>
                        </label>
                      )}
                    </div>
                  ) : null}

                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Date</span>
                      <input
                        type="date"
                        value={normalizedEditForm.date}
                        onChange={(event) => handleEditField("date", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Time</span>
                      <input
                        type="time"
                        value={normalizedEditForm.time}
                        onChange={(event) => handleEditField("time", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Venue</span>
                      <select
                        value={normalizedEditForm.venueId}
                        onChange={(event) => handleEditField("venueId", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                      >
                        <option value="">Unassigned</option>
                        {venueOptions.map((venue) => (
                          <option key={venue.id} value={venue.id}>
                            {formatVenueLabel(venue)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Division</span>
                      <select
                        value={normalizedEditForm.divisionId}
                        onChange={(event) => handleEditField("divisionId", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                      >
                        <option value="">Unassigned</option>
                        {divisionOptions.map((division) => (
                          <option key={division.id} value={division.id}>
                            {division.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Pool</span>
                      <select
                        value={normalizedEditForm.poolId}
                        onChange={(event) => handleEditField("poolId", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                      >
                        <option value="">Unassigned</option>
                        {editPoolOptions.map((pool) => (
                          <option key={pool.id} value={pool.id}>
                            {pool.divisionName} - {pool.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Status</span>
                      <select
                        value={normalizedEditForm.status}
                        onChange={(event) => handleEditField("status", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                      >
                        {statusOptions.map((status) => (
                          <option key={status} value={status}>
                            {describeStatusOption(
                              status,
                              teamOptions.find((team) => team.id === normalizedEditForm.teamAId)?.name,
                              teamOptions.find((team) => team.id === normalizedEditForm.teamBId)?.name,
                            )}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Scorekeeper</span>
                      <select
                        value={normalizedEditForm.scorekeeperId}
                        onChange={(event) => handleEditField("scorekeeperId", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                      >
                        <option value="">Unassigned</option>
                        {scorekeeperOptions.map((user) => (
                          <option key={user.id} value={user.id}>
                            {user.email ? `${user.label} - ${user.email}` : user.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>Starting team</span>
                      <select
                        value={normalizedEditForm.startingTeamId}
                        onChange={(event) => handleEditField("startingTeamId", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full appearance-none`}
                      >
                        <option value="">Unassigned</option>
                        {editStartingTeamOptions.map((team) => (
                          <option key={team.id} value={team.id}>
                            {team.short_name || team.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className={EDIT_FIELD_LABEL}>ABBA pattern</span>
                      <input
                        type="text"
                        value={normalizedEditForm.abbaPattern}
                        onChange={(event) => handleEditField("abbaPattern", event.target.value)}
                        className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                        placeholder="ABBA"
                      />
                    </label>
                  </div>

                  <div className="mt-4">
                    <EditSection
                      title="Result confirmation"
                      summary={summariseConfirmation([
                        { name: teamAName, confirmed: normalizedEditForm.teamAConfirmed },
                        { name: teamBName, confirmed: normalizedEditForm.teamBConfirmed },
                      ])}
                    >
                      <div className="divide-y divide-light-edge/15 rounded-lg border border-light-edge/25 bg-white">
                        {[
                          { key: "teamA", name: teamAName },
                          { key: "teamB", name: teamBName },
                        ].map(({ key, name }) => {
                          const confirmed = normalizedEditForm[`${key}Confirmed`];
                          // Time is filled automatically: the standing confirmation's
                          // time, or "on save" for a fresh tick.
                          const existingAt = getTeamConfirmations(editingMatch)[key];
                          const stamp = !confirmed
                            ? "Not confirmed"
                            : existingAt
                              ? formatConfirmationStamp(existingAt)
                              : "Time set on save";
                          return (
                            <label
                              key={key}
                              className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm text-[var(--sc-surface-light-ink)]"
                            >
                              <input
                                type="checkbox"
                                checked={confirmed}
                                onChange={(event) => handleEditField(`${key}Confirmed`, event.target.checked)}
                                className="h-4 w-4"
                                style={{ accentColor: "var(--sc-light-primary)" }}
                              />
                              <span className="font-semibold">{name}</span>
                              <span className="ml-auto text-xs text-[var(--sc-surface-light-ink)]/65">{stamp}</span>
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-xs text-[var(--sc-surface-light-ink)]/65">
                        Unticking a team reopens the result for that team&apos;s captain, including their spirit score
                        and MVPs. The result counts as confirmed only when both teams are ticked.
                      </p>
                    </EditSection>

                    <EditSection
                      title="Spirit scores"
                      summary={summariseSpirit([
                        { name: teamAName, total: getSpiritScoreTotal(normalizedEditForm.spiritScores.teamA) },
                        { name: teamBName, total: getSpiritScoreTotal(normalizedEditForm.spiritScores.teamB) },
                      ])}
                    >
                      <p className="text-sm text-[var(--sc-surface-light-ink)]/75">
                        The score each team received from its opponent, 0 to {SPIRIT_MAX_SCORE} per category. A team
                        left blank or unchanged is not saved.
                      </p>
                      <SpiritScoreTable
                        categories={SPIRIT_CATEGORIES}
                        teams={[
                          { key: "teamA", name: teamAName },
                          { key: "teamB", name: teamBName },
                        ]}
                        values={normalizedEditForm.spiritScores}
                        maxScore={SPIRIT_MAX_SCORE}
                        onChange={handleSpiritField}
                        getTotal={getSpiritScoreTotal}
                        disabled={editSaving || editDeleting}
                      />
                    </EditSection>

                    {editMvp.error ? (
                      <EditSection title="MVPs" summary="Could not load">
                        <p className="text-sm text-rose-700">{editMvp.error}</p>
                      </EditSection>
                    ) : showMvps ? (
                      <EditSection title="MVPs" summary={summariseMvps(editMvp.categories, mvpTeams, editMvp.selection)}>
                        <p className="text-sm text-[var(--sc-surface-light-ink)]/75">
                          The MVPs each team received from its opponent.
                        </p>
                        <MatchMvpEditor
                          categories={editMvp.categories}
                          teams={mvpTeams}
                          rosters={mvpRosters}
                          selection={editMvp.selection}
                          onChange={(teamId, next) =>
                            setEditMvp((current) => ({ ...current, selection: { ...current.selection, [teamId]: next } }))
                          }
                          disabled={editSaving || editDeleting}
                        />
                      </EditSection>
                    ) : null}

                    <EditSection title="Media" summary={mediaSummary}>
                      <label className="flex items-center gap-3 text-sm font-semibold text-[var(--sc-surface-light-ink)]">
                        <input
                          type="checkbox"
                          checked={normalizedEditForm.hasMedia}
                          onChange={(event) => handleEditField("hasMedia", event.target.checked)}
                          className="h-4 w-4"
                          style={{ accentColor: "var(--sc-light-primary)" }}
                        />
                        Has media
                      </label>
                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)]">
                        <label className="block">
                          <span className={EDIT_FIELD_LABEL}>Provider</span>
                          <input
                            type="text"
                            value={normalizedEditForm.mediaProvider}
                            onChange={(event) => handleEditField("mediaProvider", event.target.value)}
                            className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                            placeholder="youtube"
                          />
                        </label>
                        <label className="block">
                          <span className={EDIT_FIELD_LABEL}>URL</span>
                          <input
                            type="url"
                            value={normalizedEditForm.mediaUrl}
                            onChange={(event) => handleEditField("mediaUrl", event.target.value)}
                            className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                            placeholder="https://"
                          />
                        </label>
                        <label className="block">
                          <span className={EDIT_FIELD_LABEL}>Status</span>
                          <input
                            type="text"
                            value={normalizedEditForm.mediaStatus}
                            onChange={(event) => handleEditField("mediaStatus", event.target.value)}
                            className={`${LIGHT_INPUT_CLASS} mt-1 w-full`}
                            placeholder="ready"
                          />
                        </label>
                      </div>
                      <label className="block">
                        <span className={EDIT_FIELD_LABEL}>Media link JSON</span>
                        <textarea
                          value={normalizedEditForm.mediaLinkJson}
                          onChange={(event) => handleEditField("mediaLinkJson", event.target.value)}
                          rows={3}
                          className={`${LIGHT_INPUT_CLASS} mt-1 w-full font-mono text-xs`}
                          placeholder='{"primary":{"provider":"youtube","url":"https://...","status":"ready"}}'
                          spellCheck={false}
                        />
                      </label>
                    </EditSection>
                  </div>
                </>
              );
            })()}
            {editError ? (
              <Panel variant="light" className="mt-3 border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                {editError}
              </Panel>
            ) : null}

            <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-[var(--sc-surface-light-border)] pt-3">
              <button
                type="button"
                onClick={handleDeleteMatch}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-red-700 bg-red-600 text-white transition hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500"
                disabled={editSaving || editDeleting}
                aria-label={editDeleting ? "Deleting match" : "Delete match"}
                title={editDeleting ? "Deleting..." : "Delete match"}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-4 w-4"
                  aria-hidden="true"
                >
                  <path d="M3 6h18" />
                  <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                </svg>
              </button>
              <button type="button" onClick={closeMatchEditor} className="sc-button" disabled={editSaving || editDeleting}>
                Cancel
              </button>
              <button type="submit" className="sc-button bg-light-primary text-white" disabled={editSaving || editDeleting}>
                {editSaving ? "Saving..." : "Save match"}
              </button>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
