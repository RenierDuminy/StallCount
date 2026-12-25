import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Card,
  Panel,
  SectionHeader,
  SectionShell,
  Chip,
} from "../components/ui/primitives";
import PageLoading from "../components/PageLoading";
import { useMinimumLoading } from "../hooks/useMinimumLoading";
import { useAuth } from "../context/AuthContext";
import { roleAssignmentsIncludeAdmin } from "../utils/accessControl";
import { createTeam, getAllTeams } from "../services/teamService";
import { ALL_STATUS_CODES, MATCH_STATUS, isPendingStatus, toDisplayStatusWord } from "../constants/statusCodes";
import {
  createEventHierarchy,
  findMatchIdsWithLogs,
  getEventHierarchy,
  listAvailableVenues,
  listEventsForWizard,
  previewEventHierarchyUpdate,
  replaceEventHierarchy,
  seedEventBracketsIfEmpty,
} from "../services/eventSetupService";
import {
  defaultSeedMap,
  getTemplateById,
  isSeedOnlyNode,
  listTemplates,
} from "../data/bracketTemplates";
import { parseCoordinates } from "../utils/coordinateParser";
import { buildVenueMapsUrl } from "../utils/mapsLink";
import WizardAiHelperDialog from "./eventSetup/WizardAiHelperDialog";
import BracketSketchPreview from "./eventSetup/BracketSketchPreview";
import { buildAiContext } from "./eventSetup/wizardAiImport";

const STEPS = [
  { key: "event", title: "Event", description: "Baseline context" },
  { key: "divisions", title: "Divisions", description: "Competitive branches" },
  {
    key: "pools",
    title: "Pools",
    description: "Clusters + team assignments",
  },
  {
    key: "teams",
    title: "Teams & matches",
    description: "Generate the fixture framework",
  },
  {
    key: "playoffs",
    title: "Playoffs",
    description: "Optional starter bracket",
  },
  {
    key: "review",
    title: "Review & publish",
    description: "Validate & push to database",
  },
];

const INITIAL_EVENT = {
  name: "",
  type: "tournament",
  start_date: "",
  end_date: "",
  location: "",
};

const DEFAULT_RULES = {
  format: "wfdfChampionship",
  division: "mixed",
  // MVPs each team names for its opponent (match_mvps; matchMvpService.js):
  // one of None / Single MVP / Male & Female / Spirit (MVP_SETTING_OPTIONS):
  // `mode` "none", "per_team" or "per_team_by_gender", and `spiritMvp` true
  // only with mode "none" (a Spirit MVP only).
  mvp: {
    mode: "none",
    spiritMvp: false,
  },
  clock: {
    isRunningGameClockEnabled: true,
  },
  game: {
    pointTarget: 15,
    timeCapMinutes: 100,
    timeCapTargetMode: "addOneToHighest",
    // Overtime allowance: minutes of game time after the time cap; null = none.
    hardCap: { minutesAfterTimeCap: null },
  },
  half: {
    halftimePointTarget: 8,
    halftimeBreakMinutes: 7,
    halftimeCapMinutes: 55,
    halftimeCapTargetMode: "addOneToHighest",
  },
  timeouts: {
    perTeamPerGame: 2,
    durationSeconds: 75,
  },
  interPoint: {
    offenceOnGoalLineBySeconds: 45,
    offenceReadyBySeconds: 60,
    defencePullBySeconds: 75,
    pullAllowedLaterIfOffenceReadyLate: true,
    defencePullWithinSecondsAfterOffenceReady: 15,
    prePullTimeoutAddsSeconds: 75,
    areTimeoutsStackedBeforePull: true,
    mixedRatioAnnouncementDeadlineSeconds: 15,
  },
  discInPlay: {
    pivotCentralZoneMaxSeconds: 10,
    pivotEndZoneMaxSeconds: 20,
    postPullDiscToRestRetrievalMaxSeconds: 20,
    oobTurnoverDiscToRestRetrievalMaxSeconds: 20,
  },
  discussions: {
    captainInterventionSeconds: 15,
    autoContestSeconds: 45,
    restartPlayMaxSeconds: 60,
  },
  inPointTimeout: {
    offenceSetSeconds: 75,
    defenceCheckMaxSeconds: 90,
    defenceCheckWithinSecondsAfterOffenceSet: 15,
  },
  mixedRatio: {
    isEnabled: true,
    ratioRule: "A",
    ratioRuleA: {
      chooser: "secondDiscFlipWinner",
      pattern: "AA-BB repeating in 2-point blocks",
      halftimeAffectsPattern: false,
    },
    prescribedPullRule: {
      isEnabled: true,
      fourFemaleMeansFemalePull: true,
      fourMaleMeansMalePull: true,
    },
  },
};

// The wizard's MVPs drop-down, stored as mvp.mode + mvp.spiritMvp. Exactly
// these four (user's decision, 2026-12-18): "Spirit" is a Spirit MVP only.
const MVP_SETTING_OPTIONS = [
  { value: "none", label: "None", mode: "none", spiritMvp: false },
  { value: "per_team", label: "Single MVP", mode: "per_team", spiritMvp: false },
  { value: "per_team_by_gender", label: "Male & Female", mode: "per_team_by_gender", spiritMvp: false },
  { value: "none+spirit", label: "Spirit", mode: "none", spiritMvp: true },
];

// The drop-down value for stored rules (a playing MVP wins over spiritMvp,
// as in getMvpConfig).
const getMvpSettingValue = (mvp) => {
  const mode = mvp?.mode === "per_team" || mvp?.mode === "per_team_by_gender" ? mvp.mode : "none";
  if (mode !== "none") return mode;
  return mvp?.spiritMvp === true ? "none+spirit" : "none";
};

const cloneDefaultRules = () => JSON.parse(JSON.stringify(DEFAULT_RULES));
const mergeRuleDefaults = (base, overrides) => {
  if (!overrides || typeof overrides !== "object") {
    return base;
  }
  const next = Array.isArray(base) ? [...base] : { ...base };
  Object.entries(overrides).forEach(([key, value]) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const baseValue =
        base && typeof base === "object" && !Array.isArray(base)
          ? base[key]
          : {};
      next[key] = mergeRuleDefaults(
        baseValue && typeof baseValue === "object" && !Array.isArray(baseValue)
          ? baseValue
          : {},
        value,
      );
    } else {
      next[key] = value;
    }
  });
  return next;
};

const parseRulesConfig = (value) => {
  if (!value) {
    return null;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : null;
    } catch {
      return null;
    }
  }
  return null;
};

// Cap keys retired on 2026-11-11 (docs/TODO.md §6): end modes ("immediate" does
// not fit the sport; every cap acts at the next score) and the interim hard cap
// stored as minutes from kick-off in the soft cap keys. `game.hardCapMinutes`
// is deliberately kept: on old events it holds the time cap.
const RETIRED_CAP_KEYS = {
  game: ["timeCapEndMode", "softCapMinutes", "softCapMode", "softCapEndMode"],
  half: ["halftimeCapEndMode", "timeCapEndMode"],
};
// "addTwoToHighest" is not a WFDF rule and is no longer offered; events that
// stored it are shown (and saved) as +1, which is how the console reads them.
const CAP_TARGET_KEYS = [
  ["game", "timeCapTargetMode"],
  ["half", "halftimeCapTargetMode"],
];
const dropRetiredCapKeys = (rules) => {
  Object.entries(RETIRED_CAP_KEYS).forEach(([section, keys]) => {
    if (rules?.[section] && typeof rules[section] === "object") {
      keys.forEach((key) => {
        delete rules[section][key];
      });
    }
  });
  CAP_TARGET_KEYS.forEach(([section, key]) => {
    if (rules?.[section]?.[key] === "addTwoToHighest") {
      rules[section][key] = "addOneToHighest";
    }
  });
  return rules;
};

// The four MVP settings are exclusive: a Spirit MVP only when there is no
// playing MVP. `mvp.spirit`, used briefly on 2026-12-18, is dropped, and a
// stored spiritMvp beside a playing MVP is cleared, so a save stores exactly
// what the drop-down shows. Same reading as getMvpConfig in matchMvpService.js.
const convertLegacyMvpRules = (rules) => {
  if (rules?.mvp && typeof rules.mvp === "object") {
    delete rules.mvp.spirit;
    if (rules.mvp.mode === "per_team" || rules.mvp.mode === "per_team_by_gender") {
      rules.mvp.spiritMvp = false;
    }
  }
  return rules;
};

const buildRulesFromConfig = (value) => {
  const parsed = parseRulesConfig(value);
  return convertLegacyMvpRules(
    dropRetiredCapKeys(
      parsed ? mergeRuleDefaults(cloneDefaultRules(), parsed) : cloneDefaultRules()
    ),
  );
};
const INITIAL_VENUE_FORM = {
  id: null,
  venueId: "",
  name: "",
  city: "",
  location: "",
  notes: "",
  latitude: "",
  longitude: "",
};

// Canonical codes from match_status(code); these are written to the database.
// Plain `forfeit` is not offered: it names no team, so it gives no winner.
// `forfeit_teamA` / `forfeit_teamB` name the team that forfeited.
const matchStatuses = ALL_STATUS_CODES.filter((code) => code !== MATCH_STATUS.FORFEIT);

function describeWizardStatus(status, teamAName, teamBName) {
  if (status === MATCH_STATUS.FORFEIT_TEAM_A) return `Forfeit: ${teamAName || "Team A"} forfeited`;
  if (status === MATCH_STATUS.FORFEIT_TEAM_B) return `Forfeit: ${teamBName || "Team B"} forfeited`;
  if (status === MATCH_STATUS.FORFEIT) return "Forfeit (team not recorded)";
  const word = toDisplayStatusWord(status);
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}

const scoreIsSet = (value) => value !== "" && value !== null && value !== undefined && Number(value) !== 0;
// Both modes create a new events row, which only admins may do.
const ADMIN_ONLY_EVENT_MODES = new Set(["create", "duplicate"]);

const WIZARD_DRAFT_STORAGE_KEY = "stallcount:event-setup-wizard:draft:v1";
// The loaded-from-DB hierarchy snapshot is immutable between loads, so it is
// persisted under its own key and only re-serialized when it actually changes
// — not on every keystroke like the live draft below.
const WIZARD_ORIGINAL_HIERARCHY_STORAGE_KEY =
  "stallcount:event-setup-wizard:original-hierarchy:v1";
const WIZARD_STEP_STALE_MS = 1000 * 60 * 60 * 2;
const createId = () =>
  `tmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

const toDateTimeLocalValue = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (segment) => String(segment).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
};

const createEmptyMatchForm = (overrides = {}) => {
  return {
    id: null,
    poolId: "",
    matchPoolId: "",
    teamA: "",
    teamAId: "",
    teamB: "",
    teamBId: "",
    start: "",
    status: "scheduled",
    venueRefId: "",
    scoreA: "",
    scoreB: "",
    startingTeamId: "",
    abbaPattern: "",
    scorekeeperId: "",
    captainsConfirmed: false,
    ...overrides,
  };
};

// Blueprint generators. These are pure: they take the teams already assigned to
// a pool and return the fixture pairings, leaving dates and venues blank for the
// TD to fill in afterwards.
const BLUEPRINT_TYPES = [
  {
    value: "round_robin",
    label: "Round robin",
    description: "Every team plays every other team once.",
  },
];

// Circle method. With an odd number of teams a bye placeholder is rotated
// through, so each round drops exactly one team instead of pairing it twice.
const buildRoundRobinRounds = (teams) => {
  const entries = teams.filter(Boolean);
  if (entries.length < 2) {
    return [];
  }
  const working = entries.slice();
  if (working.length % 2 === 1) {
    working.push(null);
  }
  const size = working.length;
  const roundCount = size - 1;
  const half = size / 2;
  const rounds = [];
  let rotation = working.slice();
  for (let round = 0; round < roundCount; round += 1) {
    const pairings = [];
    for (let slot = 0; slot < half; slot += 1) {
      const home = rotation[slot];
      const away = rotation[size - 1 - slot];
      if (!home || !away) continue;
      // Alternate which side is listed first so no team is always "Team A".
      pairings.push(round % 2 === 0 ? [home, away] : [away, home]);
    }
    if (pairings.length > 0) {
      rounds.push(pairings);
    }
    // Hold the first entry fixed, rotate the rest clockwise.
    const [fixed, ...rest] = rotation;
    rest.unshift(rest.pop());
    rotation = [fixed, ...rest];
  }
  return rounds;
};

// Order-independent key so an existing fixture is not duplicated when the
// blueprint is re-run on a pool that already has some matches.
const matchPairKey = (teamAId, teamBId) =>
  [teamAId || "", teamBId || ""].slice().sort().join("::");

const BRACKET_TYPES = [
  { value: "single_elim", label: "Single elimination" },
  { value: "double_elim", label: "Double elimination" },
  { value: "placement", label: "Placement" },
  { value: "play_in", label: "Play-in" },
  { value: "swiss", label: "Swiss draw" },
  { value: "custom", label: "Custom" },
];

const createEmptyBracketSource = () => ({
  divisionName: "",
  poolName: "",
  rank: "",
});

const createEmptyBracketNode = (overrides = {}) => ({
  id: createId(),
  name: "",
  round: "",
  position: "",
  sourceA: createEmptyBracketSource(),
  sourceB: createEmptyBracketSource(),
  ...overrides,
});

const createEmptyBracket = (overrides = {}) => ({
  id: createId(),
  name: "",
  type: "single_elim",
  nodes: [],
  ...overrides,
});

const formatTeamOptionLabel = (team) => {
  if (!team) return "";
  return team.short_name ? `${team.name} (${team.short_name})` : team.name;
};

const formatVenueMetaLabel = (venue) => {
  if (!venue) return "";
  const city = (venue.city || "City TBD").trim() || "City TBD";
  const location =
    (venue.location || "Location TBD").trim() || "Location TBD";
  return `${city} · ${location}`;
};

// "City · Location" for a compact venue row.
const formatVenuePlace = (venue) =>
  [venue?.city, venue?.location]
    .map((part) => (part || "").trim())
    .filter(Boolean)
    .join(" · ") || "No city or location saved";

const formatVenueOptionLabel = (venue) => {
  if (!venue) return "";
  const name = (venue.name || "Unnamed venue").trim() || "Unnamed venue";
  const city = (venue.city || "City TBD").trim() || "City TBD";
  const location =
    (venue.location || "Location TBD").trim() || "Location TBD";
  return `${city} - ${location} - ${name}`;
};

const findTopDivisionTeamSuggestion = (value, divisionTeams = []) => {
  const input = (value || "").trim().toLowerCase();
  if (!divisionTeams.length) {
    return null;
  }

  const exactMatch =
    divisionTeams.find((team) => {
      const displayLabel = (team?.displayLabel || team?.name || "").trim().toLowerCase();
      const name = (team?.name || "").trim().toLowerCase();
      const shortName = (team?.shortName || "").trim().toLowerCase();
      return displayLabel === input || name === input || shortName === input;
    }) || null;

  if (exactMatch) {
    return exactMatch;
  }

  if (input) {
    const partialMatch =
      divisionTeams.find((team) => {
        const displayLabel = (team?.displayLabel || team?.name || "").trim().toLowerCase();
        const name = (team?.name || "").trim().toLowerCase();
        const shortName = (team?.shortName || "").trim().toLowerCase();
        return (
          displayLabel.includes(input) ||
          name.includes(input) ||
          shortName.includes(input)
        );
      }) || null;

    if (partialMatch) {
      return partialMatch;
    }
  }

  return divisionTeams[0] || null;
};

// The edit picker leaves out events that finished more than this long ago
// (by end date, else start date). Events without dates are always listed.
const EDITABLE_EVENT_MONTHS_AFTER_END = 3;

const toLocalDateKey = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const isLongFinishedEvent = (existing, now = new Date()) => {
  const lastDay = String(existing?.end_date || existing?.start_date || "").slice(0, 10);
  if (!lastDay) return false;
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - EDITABLE_EVENT_MONTHS_AFTER_END);
  return lastDay < toLocalDateKey(cutoff);
};

// Lower case without accents, so "Paarl" finds "paarl" and "Kayamandi" finds
// "Kayamandí".
const normalizeSearchText = (value) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// Every word typed must appear in the venue's name, city, location or notes.
const venueMatchesSearch = (venue, query) => {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = normalizeSearchText(
    [venue?.name, venue?.city, venue?.location, venue?.notes].join(" "),
  );
  return words.every((word) => haystack.includes(word));
};

// "Open in maps" for a venue with coordinates: the device's own maps app
// (buildVenueMapsUrl), so an organiser can recognise a field by where it is.
function VenueMapsLink({ venue }) {
  const mapsUrl = buildVenueMapsUrl(venue);
  if (!mapsUrl) {
    return (
      <span className="wizard-text-muted-xs" title="No map location saved">
        No map
      </span>
    );
  }
  return (
    <a
      href={mapsUrl}
      {...(mapsUrl.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className="wizard-text-xs"
      title="Open in your maps app"
    >
      Map
    </a>
  );
}

const normalizeSortValue = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

const mergeClassNames = (...classes) => classes.filter(Boolean).join(" ");

const compareVenueSort = (left, right) => {
  const leftCity = normalizeSortValue(left?.city);
  const rightCity = normalizeSortValue(right?.city);
  if (leftCity !== rightCity) {
    return leftCity.localeCompare(rightCity);
  }
  const leftLocation = normalizeSortValue(left?.location);
  const rightLocation = normalizeSortValue(right?.location);
  if (leftLocation !== rightLocation) {
    return leftLocation.localeCompare(rightLocation);
  }
  const leftName = normalizeSortValue(left?.name);
  const rightName = normalizeSortValue(right?.name);
  return leftName.localeCompare(rightName);
};

const getMatchSortTimestamp = (match) => {
  if (!match?.start) {
    return Number.POSITIVE_INFINITY;
  }
  const timestamp = new Date(match.start).getTime();
  return Number.isFinite(timestamp) ? timestamp : Number.POSITIVE_INFINITY;
};

const compareMatchSchedule = (left, right) => {
  const timeDelta = getMatchSortTimestamp(left) - getMatchSortTimestamp(right);
  if (timeDelta !== 0) {
    return timeDelta;
  }

  const leftTeamA = normalizeSortValue(left?.teamALabel || left?.teamA);
  const rightTeamA = normalizeSortValue(right?.teamALabel || right?.teamA);
  if (leftTeamA !== rightTeamA) {
    return leftTeamA.localeCompare(rightTeamA);
  }

  const leftTeamB = normalizeSortValue(left?.teamBLabel || left?.teamB);
  const rightTeamB = normalizeSortValue(right?.teamBLabel || right?.teamB);
  if (leftTeamB !== rightTeamB) {
    return leftTeamB.localeCompare(rightTeamB);
  }

  return normalizeSortValue(left?.id).localeCompare(normalizeSortValue(right?.id));
};

const readPersistedWizardDraft = () => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(WIZARD_DRAFT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

const readPersistedOriginalHierarchy = () => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(
      WIZARD_ORIGINAL_HIERARCHY_STORAGE_KEY,
    );
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

const cloneHierarchySnapshot = (value) => {
  if (!value || typeof value !== "object") {
    return null;
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
};

// Produce a copy of a fetched hierarchy suitable for seeding a brand-new event:
// strips the DB primary keys of the event and its structural children so
// applyEventHierarchy regenerates fresh client IDs and the wizard persists via
// createEventHierarchy (insert), never replaceEventHierarchy (update).
// Shared entities are kept by reference: team_id (real teams) and venueId/venue
// records (shared venue directory) stay intact. The event name/dates are blanked
// so the operator must rename the copy.
const stripHierarchyForClone = (payload) => {
  const source = cloneHierarchySnapshot(payload);
  if (!source?.event) {
    return null;
  }
  delete source.event.id;
  source.event.name = "";
  source.event.start_date = "";
  source.event.end_date = "";
  source.divisions = (source.divisions || []).map((division) => {
    delete division.id;
    division.divisionTeams = (division.divisionTeams || []).map((team) => {
      delete team.id;
      return team;
    });
    division.pools = (division.pools || []).map((pool) => {
      delete pool.id;
      pool.teams = (pool.teams || []).map((team) => {
        delete team.id;
        return team;
      });
      pool.matches = (pool.matches || []).map((match) => {
        delete match.id;
        return match;
      });
      return pool;
    });
    return division;
  });
  return source;
};

const resolveInitialWizardStep = (draft) => {
  if (!Number.isInteger(draft?.step)) {
    return 0;
  }
  if (typeof draft?.updatedAt !== "number") {
    return 0;
  }
  if (Date.now() - draft.updatedAt > WIZARD_STEP_STALE_MS) {
    return 0;
  }
  return Math.min(Math.max(draft.step, 0), STEPS.length - 1);
};

// Mode labels shown in the stepper so the create/edit/duplicate choice stays
// visible after leaving the first step.
const EVENT_MODE_LABELS = {
  create: "Creating new event",
  edit: "Editing existing event",
  duplicate: "Duplicating event",
};

const EVENT_MODE_CHIP_VARIANT = {
  create: "default",
  edit: "warning",
  duplicate: "media",
};

const Stepper = ({ current, onStepSelect, mode, modeDetail }) => {
  const progressPct =
    STEPS.length > 1 ? (current / (STEPS.length - 1)) * 100 : 0;
  const trackRef = useRef(null);
  const activeStepRef = useRef(null);

  // Keep the active step chip in view when scrolling horizontally on mobile.
  useEffect(() => {
    const track = trackRef.current;
    const active = activeStepRef.current;
    if (!track || !active) return;
    if (track.scrollWidth <= track.clientWidth) return;
    active.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
      inline: "center",
    });
  }, [current]);

  return (
    <div className="wizard-stepper">
      {/* Count + progress bar shown on narrow screens. */}
      <div className="wizard-stepper__compact">
        <div className="wizard-stepper__compact-heading">
          <span className="wizard-stepper__compact-count">
            Step {current + 1} of {STEPS.length}
          </span>
          {/* Surface the create/edit/duplicate mode on every step, not just the
              first one, so a wizard left on the wrong option is obvious. */}
          {mode && (
            <span className="wizard-stepper__mode">
              <Chip variant={EVENT_MODE_CHIP_VARIANT[mode] || "default"}>
                {EVENT_MODE_LABELS[mode] || mode}
              </Chip>
              {modeDetail && (
                <span className="wizard-stepper__mode-detail">{modeDetail}</span>
              )}
            </span>
          )}
        </div>
        <div
          className="wizard-stepper__progress"
          role="progressbar"
          aria-valuenow={current + 1}
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
        >
          <span
            className="wizard-stepper__progress-fill"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>
      {/* Selectable step chips: scrolling row on mobile, full track on desktop. */}
      <ol className="wizard-stepper__track" ref={trackRef}>
        {STEPS.map((step, index) => {
          const isActive = index === current;
          const isComplete = index < current;
          return (
            <li
              key={step.key}
              ref={isActive ? activeStepRef : undefined}
              className={mergeClassNames(
                "wizard-stepper__step",
                isActive && "is-active",
                isComplete && "is-complete",
              )}
            >
              <button
                type="button"
                className="wizard-stepper__step-button"
                onClick={() => onStepSelect(index)}
                aria-current={isActive ? "step" : undefined}
              >
                <span className="wizard-stepper__badge">
                  {isComplete ? String.fromCharCode(10003) : index + 1}
                </span>
                <span className="wizard-stepper__label">{step.title}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

const TextField = ({ label, className = "", inputClassName = "", ...props }) => (
  <label className={mergeClassNames("sc-fieldset", className)}>
    <span className="sc-field-label">{label}</span>
    <input className={mergeClassNames("sc-input", inputClassName)} {...props} />
  </label>
);

const RefreshIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M23 4v6h-6" />
    <path d="M1 20v-6h6" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  </svg>
);

const RefreshIconButton = ({ label = "Refresh", className = "", ...props }) => (
  <button
    type="button"
    className={mergeClassNames("wizard-icon-button is-destructive", className)}
    aria-label={label}
    title={label}
    {...props}
  >
    <RefreshIcon />
  </button>
);

const TrashIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
);

const DeleteIconButton = ({ label = "Delete", className = "", ...props }) => (
  <button
    type="button"
    className={mergeClassNames("wizard-icon-button is-destructive", className)}
    aria-label={label}
    title={label}
    {...props}
  >
    <TrashIcon />
  </button>
);

const PencilIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

const EditIconButton = ({ label = "Edit", className = "", ...props }) => (
  <button
    type="button"
    className={mergeClassNames("wizard-icon-button", className)}
    aria-label={label}
    title={label}
    {...props}
  >
    <PencilIcon />
  </button>
);

// ---------------------------------------------------------------------------
// Build outline (right-hand rail): what is in place so far.
// ---------------------------------------------------------------------------

const EVENT_TYPE_LABELS = { tournament: "Tournament", league: "League", season: "Season" };
const RULE_FORMAT_LABELS = { wfdfChampionship: "WFDF Championship", localSimple: "Local Simple" };
const RULE_DIVISION_LABELS = { mixed: "Mixed", open: "Open", openWomen: "Open/Women", women: "Women" };
const RULE_ENUM_LABELS = {
  addOneToHighest: "Add one to highest",
  none: "None",
  per_team: "Single MVP",
  per_team_by_gender: "Male & Female",
  A: "A (ABBA)",
  B: "B (Custom)",
  secondDiscFlipWinner: "Second disc flip winner",
  home: "Home",
  away: "Away",
};

// Every rule the Game configuration form edits, with its label there. The
// outline lists the ones that differ from the WFDF championship defaults.
const RULE_SUMMARY_FIELDS = [
  { path: ["mvp", "mode"], label: "MVPs" },
  { path: ["mvp", "spiritMvp"], label: "Spirit MVP" },
  { path: ["game", "pointTarget"], label: "Point target" },
  { path: ["game", "timeCapMinutes"], label: "Time cap", unit: "min" },
  { path: ["game", "timeCapTargetMode"], label: "Time cap target mode" },
  { path: ["game", "hardCap", "minutesAfterTimeCap"], label: "Hard cap after time cap", unit: "min" },
  { path: ["half", "halftimePointTarget"], label: "Halftime point target" },
  { path: ["half", "halftimeCapMinutes"], label: "Halftime cap", unit: "min" },
  { path: ["half", "halftimeCapTargetMode"], label: "Halftime cap target mode" },
  { path: ["half", "halftimeBreakMinutes"], label: "Halftime break", unit: "min" },
  { path: ["clock", "isRunningGameClockEnabled"], label: "Running game clock" },
  { path: ["timeouts", "perTeamPerGame"], label: "Timeouts per team" },
  { path: ["timeouts", "durationSeconds"], label: "Timeout duration", unit: "s" },
  { path: ["interPoint", "offenceOnGoalLineBySeconds"], label: "Offence on goal line", unit: "s" },
  { path: ["interPoint", "offenceReadyBySeconds"], label: "Offence ready by", unit: "s" },
  { path: ["interPoint", "defencePullBySeconds"], label: "Defence pull by", unit: "s" },
  { path: ["interPoint", "defencePullWithinSecondsAfterOffenceReady"], label: "Defence pull within", unit: "s" },
  { path: ["interPoint", "prePullTimeoutAddsSeconds"], label: "Pre-pull timeout adds", unit: "s" },
  { path: ["interPoint", "mixedRatioAnnouncementDeadlineSeconds"], label: "Mixed ratio announce", unit: "s", mixedOnly: true },
  { path: ["interPoint", "pullAllowedLaterIfOffenceReadyLate"], label: "Pull allowed late" },
  { path: ["interPoint", "areTimeoutsStackedBeforePull"], label: "Pre-pull timeouts stack" },
  { path: ["inPointTimeout", "offenceSetSeconds"], label: "In-point offence set", unit: "s" },
  { path: ["inPointTimeout", "defenceCheckMaxSeconds"], label: "Defence check max", unit: "s" },
  { path: ["inPointTimeout", "defenceCheckWithinSecondsAfterOffenceSet"], label: "Defence check within", unit: "s" },
  { path: ["discussions", "captainInterventionSeconds"], label: "Captain intervention", unit: "s" },
  { path: ["discussions", "autoContestSeconds"], label: "Auto contest", unit: "s" },
  { path: ["discussions", "restartPlayMaxSeconds"], label: "Restart play max", unit: "s" },
  { path: ["discInPlay", "pivotCentralZoneMaxSeconds"], label: "Pivot central zone", unit: "s" },
  { path: ["discInPlay", "pivotEndZoneMaxSeconds"], label: "Pivot end zone", unit: "s" },
  { path: ["discInPlay", "postPullDiscToRestRetrievalMaxSeconds"], label: "Post-pull disc retrieval", unit: "s" },
  { path: ["discInPlay", "oobTurnoverDiscToRestRetrievalMaxSeconds"], label: "Out-of-bounds disc retrieval", unit: "s" },
  { path: ["mixedRatio", "isEnabled"], label: "Mixed ratio enabled", mixedOnly: true },
  { path: ["mixedRatio", "ratioRule"], label: "Ratio rule", mixedOnly: true },
  { path: ["mixedRatio", "ratioRuleA", "chooser"], label: "Rule A chooser", mixedOnly: true },
  { path: ["mixedRatio", "ratioRuleA", "pattern"], label: "Rule A pattern", mixedOnly: true },
  { path: ["mixedRatio", "ratioRuleA", "halftimeAffectsPattern"], label: "Rule A halftime affects pattern", mixedOnly: true },
  { path: ["mixedRatio", "prescribedPullRule", "isEnabled"], label: "Prescribed pull rule", mixedOnly: true },
  { path: ["mixedRatio", "prescribedPullRule", "fourFemaleMeansFemalePull"], label: "4F means female pull", mixedOnly: true },
  { path: ["mixedRatio", "prescribedPullRule", "fourMaleMeansMalePull"], label: "4M means male pull", mixedOnly: true },
];

const readRulePath = (source, path) =>
  path.reduce((node, key) => (node && typeof node === "object" ? node[key] : undefined), source);

const formatRuleValue = (value, unit) => {
  if (value === null || value === undefined || value === "") return "Not set";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return unit ? `${value} ${unit}` : String(value);
  return RULE_ENUM_LABELS[value] || String(value);
};

// Rules that differ from the WFDF championship defaults, as display rows.
const listRuleChanges = (rules) => {
  const isMixed = rules?.division === "mixed";
  return RULE_SUMMARY_FIELDS.filter((field) => isMixed || !field.mixedOnly)
    .map((field) => {
      const value = readRulePath(rules, field.path);
      const standard = readRulePath(DEFAULT_RULES, field.path);
      const same =
        value === standard ||
        ((value === null || value === undefined || value === "") &&
          (standard === null || standard === undefined || standard === ""));
      return same
        ? null
        : {
            key: field.path.join("."),
            label: field.label,
            value: formatRuleValue(value, field.unit),
          };
    })
    .filter(Boolean);
};

const formatOutlineDate = (value) => {
  const text = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const date = new Date(`${text}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? text
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

// One outline line: a done/missing mark, a label and its value.
function OutlineItem({ done, label, value }) {
  return (
    <li className={mergeClassNames("wizard-outline-item", done ? "is-done" : "is-missing")}>
      <span className="wizard-outline-item__mark" aria-hidden="true">
        {done ? "✓" : "–"}
      </span>
      <span className="wizard-outline-item__label">{label}</span>
      <span className="wizard-outline-item__value">{value}</span>
      <span className="sr-only">{done ? "(done)" : "(not set)"}</span>
    </li>
  );
}

const EyeIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const EyeOffIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
    <path d="M1 1l22 22" />
  </svg>
);

export default function EventSetupWizardPage() {
  const { roles } = useAuth();
  // Creating a brand-new event is admin-only; tournament directors (who can
  // reach this page at all) may still edit or duplicate existing events.
  const isAdmin = roleAssignmentsIncludeAdmin(roles);

  const persistedDraftRef = useRef(null);
  if (persistedDraftRef.current === null) {
    persistedDraftRef.current = readPersistedWizardDraft() || {};
  }
  const persistedDraft = persistedDraftRef.current;
  const originalHierarchyRef = useRef(
    cloneHierarchySnapshot(
      readPersistedOriginalHierarchy() ?? persistedDraft.originalHierarchy,
    ),
  );
  const preserveLoadedRulesRef = useRef(false);
  // Bumped whenever the snapshot ref is reassigned so the persistence effect can
  // react to a mutable-ref change. Starts at 1 so the effect runs once on mount,
  // migrating any snapshot seeded from a legacy combined draft into its own key.
  const [originalHierarchyVersion, setOriginalHierarchyVersion] = useState(1);
  // Single entry point for changing the snapshot: assigns the ref AND bumps the
  // version together, so the persistence effect can never miss a change. Always
  // use this instead of writing originalHierarchyRef.current directly.
  const setOriginalHierarchy = useCallback((value) => {
    originalHierarchyRef.current = value;
    setOriginalHierarchyVersion((prev) => prev + 1);
  }, []);

  const [step, setStep] = useState(() => resolveInitialWizardStep(persistedDraft));
  const [event, setEvent] = useState(() =>
    persistedDraft.event && typeof persistedDraft.event === "object"
      ? { ...INITIAL_EVENT, ...persistedDraft.event }
      : INITIAL_EVENT,
  );
  const [divisions, setDivisions] = useState(() =>
    Array.isArray(persistedDraft.divisions) ? persistedDraft.divisions : [],
  );
  const [eventVenues, setEventVenues] = useState(() =>
    Array.isArray(persistedDraft.eventVenues) ? persistedDraft.eventVenues : [],
  );
  const [venueForm, setVenueForm] = useState(() =>
    persistedDraft.venueForm && typeof persistedDraft.venueForm === "object"
      ? { ...INITIAL_VENUE_FORM, ...persistedDraft.venueForm }
      : INITIAL_VENUE_FORM,
  );
  const [venueMode, setVenueMode] = useState(() =>
    persistedDraft.venueMode === "existing" ? "existing" : "create",
  );
  const [venueSearch, setVenueSearch] = useState("");
  const [availableVenues, setAvailableVenues] = useState([]);
  const [availableVenuesLoading, setAvailableVenuesLoading] = useState(false);
  const [availableVenuesError, setAvailableVenuesError] = useState(null);
  const [divisionForm, setDivisionForm] = useState(() =>
    persistedDraft.divisionForm && typeof persistedDraft.divisionForm === "object"
      ? {
          id: null,
          name: "",
          level: "",
          ...persistedDraft.divisionForm,
        }
      : {
          id: null,
          name: "",
          level: "",
        },
  );
  const [divisionTeamForm, setDivisionTeamForm] = useState(() =>
    persistedDraft.divisionTeamForm && typeof persistedDraft.divisionTeamForm === "object"
      ? {
          divisionId: "",
          name: "",
          ...persistedDraft.divisionTeamForm,
        }
      : {
          divisionId: "",
          name: "",
        },
  );
  const [createTeamForm, setCreateTeamForm] = useState(() =>
    persistedDraft.createTeamForm && typeof persistedDraft.createTeamForm === "object"
      ? {
          name: "",
          shortName: "",
          ...persistedDraft.createTeamForm,
        }
      : {
          name: "",
          shortName: "",
        },
  );
  const [createTeamState, setCreateTeamState] = useState({
    status: "idle",
    error: null,
  });
  const [poolForm, setPoolForm] = useState(() =>
    persistedDraft.poolForm && typeof persistedDraft.poolForm === "object"
      ? {
          id: null,
          divisionId: "",
          name: "",
          ...persistedDraft.poolForm,
        }
      : {
          id: null,
          divisionId: "",
          name: "",
        },
  );
  const [teamForm, setTeamForm] = useState(() =>
    persistedDraft.teamForm && typeof persistedDraft.teamForm === "object"
      ? {
          id: null,
          poolId: "",
          teamId: "",
          name: "",
          seed: "",
          ...persistedDraft.teamForm,
        }
      : {
          id: null,
          poolId: "",
          teamId: "",
          name: "",
          seed: "",
        },
  );
  const [matchForm, setMatchForm] = useState(() =>
    persistedDraft.matchForm && typeof persistedDraft.matchForm === "object"
      ? createEmptyMatchForm(persistedDraft.matchForm)
      : createEmptyMatchForm(),
  );
  // Visual-only: the Helper blueprint picker on the Teams & matches step
  // (Division -> Pool -> Blueprint). Not persisted — it generates matches into
  // the draft and holds no state worth restoring.
  const [aiHelperOpen, setAiHelperOpen] = useState(false);
  const [blueprintForm, setBlueprintForm] = useState({
    divisionId: "",
    poolId: "",
    type: "round_robin",
  });
  const [rules, setRules] = useState(() =>
    buildRulesFromConfig(persistedDraft.rules),
  );
  const [brackets, setBrackets] = useState(() =>
    Array.isArray(persistedDraft.brackets) ? persistedDraft.brackets : [],
  );
  // How many brackets the loaded event already had server-side. When > 0 the
  // playoffs step switches to a read-only summary + handoff to the Playoff
  // Structure page (the source of truth for real brackets), because the wizard
  // can only express pool_rank sketches and never overwrites existing brackets.
  // UI-only / not persisted — a restored draft falls back to the sketch editor,
  // which is still safe since seedEventBracketsIfEmpty won't clobber on save.
  const [loadedBracketCount, setLoadedBracketCount] = useState(0);
  // Visual-only: controls the "Advanced rules" disclosure on the Event step.
  // Not persisted — the detailed WFDF timing config is collapsed by default to
  // declutter the step, since it is locked/read-only for the common WFDF format.
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);
  // Visual-only: controls the collapsible outline rail (wide screens). Not
  // persisted — resets to open each session.
  const [showOutlineRail, setShowOutlineRail] = useState(true);
  const [teamOptions, setTeamOptions] = useState([]);
  const [teamOptionsError, setTeamOptionsError] = useState(null);
  const [teamOptionsLoading, setTeamOptionsLoading] = useState(false);
  const [formNotice, setFormNotice] = useState(null);
  const [submissionState, setSubmissionState] = useState({
    status: "idle",
    error: null,
    eventId: null,
    summary: null,
  });
  // The save can take a while: show the page loader once it passes 0.75 s.
  const saveLoader = useMinimumLoading(submissionState.status === "submitting");
  const [eventMode, setEventMode] = useState(() => {
    if (persistedDraft.eventMode === "edit" || persistedDraft.eventMode === "duplicate") {
      return persistedDraft.eventMode;
    }
    return "create";
  });
  const [existingEvents, setExistingEvents] = useState([]);
  const [existingEventsLoading, setExistingEventsLoading] = useState(false);
  const [existingEventsError, setExistingEventsError] = useState(null);
  const [selectedEventId, setSelectedEventId] = useState(() =>
    typeof persistedDraft.selectedEventId === "string" ? persistedDraft.selectedEventId : "",
  );
  const [prefillState, setPrefillState] = useState({
    status: "idle",
    error: null,
  });

  const activeDivisionId =
    poolForm.divisionId || divisionForm.id || divisions[0]?.id || "";
  const activeDivision = useMemo(
    () => divisions.find((division) => division.id === activeDivisionId) || null,
    [divisions, activeDivisionId],
  );
  const activePoolId =
    teamForm.poolId ||
    matchForm.matchPoolId ||
    matchForm.poolId ||
    activeDivision?.pools?.[0]?.id ||
    "";
  const activePool = useMemo(
    () =>
      divisions
        .flatMap((division) => division.pools || [])
        .find((pool) => pool.id === activePoolId) || null,
    [divisions, activePoolId],
  );

  const resetWizardState = useCallback(() => {
    setOriginalHierarchy(null);
    setEvent(INITIAL_EVENT);
    setRules(cloneDefaultRules());
    setBrackets([]);
    setLoadedBracketCount(0);
    setDivisions([]);
    setEventVenues([]);
    setVenueForm(INITIAL_VENUE_FORM);
    setVenueMode("create");
    setVenueSearch("");
    setDivisionForm({ id: null, name: "", level: "" });
    setDivisionTeamForm({ divisionId: "", name: "" });
    setPoolForm({ id: null, divisionId: "", name: "" });
    setTeamForm({ id: null, poolId: "", teamId: "", name: "", seed: "" });
    setMatchForm(createEmptyMatchForm());
  }, [setOriginalHierarchy]);

  const poolOptions = useMemo(
    () =>
      divisions.flatMap((division) =>
        (division.pools || []).map((pool) => ({
          id: pool.id,
          name: pool.name,
          divisionName: division.name || "Division",
          divisionId: division.id,
        })),
      ),
    [divisions],
  );

  const activePoolMeta = useMemo(() => {
    if (!activePoolId) return null;
    return poolOptions.find((option) => option.id === activePoolId) || null;
  }, [poolOptions, activePoolId]);

  const poolDivisionMap = useMemo(() => {
    const map = new Map();
    divisions.forEach((division) => {
      (division.pools || []).forEach((pool) => {
        map.set(pool.id, division);
      });
    });
    return map;
  }, [divisions]);

  const eventVenueOptions = useMemo(
    () =>
      eventVenues.map((venue) => ({
        id: venue.id,
        label: formatVenueOptionLabel(venue),
      })),
    [eventVenues],
  );

  const availableVenueLookup = useMemo(() => {
    const map = new Map();
    availableVenues.forEach((venue) => {
      if (venue?.id) {
        map.set(venue.id, venue);
      }
    });
    return map;
  }, [availableVenues]);

  // Saved venues not yet linked to this event, narrowed by the search box.
  const unassignedVenues = useMemo(() => {
    const assigned = new Set(
      eventVenues.map((venue) => venue.venueId).filter(Boolean),
    );
    return availableVenues
      .filter((venue) => venue?.id && !assigned.has(venue.id))
      .sort(compareVenueSort);
  }, [availableVenues, eventVenues]);

  const venueSearchResults = useMemo(
    () => unassignedVenues.filter((venue) => venueMatchesSearch(venue, venueSearch)),
    [unassignedVenues, venueSearch],
  );

  // Editing is for current events: ones that ended more than three months ago
  // are left out, except the one already open.
  const editableEvents = useMemo(
    () =>
      existingEvents.filter(
        (existing) => existing.id === selectedEventId || !isLongFinishedEvent(existing),
      ),
    [existingEvents, selectedEventId],
  );

  const loadExistingEvents = useCallback(async () => {
    setExistingEventsLoading(true);
    setExistingEventsError(null);
    try {
      const rows = await listEventsForWizard(100);
      setExistingEvents(rows || []);
    } catch (err) {
      setExistingEventsError(
        err?.message || "Unable to load existing events.",
      );
    } finally {
      setExistingEventsLoading(false);
    }
  }, []);

  // Creating a brand-new event (from scratch or by duplicating one) is
  // admin-only, so only considered events get made; RLS on public.events
  // enforces the same. If a non-admin lands here in either mode (default state,
  // or a stale persisted draft from before they lost admin), bump them to
  // "edit" instead of leaving a flow active that the database would refuse.
  useEffect(() => {
    if (!isAdmin && ADMIN_ONLY_EVENT_MODES.has(eventMode)) {
      setEventMode("edit");
    }
  }, [isAdmin, eventMode]);

  useEffect(() => {
    if (
      (eventMode === "edit" || eventMode === "duplicate") &&
      existingEvents.length === 0 &&
      !existingEventsLoading
    ) {
      loadExistingEvents();
    }
  }, [eventMode, existingEvents.length, existingEventsLoading, loadExistingEvents]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    // Debounce: serializing the full nested draft and writing to localStorage
    // is expensive, so don't do it on every keystroke. Persist once typing
    // settles (or on unmount via the cleanup running before the next effect).
    const handle = setTimeout(() => {
      const draft = {
        updatedAt: Date.now(),
        step,
        event,
        divisions,
        eventVenues,
        venueForm,
        venueMode,
        divisionForm,
        divisionTeamForm,
        createTeamForm,
        poolForm,
        teamForm,
        matchForm,
        rules,
        brackets,
        eventMode,
        selectedEventId,
      };
      try {
        window.localStorage.setItem(
          WIZARD_DRAFT_STORAGE_KEY,
          JSON.stringify(draft),
        );
      } catch {
        // Ignore storage errors and keep the in-memory draft working.
      }
    }, 400);
    return () => clearTimeout(handle);
  }, [
    brackets,
    createTeamForm,
    divisionForm,
    divisionTeamForm,
    divisions,
    event,
    eventMode,
    eventVenues,
    matchForm,
    poolForm,
    rules,
    selectedEventId,
    step,
    teamForm,
    venueForm,
    venueMode,
  ]);

  // Persist the immutable DB snapshot separately and only when it changes.
  // Keeping it out of the keystroke-driven draft above avoids re-serializing a
  // full second copy of the hierarchy on every edit.
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    try {
      if (originalHierarchyRef.current) {
        window.localStorage.setItem(
          WIZARD_ORIGINAL_HIERARCHY_STORAGE_KEY,
          JSON.stringify(originalHierarchyRef.current),
        );
      } else {
        window.localStorage.removeItem(WIZARD_ORIGINAL_HIERARCHY_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors and keep the in-memory snapshot working.
    }
  }, [originalHierarchyVersion]);

  const applyEventHierarchy = useCallback((payload, options = {}) => {
    if (!payload?.event) {
      return;
    }
    // In clone mode the caller has stripped DB IDs so the hierarchy persists as
    // a fresh insert; leave the snapshot null so submit routes to
    // createEventHierarchy (an update-diff against a stripped snapshot would be
    // meaningless).
    setOriginalHierarchy(options.asClone ? null : cloneHierarchySnapshot(payload));
    const sourceRules = buildRulesFromConfig(payload.event.rules);
    setEvent({
      name: payload.event.name || "",
      type: payload.event.type || "tournament",
      start_date: payload.event.start_date || "",
      end_date: payload.event.end_date || "",
      location: payload.event.location || "",
      notes: payload.event.notes || "",
    });
    preserveLoadedRulesRef.current = true;
    setRules(JSON.parse(JSON.stringify(sourceRules)));
    const nextVenues = (payload.eventVenues || []).map((venue) => ({
      id: venue.id || venue.venueId || createId(),
      venueId: venue.venueId || venue.id || null,
      name: venue.name || "",
      city: venue.city || "",
      location: venue.location || "",
      notes: venue.notes || "",
      latitude:
        venue.latitude === null || venue.latitude === undefined
          ? ""
          : String(venue.latitude),
      longitude:
        venue.longitude === null || venue.longitude === undefined
          ? ""
          : String(venue.longitude),
    }));
    const venueLookup = new Map();
    nextVenues.forEach((venue) => {
      if (venue.id) {
        venueLookup.set(venue.id, venue);
      }
      if (venue.venueId) {
        venueLookup.set(venue.venueId, venue);
      }
    });
    const nextDivisions = (payload.divisions || []).map((division) => ({
      id: division.id || createId(),
      name: division.name || "",
      level: division.level || "",
      divisionTeams: (division.divisionTeams || []).map((team) => ({
        id: team.id || createId(),
        teamId: team.teamId || "",
        name: team.name || "",
        shortName: team.shortName || null,
        displayLabel: team.displayLabel || team.name || "",
      })),
      pools: (division.pools || []).map((pool) => ({
        id: pool.id || createId(),
        name: pool.name || "",
        teams: (pool.teams || []).map((team) => ({
          id: team.id || createId(),
          name: team.name || "",
          shortName: team.shortName || null,
          teamId: team.teamId || "",
          displayLabel: team.displayLabel || team.name || "",
          seed: team.seed ?? "",
        })),
        matches: (pool.matches || []).map((match) => {
          const rawVenueRef = match.venueRefId || match.venueId || "";
          const resolvedVenue =
            (rawVenueRef && venueLookup.get(rawVenueRef)) || null;
          const venueLabel = resolvedVenue
            ? formatVenueOptionLabel(resolvedVenue)
            : match.venueLabel ||
              (match.venueName
                ? formatVenueOptionLabel({
                    name: match.venueName,
                    city: match.venueCity,
                    location: match.venueLocation,
                  })
                : "");
          return {
            id: match.id || createId(),
            teamA: match.teamA || "",
            teamAId: match.teamAId || "",
            teamB: match.teamB || "",
            teamBId: match.teamBId || "",
            start: toDateTimeLocalValue(match.start),
            status: match.status || "scheduled",
            teamALabel: match.teamALabel || match.teamA || "",
            teamBLabel: match.teamBLabel || match.teamB || "",
            venueRefId: resolvedVenue?.id || rawVenueRef || "",
            venueLabel,
            scoreA:
              match.scoreA === null || match.scoreA === undefined
                ? ""
                : match.scoreA,
            scoreB:
              match.scoreB === null || match.scoreB === undefined
                ? ""
                : match.scoreB,
            startingTeamId: match.startingTeamId || "",
            abbaPattern: match.abbaPattern || "",
            scorekeeperId: match.scorekeeperId || "",
            captainsConfirmed: Boolean(match.captainsConfirmed),
          };
        }),
      })),
    }));
    setDivisions(nextDivisions);
    setEventVenues(nextVenues);
    const nextBrackets = (payload.brackets || []).map((bracket) =>
      createEmptyBracket({
        id: bracket.id || createId(),
        name: bracket.name || "",
        type: bracket.type || "single_elim",
        nodes: (bracket.nodes || []).map((node) =>
          createEmptyBracketNode({
            id: node.id || createId(),
            name: node.name || "",
            round: node.round ?? "",
            position: node.position ?? "",
            sourceA: {
              divisionName: node.sourceA?.divisionName || "",
              poolName: node.sourceA?.poolName || "",
              rank: node.sourceA?.rank ?? "",
            },
            sourceB: {
              divisionName: node.sourceB?.divisionName || "",
              poolName: node.sourceB?.poolName || "",
              rank: node.sourceB?.rank ?? "",
            },
          }),
        ),
      }),
    );
    setBrackets(nextBrackets);
    // Only real existing events (not clones, which persist as fresh inserts) own
    // brackets the wizard must not touch. Track the loaded count so the playoffs
    // step can hand off to the Playoff Structure page instead of implying it can
    // edit them.
    setLoadedBracketCount(options.asClone ? 0 : nextBrackets.length);
    setVenueForm(INITIAL_VENUE_FORM);
    setDivisionForm({ id: null, name: "", level: "" });
    setDivisionTeamForm({
      divisionId: nextDivisions[0]?.id || "",
      name: "",
    });
    setPoolForm({ id: null, divisionId: "", name: "" });
    setTeamForm({ id: null, poolId: "", teamId: "", name: "", seed: "" });
    setMatchForm({
      id: null,
      poolId: "",
      matchPoolId: "",
      teamA: "",
      teamAId: "",
      teamB: "",
      teamBId: "",
      start: "",
      status: "scheduled",
      venueRefId: "",
    });
  }, [setOriginalHierarchy]);

  const handleModeChange = useCallback(
    (nextMode) => {
      if (nextMode === eventMode) {
        return;
      }
      if (ADMIN_ONLY_EVENT_MODES.has(nextMode) && !isAdmin) {
        // Creating a new event is admin-only; the options are disabled in the
        // UI, but guard the handler too in case it's ever reached another way.
        return;
      }
      setEventMode(nextMode);
      setSelectedEventId("");
      setPrefillState({ status: "idle", error: null });
      resetWizardState();
      if (
        (nextMode === "edit" || nextMode === "duplicate") &&
        existingEvents.length === 0 &&
        !existingEventsLoading
      ) {
        loadExistingEvents();
      }
    },
    [eventMode, existingEvents.length, existingEventsLoading, isAdmin, loadExistingEvents, resetWizardState],
  );

  const handleExistingEventSelection = useCallback(
    async (event) => {
      const value = event.target.value;
      setSelectedEventId(value);
      if (!value) {
        setPrefillState({ status: "idle", error: null });
        resetWizardState();
        return;
      }
      setPrefillState({ status: "loading", error: null });
      try {
        const hierarchy = await getEventHierarchy(value);
        applyEventHierarchy(hierarchy);
        setPrefillState({ status: "success", error: null });
        setFormNotice({
          type: "success",
          message: `Loaded "${hierarchy.event.name}" for editing.`,
        });
      } catch (err) {
        setPrefillState({
          status: "error",
          error: err?.message || "Unable to load event hierarchy.",
        });
      }
    },
    [applyEventHierarchy, resetWizardState],
  );

  const handleDuplicateEventSelection = useCallback(
    async (event) => {
      const value = event.target.value;
      setSelectedEventId(value);
      if (!value) {
        setPrefillState({ status: "idle", error: null });
        resetWizardState();
        return;
      }
      setPrefillState({ status: "loading", error: null });
      try {
        const hierarchy = await getEventHierarchy(value);
        const sourceName = hierarchy?.event?.name || "event";
        const cloneable = stripHierarchyForClone(hierarchy);
        if (!cloneable) {
          throw new Error("Unable to duplicate this event.");
        }
        applyEventHierarchy(cloneable, { asClone: true });
        // The source event was only a template; clear the selection so the copy
        // is treated as a brand-new event (and no "refresh from DB" appears).
        setSelectedEventId("");
        setPrefillState({ status: "success", error: null });
        setFormNotice({
          type: "success",
          message: `Copied structure from "${sourceName}". Give the new event a name and dates.`,
        });
      } catch (err) {
        setPrefillState({
          status: "error",
          error: err?.message || "Unable to load event hierarchy.",
        });
      }
    },
    [applyEventHierarchy, resetWizardState],
  );

  const handleRefreshEventFromDatabase = useCallback(async () => {
    if (!selectedEventId || prefillState.status === "loading") {
      return;
    }

    const shouldRefresh =
      typeof window === "undefined" ||
      window.confirm(
        "Refresh this event from the database? All local wizard data for this event will be wiped in this browser and replaced with the latest database data.",
      );

    if (!shouldRefresh) {
      return;
    }

    setPrefillState({ status: "loading", error: null });
    setFormNotice(null);
    setSubmissionState({
      status: "idle",
      error: null,
      eventId: null,
      summary: null,
    });

    try {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(WIZARD_DRAFT_STORAGE_KEY);
      }
      persistedDraftRef.current = {};
      // Wipe the stale snapshot up front so a failed refresh leaves a clean
      // slate rather than resurrecting the previous event on the next reload.
      setOriginalHierarchy(null);
      const hierarchy = await getEventHierarchy(selectedEventId);
      applyEventHierarchy(hierarchy);
      setPrefillState({ status: "success", error: null });
      setFormNotice({
        type: "success",
        message: `Local wizard data was wiped and "${hierarchy.event.name}" was reloaded from the database.`,
      });
    } catch (err) {
      const message = err?.message || "Unable to refresh event hierarchy.";
      setPrefillState({
        status: "error",
        error: message,
      });
      setFormNotice({ type: "error", message });
    }
  }, [applyEventHierarchy, prefillState.status, selectedEventId, setOriginalHierarchy]);

  const handleVenueFieldChange = (event) => {
    const { name, value } = event.target;
    setVenueForm((prev) => ({ ...prev, [name]: value }));
  };

  const [coordinatePaste, setCoordinatePaste] = useState("");
  const [coordinateResult, setCoordinateResult] = useState(null);

  const handleApplyCoordinates = () => {
    const result = parseCoordinates(coordinatePaste);
    setCoordinateResult(result);
    if (result.error) return;
    setVenueForm((prev) => ({
      ...prev,
      latitude: String(result.lat),
      longitude: String(result.lng),
    }));
  };

  const handleAssignExistingVenue = (venueId) => {
    const selection = availableVenueLookup.get(venueId);
    if (!selection) {
      setFormNotice({
        type: "error",
        message: "That venue is no longer available. Please refresh.",
      });
      return;
    }
    const duplicate = eventVenues.some(
      (venue) => venue.venueId && venue.venueId === selection.id,
    );
    if (duplicate) {
      setFormNotice({
        type: "error",
        message: "That venue is already assigned to this event.",
      });
      return;
    }
    setFormNotice(null);
    setEventVenues((prev) => [
      ...prev,
      {
        id: selection.id,
        venueId: selection.id,
        name: selection.name || "",
        city: selection.city || "",
        location: selection.location || "",
        notes: selection.notes || "",
        latitude:
          selection.latitude === null || selection.latitude === undefined
            ? ""
            : String(selection.latitude),
        longitude:
          selection.longitude === null || selection.longitude === undefined
            ? ""
            : String(selection.longitude),
      },
    ]);
  };

  const handleVenueSubmit = (event) => {
    event.preventDefault();
    const trimmedName = venueForm.name.trim();
    const trimmedCity = venueForm.city.trim();
    const trimmedLocation = venueForm.location.trim();
    if (!trimmedName || !trimmedCity || !trimmedLocation) {
      setFormNotice({
        type: "error",
        message: "Venue name, city, and location are required.",
      });
      return;
    }
    const payload = {
      id: venueForm.id,
      venueId: venueForm.venueId || null,
      name: trimmedName,
      city: trimmedCity,
      location: trimmedLocation,
      notes: (venueForm.notes || "").trim(),
      latitude: venueForm.latitude,
      longitude: venueForm.longitude,
    };
    setFormNotice(null);
    if (venueForm.id) {
      setEventVenues((prev) =>
        prev.map((venue) =>
          venue.id === venueForm.id ? { ...venue, ...payload } : venue,
        ),
      );
    } else {
      setEventVenues((prev) => [
        ...prev,
        { ...payload, id: createId() },
      ]);
    }
    setVenueForm(INITIAL_VENUE_FORM);
  };

  const handleVenueEdit = (targetId) => {
    const target = eventVenues.find((venue) => venue.id === targetId);
    if (!target) {
      return;
    }
    setVenueMode("create");
    setVenueForm({
      id: target.id,
      venueId: target.venueId || "",
      name: target.name || "",
      city: target.city || "",
      location: target.location || "",
      notes: target.notes || "",
      latitude: target.latitude ?? "",
      longitude: target.longitude ?? "",
    });
  };

  const handleVenueRemove = (targetId) => {
    setEventVenues((prev) => prev.filter((venue) => venue.id !== targetId));
    if (venueForm.id === targetId) {
      setVenueForm(INITIAL_VENUE_FORM);
    }
    if (matchForm.venueRefId === targetId) {
      setMatchForm((prev) => ({ ...prev, venueRefId: "" }));
    }
    setDivisions((prev) => {
      let changed = false;
      const next = prev.map((division) => ({
        ...division,
        pools: (division.pools || []).map((pool) => ({
          ...pool,
          matches: (pool.matches || []).map((match) => {
            if (match.venueRefId !== targetId) {
              return match;
            }
            changed = true;
            return { ...match, venueRefId: "", venueLabel: "" };
          }),
        })),
      }));
      return changed ? next : prev;
    });
  };

  const handleVenueCancelEdit = () => {
    setVenueForm(INITIAL_VENUE_FORM);
  };

  const setRuleValue = (path, value) => {
    setRules((prev) => {
      const next = { ...prev };
      let node = next;
      for (let i = 0; i < path.length - 1; i += 1) {
        const key = path[i];
        node[key] = { ...node[key] };
        node = node[key];
      }
      node[path[path.length - 1]] = value;
      return next;
    });
  };

  const handleRuleNumberInput = (path) => (event) => {
    const raw = event.target.value;
    if (raw === "") {
      setRuleValue(path, null);
      return;
    }
    const parsed = Number(raw);
    setRuleValue(path, Number.isNaN(parsed) ? null : parsed);
  };

  const handleRuleBooleanInput = (path) => (event) => {
    setRuleValue(path, event.target.value === "true");
  };

  const resolveTeamSelection = (value) => {
    const input = (value || "").trim();
    if (!input) {
      return null;
    }
    const normalized = input.toLowerCase();
    return (
      teamOptions.find((team) => {
        if (!team) return false;
        if (team.id === input) return true;
        if (team.name?.toLowerCase() === normalized) return true;
        if (team.short_name && team.short_name.toLowerCase() === normalized)
          return true;
        if (formatTeamOptionLabel(team).toLowerCase() === normalized)
          return true;
        return false;
      }) || null
    );
  };

  const updateEvent = (event) => {
    const { name, value } = event.target;
    setEvent((prev) => ({ ...prev, [name]: value }));
  };

  const upsertDivision = (payload) => {
    if (payload.id) {
      setDivisions((prev) =>
        prev.map((division) =>
          division.id === payload.id
            ? {
                ...division,
                name: payload.name,
                level: payload.level,
              }
            : division,
        ),
      );
      return payload.id;
    }
    const id = createId();
    setDivisions((prev) => [
      ...prev,
      {
        id,
        name: payload.name,
        level: payload.level,
        pools: [],
        divisionTeams: [],
      },
    ]);
    return id;
  };

  const upsertPool = (divisionId, payload) => {
    setDivisions((prev) =>
      prev.map((division) => {
        if (division.id !== divisionId) return division;
        const pools = division.pools || [];
        if (payload.id) {
          return {
            ...division,
            pools: pools.map((pool) =>
              pool.id === payload.id ? { ...pool, name: payload.name } : pool,
            ),
          };
        }
        return {
          ...division,
          pools: [
            ...pools,
            { id: createId(), name: payload.name, teams: [], matches: [] },
          ],
        };
      }),
    );
  };

  const upsertPoolEntity = (poolId, updater) => {
    setDivisions((prev) =>
      prev.map((division) => ({
        ...division,
        pools: (division.pools || []).map((pool) =>
          pool.id === poolId ? updater(pool) : pool,
        ),
      })),
    );
  };

  const removePool = (poolId) => {
    setDivisions((prev) =>
      prev.map((division) => ({
        ...division,
        pools: (division.pools || []).filter((pool) => pool.id !== poolId),
      })),
    );
    setPoolForm((prev) =>
      prev.id === poolId
        ? { id: null, divisionId: prev.divisionId, name: "" }
        : prev,
    );
    setTeamForm((prev) =>
      prev.poolId === poolId
        ? { id: null, poolId: "", name: "", seed: "" }
        : prev,
    );
    setMatchForm((prev) =>
      prev.poolId === poolId
        ? createEmptyMatchForm()
        : prev,
    );
  };

  const handleDivisionSubmit = (event) => {
    event.preventDefault();
    const trimmed = divisionForm.name.trim();
    if (!trimmed) return;
    const id = upsertDivision({ ...divisionForm, name: trimmed });
    setDivisionForm({ id: null, name: "", level: "" });
    setPoolForm((prev) => ({ ...prev, divisionId: id }));
    setDivisionTeamForm((prev) => ({ ...prev, divisionId: id }));
  };

  const handlePoolSubmit = (event) => {
    event.preventDefault();
    const divisionId = poolForm.divisionId || activeDivision?.id;
    const name = poolForm.name.trim();
    if (!divisionId || !name) return;
    upsertPool(divisionId, poolForm.id ? poolForm : { name });
    setPoolForm({ id: null, divisionId, name: "" });
  };

  const assignTeamToDivision = useCallback(
    (divisionId, team) => {
      const divisionEntry =
        divisions.find((division) => division.id === divisionId) || null;
      if (!divisionEntry) {
        return false;
      }
      const existingTeams = divisionEntry.divisionTeams || [];
      if (existingTeams.some((entry) => entry.teamId === team.id)) {
        setFormNotice({
          type: "error",
          message: "That team is already assigned to this division.",
        });
        return false;
      }
      setFormNotice(null);
      setDivisions((prev) =>
        prev.map((division) => {
          if (division.id !== divisionId) {
            return division;
          }
          const nextTeams = [
            ...(division.divisionTeams || []),
            {
              id: createId(),
              teamId: team.id,
              name: team.name,
              shortName: team.short_name || null,
              displayLabel: formatTeamOptionLabel(team),
            },
          ];
          return { ...division, divisionTeams: nextTeams };
        }),
      );
      return true;
    },
    [divisions],
  );

  const handleDivisionTeamSubmit = (event) => {
    event.preventDefault();
    const divisionId = divisionTeamForm.divisionId || divisions[0]?.id;
    const name = divisionTeamForm.name.trim();
    if (!divisionId || !name) return;
    const selected = resolveTeamSelection(name);
    if (!selected) {
      setFormNotice({
        type: "error",
        message: "Select a valid team from the teams directory.",
      });
      return;
    }
    const assigned = assignTeamToDivision(divisionId, selected);
    if (assigned) {
      setDivisionTeamForm((prev) => ({ ...prev, divisionId, name: "" }));
    }
  };

  const handleCreateTeamSubmit = async (event) => {
    event.preventDefault();
    const divisionId = divisionTeamForm.divisionId || divisions[0]?.id;
    const name = createTeamForm.name.trim();
    const shortName = createTeamForm.shortName.trim();
    if (!divisionId) {
      setCreateTeamState({
        status: "error",
        error: "Select a division before creating a team.",
      });
      return;
    }
    if (!name) {
      setCreateTeamState({
        status: "error",
        error: "Team name is required.",
      });
      return;
    }
    setCreateTeamState({ status: "loading", error: null });
    try {
      const created = await createTeam({
        name,
        shortName: shortName || null,
      });
      setTeamOptions((prev) => {
        const exists = prev.some((team) => team.id === created.id);
        const next = exists ? prev : [...prev, created];
        return next.slice().sort((a, b) => (a.name || "").localeCompare(b.name || ""));
      });
      const assigned = assignTeamToDivision(divisionId, created);
      setCreateTeamForm({ name: "", shortName: "" });
      setCreateTeamState({ status: "success", error: null });
      if (assigned) {
        setFormNotice({
          type: "success",
          message: `Created "${created.name}" and added to the division.`,
        });
      }
    } catch (err) {
      setCreateTeamState({
        status: "error",
        error: err?.message || "Unable to create team.",
      });
    }
  };

  // Removing a team also removes its matches from the plan, and saving then
  // deletes them, taking their logs, player stats and spirit scores with them.
  // So a team with any match already played (no longer pending, a score
  // entered, or point-by-point entries logged) is refused: a withdrawn team's
  // remaining games are recorded as forfeits instead.
  const removeDivisionTeam = async (divisionId, entryId, teamId) => {
    const division = divisions.find((entry) => entry.id === divisionId);
    const teamMatches = (division?.pools || []).flatMap((pool) =>
      (pool.matches || []).filter(
        (match) => teamId && (match.teamAId === teamId || match.teamBId === teamId),
      ),
    );
    if (teamMatches.length) {
      let withLogs = new Set();
      try {
        withLogs = await findMatchIdsWithLogs(teamMatches.map((match) => match.id));
      } catch (err) {
        setFormNotice({
          type: "error",
          message: `Could not check this team's matches, so it was not removed. ${err?.message || ""}`.trim(),
        });
        return;
      }
      const played = teamMatches.filter(
        (match) =>
          !isPendingStatus(match.status || MATCH_STATUS.SCHEDULED) ||
          scoreIsSet(match.scoreA) ||
          scoreIsSet(match.scoreB) ||
          withLogs.has(match.id),
      );
      if (played.length) {
        const names = played
          .slice(0, 5)
          .map((match) => `${match.teamALabel || match.teamA || "TBC"} vs ${match.teamBLabel || match.teamB || "TBC"}`)
          .join("; ");
        const more = played.length > 5 ? ` and ${played.length - 5} more` : "";
        setFormNotice({
          type: "error",
          message:
            `This team cannot be removed: ${played.length} of its matches ${played.length === 1 ? "has" : "have"} already been played (${names}${more}). ` +
            "Removing it would delete those results. Record its remaining matches as forfeits instead.",
        });
        return;
      }
    }
    setDivisions((prev) =>
      prev.map((division) => {
        if (division.id !== divisionId) {
          return division;
        }
        return {
          ...division,
          divisionTeams: (division.divisionTeams || []).filter(
            (team) => team.id !== entryId,
          ),
          pools: (division.pools || []).map((pool) => ({
            ...pool,
            teams: (pool.teams || []).filter(
              (team) => team.teamId !== teamId,
            ),
            matches: (pool.matches || []).filter(
              (match) =>
                match.teamAId !== teamId && match.teamBId !== teamId,
            ),
          })),
        };
      }),
    );
  };

  const handleTeamSubmit = (event) => {
    event.preventDefault();
    const name = teamForm.name.trim();
    const poolId = teamForm.poolId || activePool?.id;
    if (!poolId || !name) return;
    const selected = resolveTeamSelection(name);
    if (!selected) {
      setFormNotice({
        type: "error",
        message: "Select a valid team from the teams directory.",
      });
      return;
    }
    const divisionForPool = poolDivisionMap.get(poolId);
    if (!divisionForPool) {
      setFormNotice({
        type: "error",
        message: "Assign this pool to a division with teams before adding entries.",
      });
      return;
    }
    const divisionTeams = divisionForPool.divisionTeams || [];
    if (!divisionTeams.some((team) => team.teamId === selected.id)) {
      setFormNotice({
        type: "error",
        message: "Only teams assigned to this division can be added to its pools.",
      });
      return;
    }
    setFormNotice(null);
    upsertPoolEntity(poolId, (pool) => {
      const teams = pool.teams || [];
      if (teamForm.id) {
        return {
          ...pool,
          teams: teams.map((team) =>
            team.id === teamForm.id
              ? {
                  ...team,
                  name: selected.name,
                  shortName: selected.short_name || null,
                  teamId: selected.id,
                  displayLabel: formatTeamOptionLabel(selected),
                  seed: teamForm.seed,
                }
              : team,
          ),
        };
      }
      return {
        ...pool,
        teams: [
          ...teams,
          {
            id: createId(),
            name: selected.name,
            shortName: selected.short_name || null,
            teamId: selected.id,
            displayLabel: formatTeamOptionLabel(selected),
            seed: teamForm.seed,
          },
        ],
      };
    });
    setTeamForm({ id: null, poolId, teamId: "", name: "", seed: "" });
  };

  const handleMatchSubmit = (event) => {
    event.preventDefault();
    const poolId =
      matchForm.matchPoolId ||
      matchForm.poolId ||
      teamForm.poolId ||
      activePool?.id;
    const teamA = matchForm.teamA.trim();
    const teamB = matchForm.teamB.trim();
    if (!poolId || !teamA || !teamB) return;
    const teamASelection = resolveTeamSelection(teamA);
    const teamBSelection = resolveTeamSelection(teamB);
    if (!teamASelection || !teamBSelection) {
      setFormNotice({
        type: "error",
        message: "Team A and Team B must be selected from the teams directory.",
      });
      return;
    }
    const divisionForPool = poolDivisionMap.get(poolId);
    if (!divisionForPool) {
      setFormNotice({
        type: "error",
        message: "Assign this pool to a division with teams before scheduling matches.",
      });
      return;
    }
    const divisionTeams = divisionForPool.divisionTeams || [];
    const belongsToDivision = (teamId) =>
      divisionTeams.some((team) => team.teamId === teamId);
    if (
      !belongsToDivision(teamASelection.id) ||
      !belongsToDivision(teamBSelection.id)
    ) {
      setFormNotice({
        type: "error",
        message:
          "Matches can only include teams that are assigned to the pool's division.",
      });
      return;
    }
    const selectedVenue =
      eventVenues.find((venue) => venue.id === matchForm.venueRefId) || null;
    // Only allow a starting team that is one of the two competing teams.
    const startingTeamId =
      matchForm.startingTeamId === teamASelection.id ||
      matchForm.startingTeamId === teamBSelection.id
        ? matchForm.startingTeamId
        : "";
    const parseScore = (value) => {
      if (value === "" || value === null || value === undefined) {
        return "";
      }
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : "";
    };
    setFormNotice(null);
    upsertPoolEntity(poolId, (pool) => {
      const matches = pool.matches || [];
      const next = {
        id: matchForm.id || createId(),
        teamA: teamASelection.name,
        teamAId: teamASelection.id,
        teamB: teamBSelection.name,
        teamBId: teamBSelection.id,
        start: matchForm.start,
        status: matchForm.status,
        teamALabel: formatTeamOptionLabel(teamASelection),
        teamBLabel: formatTeamOptionLabel(teamBSelection),
        venueRefId: selectedVenue?.id || "",
        venueLabel: selectedVenue ? formatVenueOptionLabel(selectedVenue) : "",
        scoreA: parseScore(matchForm.scoreA),
        scoreB: parseScore(matchForm.scoreB),
        startingTeamId,
        abbaPattern: (matchForm.abbaPattern || "").trim(),
        scorekeeperId: (matchForm.scorekeeperId || "").trim(),
        captainsConfirmed: Boolean(matchForm.captainsConfirmed),
      };
      if (matchForm.id) {
        return {
          ...pool,
          matches: matches
            .map((match) => (match.id === matchForm.id ? next : match))
            .slice()
            .sort(compareMatchSchedule),
        };
      }
      return {
        ...pool,
        matches: [...matches, next].slice().sort(compareMatchSchedule),
      };
    });
    setMatchForm(
      createEmptyMatchForm({
        poolId,
        matchPoolId: poolId,
      }),
    );
  };

  // Helper blueprint: generate a pool's fixtures in one go from the teams
  // already assigned to it. Dates and venues are intentionally left blank —
  // the TD fills those in on the Round planning form afterwards.
  const blueprintDivisionOptions = useMemo(
    () =>
      divisions.filter((division) => (division.pools || []).length > 0),
    [divisions],
  );

  const blueprintDivision = useMemo(
    () =>
      blueprintDivisionOptions.find(
        (division) => division.id === blueprintForm.divisionId,
      ) || null,
    [blueprintDivisionOptions, blueprintForm.divisionId],
  );

  const blueprintPool = useMemo(() => {
    if (!blueprintDivision) return null;
    return (
      (blueprintDivision.pools || []).find(
        (pool) => pool.id === blueprintForm.poolId,
      ) || null
    );
  }, [blueprintDivision, blueprintForm.poolId]);

  // What the selected blueprint would add, given what the pool already has.
  const blueprintPreview = useMemo(() => {
    // Only pool entries still linked to a real team can become fixtures — the
    // match rows are keyed by teamId, and an unlinked entry would collide with
    // every other unlinked entry.
    const allPoolTeams = blueprintPool?.teams || [];
    const poolTeams = allPoolTeams.filter((team) => team.teamId);
    const unlinkedCount = allPoolTeams.length - poolTeams.length;
    if (blueprintForm.type !== "round_robin" || poolTeams.length < 2) {
      return {
        rounds: [],
        newCount: 0,
        existingCount: 0,
        teamCount: poolTeams.length,
        unlinkedCount,
      };
    }
    const existingKeys = new Set(
      (blueprintPool.matches || []).map((match) =>
        matchPairKey(match.teamAId, match.teamBId),
      ),
    );
    const rounds = buildRoundRobinRounds(poolTeams).map((pairings) =>
      pairings.map(([home, away]) => ({
        home,
        away,
        duplicate: existingKeys.has(matchPairKey(home.teamId, away.teamId)),
      })),
    );
    let newCount = 0;
    let existingCount = 0;
    rounds.forEach((pairings) =>
      pairings.forEach((pairing) => {
        if (pairing.duplicate) existingCount += 1;
        else newCount += 1;
      }),
    );
    return {
      rounds,
      newCount,
      existingCount,
      teamCount: poolTeams.length,
      unlinkedCount,
    };
  }, [blueprintPool, blueprintForm.type]);

  const handleApplyBlueprint = () => {
    if (!blueprintPool) {
      setFormNotice({
        type: "error",
        message: "Select a division and pool before generating a blueprint.",
      });
      return;
    }
    if (blueprintPreview.newCount === 0) {
      setFormNotice({
        type: "error",
        message:
          blueprintPreview.teamCount < 2
            ? "Assign at least two teams to this pool before generating matches."
            : "Every fixture in this blueprint already exists for the pool.",
      });
      return;
    }
    const poolId = blueprintPool.id;
    setFormNotice(null);
    upsertPoolEntity(poolId, (pool) => {
      const existing = pool.matches || [];
      const seenKeys = new Set(
        existing.map((match) => matchPairKey(match.teamAId, match.teamBId)),
      );
      const generated = [];
      blueprintPreview.rounds.forEach((pairings) => {
        pairings.forEach(({ home, away }) => {
          const key = matchPairKey(home.teamId, away.teamId);
          if (seenKeys.has(key)) return;
          seenKeys.add(key);
          generated.push({
            id: createId(),
            teamA: home.name,
            teamAId: home.teamId,
            teamB: away.name,
            teamBId: away.teamId,
            teamALabel: home.displayLabel || home.name,
            teamBLabel: away.displayLabel || away.name,
            start: "",
            status: "scheduled",
            venueRefId: "",
            venueLabel: "",
            scoreA: "",
            scoreB: "",
            startingTeamId: "",
            abbaPattern: "",
            scorekeeperId: "",
            captainsConfirmed: false,
          });
        });
      });
      return {
        ...pool,
        matches: [...existing, ...generated].slice().sort(compareMatchSchedule),
      };
    });
    setFormNotice({
      type: "success",
      message: `Added ${blueprintPreview.newCount} match${
        blueprintPreview.newCount === 1 ? "" : "es"
      } to ${blueprintPool.name || "the pool"}. Set dates and venues on the Round planning form below.`,
    });
  };

  const handleAddBracket = () => {
    setBrackets((prev) => [...prev, createEmptyBracket()]);
  };

  // Apply a standard template as a wizard sketch. The wizard can only express
  // pool_rank sources, so seed-round nodes (all sources are seeds) get filled
  // pool_rank sources via default cross-pool seeding; every other node shows as
  // an empty placeholder. The sketch remembers its template and each game's
  // template key, so on save seedEventBracketsIfEmpty rebuilds it with the
  // template's full winner/loser wiring (as long as no game was added or
  // removed).
  const handleApplyWizardTemplate = (templateIdValue) => {
    const template = getTemplateById(templateIdValue);
    if (!template) return;
    const seedMap = defaultSeedMap(template.seedCount, poolOptions);
    const sketchSourceForSeed = (seedNumber) => {
      const preset = seedMap[seedNumber];
      const pool = preset ? poolOptions[preset.poolIndex] : null;
      return {
        divisionName: pool?.divisionName || "",
        poolName: pool?.name || "",
        rank: pool ? String(preset.rank || 1) : "",
      };
    };
    setBrackets((prev) => [...prev, buildTemplateSketch(template, sketchSourceForSeed, template.label)]);
  };

  // A template as a wizard sketch, its seeds taken from sketchSourceForSeed.
  const buildTemplateSketch = (template, sketchSourceForSeed, name) => {
    const toSketchSource = (source) =>
      source?.kind === "seed"
        ? sketchSourceForSeed(source.seed)
        : createEmptyBracketSource();
    const nodes = template.nodes.map((node) =>
      createEmptyBracketNode({
        templateKey: node.key,
        name: node.name || "",
        round: node.round ? String(node.round) : "",
        position: node.position ? String(node.position) : "",
        // Only seed-only nodes are fully expressible; others become empty
        // placeholders (their winner/loser sources can't be sketched here).
        sourceA: isSeedOnlyNode(node)
          ? toSketchSource(node.sourceA)
          : createEmptyBracketSource(),
        sourceB: isSeedOnlyNode(node)
          ? toSketchSource(node.sourceB)
          : createEmptyBracketSource(),
      }),
    );
    return createEmptyBracket({
      name,
      type: template.bracketType,
      templateId: template.id,
      nodes,
    });
  };

  // AI helper: the templates it may use (the wizard offers no Swiss draw).
  const aiPlayoffTemplates = useMemo(
    () => listTemplates().filter((template) => template.bracketType !== "swiss"),
    [],
  );

  // AI helper: fill the checked answer into the draft, as the blueprint does.
  const handleApplyAiResult = (result) => {
    const byPool = new Map();
    result.matches.forEach((row) => {
      if (!byPool.has(row.poolId)) byPool.set(row.poolId, []);
      byPool.get(row.poolId).push({
        id: createId(),
        teamA: row.teamA.name,
        teamAId: row.teamA.teamId,
        teamB: row.teamB.name,
        teamBId: row.teamB.teamId,
        teamALabel: row.teamA.displayLabel || row.teamA.name,
        teamBLabel: row.teamB.displayLabel || row.teamB.name,
        start: row.start,
        status: "scheduled",
        venueRefId: row.venue?.id || "",
        venueLabel: row.venue ? formatVenueOptionLabel(row.venue) : "",
        scoreA: "",
        scoreB: "",
        startingTeamId: "",
        abbaPattern: "",
        scorekeeperId: "",
        captainsConfirmed: false,
      });
    });
    byPool.forEach((added, poolId) => {
      upsertPoolEntity(poolId, (pool) => ({
        ...pool,
        matches: [...(pool.matches || []), ...added].slice().sort(compareMatchSchedule),
      }));
    });
    const sketches = result.playoffs
      .map((playoff) => {
        const template = getTemplateById(playoff.templateId);
        return template ? buildTemplateSketch(template, (seed) => playoff.seeds[seed], playoff.name) : null;
      })
      .filter(Boolean);
    if (sketches.length) setBrackets((prev) => [...prev, ...sketches]);
    setFormNotice({
      type: "success",
      message: `AI helper added ${result.matches.length} match${result.matches.length === 1 ? "" : "es"}${
        sketches.length ? ` and ${sketches.length} playoff bracket${sketches.length === 1 ? "" : "s"} (see Playoffs)` : ""
      }. Check them before publishing.`,
    });
  };

  const handleRemoveBracket = (bracketId) => {
    setBrackets((prev) => prev.filter((bracket) => bracket.id !== bracketId));
  };

  const handleBracketFieldChange = (bracketId, field, value) => {
    setBrackets((prev) =>
      prev.map((bracket) =>
        bracket.id === bracketId ? { ...bracket, [field]: value } : bracket,
      ),
    );
  };

  const handleAddBracketNode = (bracketId) => {
    setBrackets((prev) =>
      prev.map((bracket) =>
        bracket.id === bracketId
          ? { ...bracket, nodes: [...(bracket.nodes || []), createEmptyBracketNode()] }
          : bracket,
      ),
    );
  };

  const handleRemoveBracketNode = (bracketId, nodeId) => {
    setBrackets((prev) =>
      prev.map((bracket) =>
        bracket.id === bracketId
          ? {
              ...bracket,
              nodes: (bracket.nodes || []).filter((node) => node.id !== nodeId),
            }
          : bracket,
      ),
    );
  };

  const handleBracketNodeFieldChange = (bracketId, nodeId, field, value) => {
    setBrackets((prev) =>
      prev.map((bracket) =>
        bracket.id === bracketId
          ? {
              ...bracket,
              nodes: (bracket.nodes || []).map((node) =>
                node.id === nodeId ? { ...node, [field]: value } : node,
              ),
            }
          : bracket,
      ),
    );
  };

  const handleBracketNodeSourceChange = (
    bracketId,
    nodeId,
    sourceKey,
    field,
    value,
  ) => {
    setBrackets((prev) =>
      prev.map((bracket) =>
        bracket.id === bracketId
          ? {
              ...bracket,
              nodes: (bracket.nodes || []).map((node) =>
                node.id === nodeId
                  ? {
                      ...node,
                      [sourceKey]: {
                        ...node[sourceKey],
                        [field]: value,
                        // Clearing the division clears its pool to avoid an
                        // orphaned pool reference.
                        ...(field === "divisionName" ? { poolName: "" } : {}),
                      },
                    }
                  : node,
              ),
            }
          : bracket,
      ),
    );
  };

  useEffect(() => {
    let ignore = false;
    async function loadTeams() {
      setTeamOptionsLoading(true);
      setTeamOptionsError(null);
      try {
        const rows = await getAllTeams(500);
        if (!ignore) {
          setTeamOptions(rows || []);
        }
      } catch (err) {
        if (!ignore) {
          setTeamOptionsError(err.message || "Unable to load teams directory.");
        }
      } finally {
        if (!ignore) {
          setTeamOptionsLoading(false);
        }
      }
    }
    loadTeams();
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    async function loadVenues() {
      setAvailableVenuesLoading(true);
      setAvailableVenuesError(null);
      try {
        const rows = await listAvailableVenues(500);
        if (!ignore) {
          setAvailableVenues(rows || []);
        }
      } catch (err) {
        if (!ignore) {
          setAvailableVenuesError(
            err?.message || "Unable to load venues directory.",
          );
        }
      } finally {
        if (!ignore) {
          setAvailableVenuesLoading(false);
        }
      }
    }
    loadVenues();
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    setFormNotice(null);
  }, [step]);

  useEffect(() => {
    if (divisions.length === 0) {
      if (divisionTeamForm.divisionId) {
        setDivisionTeamForm((prev) => ({ ...prev, divisionId: "" }));
      }
      return;
    }
    const exists = divisions.some(
      (division) => division.id === divisionTeamForm.divisionId,
    );
    if (!exists) {
      setDivisionTeamForm((prev) => ({ ...prev, divisionId: divisions[0].id }));
    }
  }, [divisions, divisionTeamForm.divisionId]);

  useEffect(() => {
    if (venueMode === "create") {
      setVenueSearch("");
    } else if (venueMode === "existing") {
      setVenueForm(INITIAL_VENUE_FORM);
    }
  }, [venueMode]);

  useEffect(() => {
    if (rules.format !== "wfdfChampionship") {
      preserveLoadedRulesRef.current = false;
      return;
    }
    if (preserveLoadedRulesRef.current) {
      preserveLoadedRulesRef.current = false;
      return;
    }
    setRules((prev) => {
      const next = cloneDefaultRules();
      if (prev.format === next.format && JSON.stringify(prev) === JSON.stringify(next)) {
        return prev;
      }
      return next;
    });
  }, [rules.format]);

  useEffect(() => {
    if (rules.division === "mixed") {
      if (!rules.mixedRatio?.isEnabled) {
        setRuleValue(["mixedRatio", "isEnabled"], true);
      }
      return;
    }
    if (rules.mixedRatio?.isEnabled) {
      setRuleValue(["mixedRatio", "isEnabled"], false);
    }
  }, [rules.division, rules.mixedRatio?.isEnabled]);

  useEffect(() => {
    setDivisions((prev) => {
      if (!prev.length) {
        return prev;
      }
      const lookup = new Map();
      eventVenues.forEach((venue) => {
        if (venue.id) {
          lookup.set(venue.id, venue);
        }
        if (venue.venueId) {
          lookup.set(venue.venueId, venue);
        }
      });
      let changed = false;
      const next = prev.map((division) => ({
        ...division,
        pools: (division.pools || []).map((pool) => ({
          ...pool,
          matches: (pool.matches || []).map((match) => {
            if (!match.venueRefId) {
              if (match.venueLabel) {
                changed = true;
                return { ...match, venueLabel: "" };
              }
              return match;
            }
            const venue = lookup.get(match.venueRefId);
            const nextLabel = venue
              ? formatVenueOptionLabel(venue)
              : "";
            if (match.venueLabel === nextLabel) {
              return match;
            }
            changed = true;
            return { ...match, venueLabel: nextLabel };
          }),
        })),
      }));
      return changed ? next : prev;
    });
  }, [eventVenues]);

  const summary = useMemo(() => {
    const poolCount = divisions.reduce(
      (total, division) => total + (division.pools?.length || 0),
      0,
    );
    const teamCount = divisions.reduce(
      (total, division) =>
        total +
        (division.pools || []).reduce(
          (bucket, pool) => bucket + (pool.teams?.length || 0),
          0,
        ),
      0,
    );
    const matchCount = divisions.reduce(
      (total, division) =>
        total +
        (division.pools || []).reduce(
          (bucket, pool) => bucket + (pool.matches?.length || 0),
          0,
        ),
      0,
    );
    const eventVenueCount = eventVenues.length;
    return { poolCount, teamCount, matchCount, eventVenueCount };
  }, [divisions, eventVenues]);

  const derivedSubmissionCounts = useMemo(() => {
    let validTeams = 0;
    let validMatches = 0;
    divisions.forEach((division) => {
      (division.pools || []).forEach((pool) => {
        (pool.teams || []).forEach((team) => {
          if (team?.teamId) {
            validTeams += 1;
          }
        });
        (pool.matches || []).forEach((match) => {
          if (match?.teamAId && match?.teamBId) {
            validMatches += 1;
          }
        });
      });
    });
    return { validTeams, validMatches };
  }, [divisions]);

  // Only a name is required. Divisions, pools and teams are optional so an
  // event can be created as a placeholder while its format is still unknown;
  // the public event page shows such an event as "in planning" until it has
  // teams or matches (EventWorkspaceTemplate).
  const isSubmissionReady = useMemo(() => {
    const hasEventBasics = Boolean(event.name && event.name.trim());
    const hasSelectedEvent =
      eventMode === "edit" ? Boolean(selectedEventId) : true;
    return hasEventBasics && hasSelectedEvent;
  }, [event.name, eventMode, selectedEventId]);

  const isPlaceholderEvent = derivedSubmissionCounts.validTeams === 0;

  const confirmationChecklist = useMemo(() => {
    const hasEventBasics = Boolean(event.name && event.name.trim());
    const hasSelectedEvent =
      eventMode === "edit" ? Boolean(selectedEventId) : true;

    return [
      {
        key: "event",
        label: "Event name captured",
        detail: hasEventBasics
          ? event.name.trim()
          : "Add an event name in the Event step.",
        isComplete: hasEventBasics,
      },
      ...(eventMode === "edit"
        ? [
            {
              key: "selected-event",
              label: "Existing event selected",
              detail: hasSelectedEvent
                ? "The selected event will be updated."
                : "Choose the event to edit in the Event step.",
              isComplete: hasSelectedEvent,
            },
          ]
        : []),
    ];
  }, [event.name, eventMode, selectedEventId]);

  // Secondary line under the stepper mode chip: which event edit/duplicate is
  // working from, or a prompt when none has been picked yet.
  const stepperModeDetail = useMemo(() => {
    if (eventMode !== "edit" && eventMode !== "duplicate") {
      return "";
    }
    if (!selectedEventId) {
      return "No source event selected";
    }
    const source = existingEvents.find(
      (existing) => existing.id === selectedEventId,
    );
    return source?.name || event.name || "Source event selected";
  }, [eventMode, selectedEventId, existingEvents, event.name]);

  const isEditingExistingEvent = eventMode === "edit" && Boolean(selectedEventId);

  const renderEventStep = () => {
    const eventFieldsDisabled = eventMode === "edit" && !selectedEventId;
    const isRulesLocked = rules.format === "wfdfChampionship";
    const isMixedDivision = rules.division === "mixed";
    return (
      <div className="wizard-panels-2col">
      <Panel variant="tinted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader title="Create, edit, or duplicate" />
        <div className="wizard-grid wizard-gap-md wizard-grid-cols-123">
          {[
            {
              key: "create",
              title: "Create new event",
              description: "Start from a blank canvas.",
            },
            {
              key: "edit",
              title: "Edit existing event",
              description: "Load an event to revise structure.",
            },
            {
              key: "duplicate",
              title: "Duplicate existing event",
              description: "Copy an event's structure into a new one.",
            },
          ].map((option) => {
            const isSelected = eventMode === option.key;
            const isRestricted = ADMIN_ONLY_EVENT_MODES.has(option.key) && !isAdmin;
            return (
              <label
                key={option.key}
                className={mergeClassNames(
                  "wizard-option",
                  isSelected && "is-selected",
                  isRestricted && "is-disabled",
                )}
                title={
                  isRestricted
                    ? "Only admins can create new events, including by duplicating one."
                    : undefined
                }
              >
                <div className="wizard-flex wizard-items-center wizard-gap-sm">
                  <input
                    type="radio"
                    name="event-mode"
                    value={option.key}
                    checked={isSelected}
                    disabled={isRestricted}
                    onChange={() => handleModeChange(option.key)}
                  />
                  <div>
                    <p className="wizard-flex wizard-items-center wizard-gap-sm wizard-text-strong">
                      {option.title}
                      {isRestricted && (
                        <Chip variant="admin">Restricted to Admins</Chip>
                      )}
                    </p>
                    <p className="wizard-text-muted-xs">
                      {option.description}
                    </p>
                  </div>
                </div>
              </label>
            );
          })}
        </div>
        {eventMode === "edit" && (
          <div className="wizard-stack-sm">
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Existing event
              </span>
              <select
                className="sc-input"
                value={selectedEventId}
                onChange={handleExistingEventSelection}
                disabled={existingEventsLoading}
              >
                <option value="">Select an event</option>
                {editableEvents.map((existing) => (
                  <option key={existing.id} value={existing.id}>
                    {existing.name}{" "}
                    {existing.start_date
                      ? `(${existing.start_date})`
                      : "(No start date)"}
                  </option>
                ))}
              </select>
            </label>
            {existingEventsLoading && (
              <p className="wizard-text-muted-xs">Loading events...</p>
            )}
            {existingEventsError && (
              <div className="sc-alert is-error wizard-text-xs">
                {existingEventsError}
              </div>
            )}
            {prefillState.status === "loading" && (
              <p className="wizard-text-muted-xs">
                Loading event hierarchy...
              </p>
            )}
            {prefillState.status === "error" && prefillState.error && (
              <div className="sc-alert is-error wizard-text-xs">
                {prefillState.error}
              </div>
            )}
          </div>
        )}
        {eventMode === "duplicate" && (
          <div className="wizard-stack-sm">
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Event to duplicate
              </span>
              <select
                className="sc-input"
                value=""
                onChange={handleDuplicateEventSelection}
                disabled={existingEventsLoading}
              >
                <option value="">Select a template event</option>
                {existingEvents.map((existing) => (
                  <option key={existing.id} value={existing.id}>
                    {existing.name}{" "}
                    {existing.start_date
                      ? `(${existing.start_date})`
                      : "(No start date)"}
                  </option>
                ))}
              </select>
            </label>
            <p className="wizard-text-muted-xs">
              Copies divisions, pools, team assignments, venues, and rules into a
              new event. Rename it and set new dates below before publishing.
            </p>
            {existingEventsLoading && (
              <p className="wizard-text-muted-xs">Loading events...</p>
            )}
            {existingEventsError && (
              <div className="sc-alert is-error wizard-text-xs">
                {existingEventsError}
              </div>
            )}
            {prefillState.status === "loading" && (
              <p className="wizard-text-muted-xs">
                Copying event structure...
              </p>
            )}
            {prefillState.status === "error" && prefillState.error && (
              <div className="sc-alert is-error wizard-text-xs">
                {prefillState.error}
              </div>
            )}
          </div>
        )}
      </Panel>
      <Panel variant="muted" className="wizard-stack-lg wizard-pad-md">
        <SectionHeader
          title="Event details"
          description="Baseline metadata for this event."
        />
        <div className="wizard-grid wizard-gap-lg wizard-grid-cols-123">
        {Object.keys(INITIAL_EVENT)
          .filter((key) => key !== "notes" && key !== "type")
          .map((key) => (
            <TextField
              key={key}
              className={key === "name" ? "wizard-span-2" : ""}
              label={key.replace(/_/g, " ")}
              name={key}
              type={key.includes("date") ? "date" : "text"}
              value={event[key]}
              onChange={updateEvent}
              placeholder={key === "name" ? "Event title" : undefined}
              disabled={eventFieldsDisabled}
            />
          ))}
        <label className="sc-fieldset">
          <span className="sc-field-label">
            Type
          </span>
          <select
            className="sc-input"
            name="type"
            value={event.type}
            onChange={updateEvent}
            disabled={eventFieldsDisabled}
          >
            <option value="tournament">Tournament</option>
            <option value="league">League</option>
          </select>
        </label>
        </div>
      </Panel>
      <Panel variant="muted" className="wizard-stack-lg wizard-pad-md">
        <SectionHeader
          title="Event venues"
          description="Define the locations this event will use."
        />
        <div className="wizard-grid wizard-gap-sm wizard-grid-cols-2-md">
          {[
            {
              key: "create",
              title: "Create new venue",
              description: "Capture a new location record.",
            },
            {
              key: "existing",
              title: "Assign existing venue",
              description: "Link one of the saved venues.",
            },
          ].map((option) => {
            const isSelected = venueMode === option.key;
            return (
              <label
                key={option.key}
                className={mergeClassNames(
                  "wizard-option",
                  isSelected && "is-selected",
                )}
              >
                <div className="wizard-flex wizard-items-center wizard-gap-sm">
                  <input
                    type="radio"
                    name="venue-mode"
                    value={option.key}
                    checked={isSelected}
                    onChange={() => setVenueMode(option.key)}
                  />
                  <div>
                    <p className="wizard-text-strong">{option.title}</p>
                    <p className="wizard-text-muted-xs">
                      {option.description}
                    </p>
                  </div>
                </div>
              </label>
            );
          })}
        </div>
        {venueMode === "existing" ? (
          <div className="wizard-stack-md">
            <label className="sc-fieldset">
              <span className="sc-field-label">Search saved venues</span>
              <input
                type="search"
                className="sc-input"
                value={venueSearch}
                onChange={(event) => setVenueSearch(event.target.value)}
                placeholder="Name, city or location"
                disabled={availableVenuesLoading || eventFieldsDisabled}
              />
              {!availableVenuesLoading && unassignedVenues.length > 0 && (
                <span className="wizard-text-muted-xs">
                  {venueSearch.trim()
                    ? `${venueSearchResults.length} of ${unassignedVenues.length} venues`
                    : `${unassignedVenues.length} venues`}
                </span>
              )}
            </label>
            {availableVenuesLoading && (
              <p className="wizard-text-muted-xs">Loading venues...</p>
            )}
            {availableVenuesError && (
              <div className="sc-alert is-error wizard-text-xs">
                {availableVenuesError}
              </div>
            )}
            {!availableVenuesLoading &&
              (venueSearchResults.length ? (
                <ul className="wizard-venue-list wizard-venue-list--scroll">
                  {venueSearchResults.map((venue) => (
                    <li key={venue.id} className="wizard-venue-compact">
                      <span className="wizard-venue-compact__text" title={venue.notes || undefined}>
                        <span className="wizard-text-strong">
                          {(venue.name || "Unnamed venue").trim() || "Unnamed venue"}
                        </span>
                        <span className="wizard-text-muted-xs">
                          {formatVenuePlace(venue)}
                        </span>
                      </span>
                      <span className="wizard-venue-compact__actions">
                        <VenueMapsLink venue={venue} />
                        <button
                          type="button"
                          className="sc-button"
                          onClick={() => handleAssignExistingVenue(venue.id)}
                          disabled={eventFieldsDisabled}
                        >
                          Assign
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="wizard-text-muted">
                  {unassignedVenues.length
                    ? "No saved venue matches that search."
                    : "Every saved venue is already assigned to this event."}
                </p>
              ))}
          </div>
        ) : (
          <form className="wizard-grid wizard-gap-md wizard-grid-cols-2-md" onSubmit={handleVenueSubmit}>
            <TextField
              label="Name"
              name="name"
              value={venueForm.name}
              onChange={handleVenueFieldChange}
              placeholder="Main field"
              disabled={eventFieldsDisabled}
            />
            <TextField
              label="City"
              name="city"
              value={venueForm.city}
              onChange={handleVenueFieldChange}
              placeholder="Host city"
              disabled={eventFieldsDisabled}
            />
            <TextField
              label="Location"
              name="location"
              value={venueForm.location}
              onChange={handleVenueFieldChange}
              placeholder="Field, complex, or address"
              disabled={eventFieldsDisabled}
            />
            <label className="sc-fieldset wizard-span-2">
              <span className="sc-field-label">Paste coordinates or map link</span>
              <div className="wizard-flex wizard-gap-sm">
                <input
                  className="sc-input"
                  value={coordinatePaste}
                  onChange={(event) => {
                    setCoordinatePaste(event.target.value);
                    setCoordinateResult(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleApplyCoordinates();
                    }
                  }}
                  placeholder={`-33.9321, 18.8602  ·  33°55'55.6"S 18°51'36.7"E  ·  Google Maps URL`}
                  disabled={eventFieldsDisabled}
                />
                <button
                  type="button"
                  className="sc-button is-ghost"
                  onClick={handleApplyCoordinates}
                  disabled={eventFieldsDisabled || !coordinatePaste.trim()}
                >
                  Convert
                </button>
              </div>
              {coordinateResult?.error && (
                <span className="text-xs text-[var(--sc-warning-ink)]">{coordinateResult.error}</span>
              )}
              {coordinateResult && !coordinateResult.error && (
                <span className="text-xs text-[var(--sc-ink-muted)]">
                  Read as {coordinateResult.format}: {coordinateResult.lat}, {coordinateResult.lng} (WGS84).{" "}
                  <a
                    href={`https://www.google.com/maps?q=${coordinateResult.lat},${coordinateResult.lng}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Check on map
                  </a>
                  {coordinateResult.warnings.map((warning) => (
                    <span key={warning} className="block text-[var(--sc-warning-ink)]">
                      {warning}
                    </span>
                  ))}
                </span>
              )}
              <details className="text-xs text-[var(--sc-ink-muted)]">
                <summary className="cursor-pointer">What formats work?</summary>
                <p className="mt-1">
                  <strong>Works:</strong> decimal degrees (latitude first, e.g. -33.9321, 18.8602); degrees,
                  minutes, seconds (33°55&apos;55.6&quot;S 18°51&apos;36.7&quot;E); degrees and decimal minutes
                  (S 33° 55.926&apos; E 18° 51.612&apos;); full Google Maps, Apple Maps or OpenStreetMap URLs.
                </p>
                <p className="mt-1">
                  <strong>Doesn&apos;t work:</strong> UTM or Lo-grid coordinates, plus codes, short share links
                  (maps.app.goo.gl), and street addresses. Convert these in a map app first.
                </p>
                <p className="mt-1">
                  <strong>Can&apos;t be detected:</strong> the datum (everything is treated as WGS84, which
                  phones and web maps use; old survey datums can be off by a few hundred metres), and which
                  number is latitude when both are under 90. Always put latitude first. Without N/S/E/W letters
                  or a minus sign a value is read as north/east, so check the map link.
                </p>
              </details>
            </label>
            <TextField
              label="Latitude"
              name="latitude"
              type="number"
              step="any"
              value={venueForm.latitude}
              onChange={handleVenueFieldChange}
              disabled={eventFieldsDisabled}
            />
            <TextField
              label="Longitude"
              name="longitude"
              type="number"
              step="any"
              value={venueForm.longitude}
              onChange={handleVenueFieldChange}
              disabled={eventFieldsDisabled}
            />
            <label className="sc-fieldset wizard-span-2">
              <span className="sc-field-label">
                Notes
              </span>
              <textarea
                name="notes"
                value={venueForm.notes}
                onChange={handleVenueFieldChange}
                className="sc-input wizard-textarea-compact"
                placeholder="Surface, access instructions, etc."
                disabled={eventFieldsDisabled}
              />
            </label>
            <div className="wizard-flex wizard-flex-wrap wizard-gap-sm wizard-span-2">
              <button
                type="submit"
                className="sc-button"
                disabled={
                  eventFieldsDisabled ||
                  !venueForm.name.trim() ||
                  !venueForm.city.trim() ||
                  !venueForm.location.trim()
                }
              >
                {venueForm.id ? "Update venue" : "Add venue"}
              </button>
              {venueForm.id && (
                <button
                  type="button"
                  className="sc-button is-ghost"
                  onClick={handleVenueCancelEdit}
                  disabled={eventFieldsDisabled}
                >
                  Cancel edit
                </button>
              )}
            </div>
          </form>
        )}
        <div className="wizard-divider-top wizard-stack-sm">
          <div className="wizard-toolbar">
            <span className="wizard-text-strong">Defined venues</span>
            <Chip>{eventVenues.length}</Chip>
          </div>
          {eventVenues.length === 0 ? (
            <p className="wizard-text-muted">
              Add at least one venue to capture playing locations.
            </p>
          ) : (
            <ul className="wizard-venue-list">
              {eventVenues.map((venue) => (
                <li key={venue.id} className="wizard-venue-compact">
                  <span className="wizard-venue-compact__text" title={venue.notes || undefined}>
                    <span className="wizard-text-strong">
                      {(venue.name || "Unnamed venue").trim() || "Unnamed venue"}
                    </span>
                    <span className="wizard-text-muted-xs">{formatVenuePlace(venue)}</span>
                    {venue.venueId && <span className="wizard-tag">Existing</span>}
                  </span>
                  <span className="wizard-venue-compact__actions">
                    <VenueMapsLink venue={venue} />
                    <EditIconButton
                      label="Edit venue"
                      onClick={() => handleVenueEdit(venue.id)}
                      disabled={eventFieldsDisabled}
                    />
                    <DeleteIconButton
                      label="Remove venue"
                      onClick={() => handleVenueRemove(venue.id)}
                      disabled={eventFieldsDisabled}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
      <Panel variant="muted" className="wizard-stack-lg wizard-pad-md">
        <SectionHeader title="Game configuration" />
        <div className="wizard-grid wizard-gap-md wizard-grid-cols-123">
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Format
            </span>
            <span className="sc-field-hint">
              Chooses the overarching tournament ruleset template.
            </span>
            <select
              className="sc-input"
              value={rules.format}
              onChange={(event) =>
                setRuleValue(["format"], event.target.value)
              }
            >
              <option value="wfdfChampionship">WFDF Championship</option>
              <option value="localSimple">Local Simple</option>
            </select>
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Division
            </span>
            <span className="sc-field-hint">
              Sets the roster category competing in this event.
            </span>
            <select
              className="sc-input"
              value={rules.division}
              onChange={(event) =>
                setRuleValue(["division"], event.target.value)
              }
            >
              <option value="mixed">Mixed</option>
              <option value="open">Open</option>
              <option value="openWomen">Open/Women</option>
              <option value="women">Women</option>
            </select>
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              MVPs
            </span>
            <span className="sc-field-hint">
              After each match, each team names its opponent&apos;s MVPs with the spirit score.
            </span>
            <select
              className="sc-input"
              value={getMvpSettingValue(rules.mvp)}
              onChange={(event) => {
                const option = MVP_SETTING_OPTIONS.find((entry) => entry.value === event.target.value);
                if (option) {
                  setRuleValue(["mvp"], { ...rules.mvp, mode: option.mode, spiritMvp: option.spiritMvp });
                }
              }}
            >
              {MVP_SETTING_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="wizard-divider" />
        <div className="wizard-toolbar">
          <span className="wizard-text-strong">Advanced rules</span>
          <button
            type="button"
            className="sc-button is-ghost"
            onClick={() => setShowAdvancedRules((prev) => !prev)}
            aria-expanded={showAdvancedRules}
          >
            {showAdvancedRules ? "Hide advanced rules" : "Show advanced rules"}
          </button>
        </div>
        {showAdvancedRules && (
        <>
        <div>
          <p className="wizard-kicker-strong">
            Mixed ratio
          </p>
          <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Mixed ratio enabled
              </span>
              <span className="sc-field-hint">
                Toggles gender-ratio tracking for mixed play.
              </span>
            <select
              className="sc-input"
              value={rules.mixedRatio.isEnabled ? "true" : "false"}
              onChange={handleRuleBooleanInput(["mixedRatio", "isEnabled"])}
              disabled={!isMixedDivision}
            >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Ratio rule
              </span>
              <span className="sc-field-hint">
                Selects the WFDF-style ratio application rule.
              </span>
            <select
              className="sc-input"
              value={rules.mixedRatio.ratioRule || ""}
              onChange={(event) =>
                setRuleValue(
                  ["mixedRatio", "ratioRule"],
                  event.target.value || null,
                )
              }
              disabled={!isMixedDivision}
            >
              <option value="">Not set</option>
              <option value="A">A (ABBA)</option>
              <option value="B">B (Custom)</option>
            </select>
          </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Rule A chooser
              </span>
              <span className="sc-field-hint">
                Team that chooses the initial ratio under rule A.
              </span>
            <select
              className="sc-input"
              value={rules.mixedRatio.ratioRuleA.chooser || ""}
              onChange={(event) =>
                setRuleValue(
                  ["mixedRatio", "ratioRuleA", "chooser"],
                  event.target.value || null,
                )
              }
              disabled={!isMixedDivision}
            >
                <option value="">Not set</option>
                <option value="secondDiscFlipWinner">Second disc flip winner</option>
                <option value="home">Home</option>
                <option value="away">Away</option>
              </select>
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Rule A pattern
              </span>
              <span className="sc-field-hint">
                Describes the alternating pattern for rule A.
              </span>
              <input
                type="text"
                className="sc-input"
                value={rules.mixedRatio.ratioRuleA.pattern || ""}
                onChange={(event) =>
                  setRuleValue(
                    ["mixedRatio", "ratioRuleA", "pattern"],
                    event.target.value || "",
                  )
                }
                disabled={!isMixedDivision}
              />
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Rule A halftime affects pattern
              </span>
              <span className="sc-field-hint">
                Whether halftime resets or alters the pattern.
              </span>
              <select
                className="sc-input"
                value={
                  rules.mixedRatio.ratioRuleA.halftimeAffectsPattern
                    ? "true"
                    : "false"
                }
                onChange={handleRuleBooleanInput([
                  "mixedRatio",
                  "ratioRuleA",
                  "halftimeAffectsPattern",
                ])}
                disabled={!isMixedDivision}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Prescribed pull rule enabled
              </span>
              <span className="sc-field-hint">
                Enable prescribed pull rules for mixed ratio.
              </span>
              <select
                className="sc-input"
                value={
                  rules.mixedRatio.prescribedPullRule.isEnabled
                    ? "true"
                    : "false"
                }
                onChange={handleRuleBooleanInput([
                  "mixedRatio",
                  "prescribedPullRule",
                  "isEnabled",
                ])}
                disabled={!isMixedDivision}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                4F means female pull
              </span>
              <span className="sc-field-hint">
                Requires a female puller if four female-matching players line up.
              </span>
              <select
                className="sc-input"
                value={
                  rules.mixedRatio.prescribedPullRule.fourFemaleMeansFemalePull
                    ? "true"
                    : "false"
                }
                onChange={handleRuleBooleanInput([
                  "mixedRatio",
                  "prescribedPullRule",
                  "fourFemaleMeansFemalePull",
                ])}
                disabled={!isMixedDivision}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                4M means male pull
              </span>
              <span className="sc-field-hint">
                Requires a male puller if four male-matching players line up.
              </span>
              <select
                className="sc-input"
                value={
                  rules.mixedRatio.prescribedPullRule.fourMaleMeansMalePull
                    ? "true"
                    : "false"
                }
                onChange={handleRuleBooleanInput([
                  "mixedRatio",
                  "prescribedPullRule",
                  "fourMaleMeansMalePull",
                ])}
                disabled={!isMixedDivision}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
          </div>
        </div>
        <div className="wizard-divider" />
        <div>
          <p className="wizard-kicker-strong">
            Game
          </p>
          <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Point target
              </span>
              <span className="sc-field-hint">
                Winning score before any caps are applied.
              </span>
              <input
                type="number"
                className="sc-input"
                value={rules.game.pointTarget ?? ""}
                onChange={handleRuleNumberInput(["game", "pointTarget"])}
                disabled={isRulesLocked}
              />
            </label>
          </div>
          <div className="wizard-cap-sequence">
            <div className="wizard-cap-step">
              <p className="wizard-cap-step-label">
                <span className="wizard-cap-step-index">1</span>
                Time cap
              </p>
              <div className="wizard-grid wizard-gap-md wizard-grid-cols-123">
                <label className="sc-fieldset">
                  <span className="sc-field-label">
                    {'Time cap "Soft cap" (min)'}
                  </span>
                  <span className="sc-field-hint">
                    The length of standard match play. When it sounds, the
                    point in progress is finished first.
                  </span>
                  <input
                    type="number"
                    className="sc-input"
                    value={rules.game.timeCapMinutes ?? ""}
                    onChange={handleRuleNumberInput(["game", "timeCapMinutes"])}
                    disabled={isRulesLocked}
                  />
                </label>
                <label className="sc-fieldset">
                  <span className="sc-field-label">
                    Time cap target mode
                  </span>
                  <span className="sc-field-hint">
                    Set from the score after the point in progress.
                  </span>
                  <select
                    className="sc-input"
                    value={rules.game.timeCapTargetMode || ""}
                    onChange={(event) =>
                      setRuleValue(
                        ["game", "timeCapTargetMode"],
                        event.target.value || null,
                      )
                    }
                    disabled={isRulesLocked}
                  >
                    <option value="">Not set</option>
                    <option value="addOneToHighest">Add one to highest</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="wizard-cap-step">
              <p className="wizard-cap-step-label">
                <span className="wizard-cap-step-index">2</span>
                Then hard cap
              </p>
              <div className="wizard-grid wizard-gap-md wizard-grid-cols-123">
                <label className="sc-fieldset">
                  <span className="sc-field-label">
                    Hard cap (min after time cap)
                  </span>
                  <span className="sc-field-hint">
                    Overtime allowance after the time cap. Empty = no hard
                    cap. When it sounds the point in progress is finished;
                    unequal scores end the match, a tie goes to a universe
                    point.
                  </span>
                  <input
                    type="number"
                    min="0"
                    className="sc-input"
                    value={rules.game.hardCap?.minutesAfterTimeCap ?? ""}
                    onChange={handleRuleNumberInput([
                      "game",
                      "hardCap",
                      "minutesAfterTimeCap",
                    ])}
                    disabled={isRulesLocked}
                  />
                  {(() => {
                    const timeCap = Number(rules.game.timeCapMinutes);
                    const allowance = Number(rules.game.hardCap?.minutesAfterTimeCap);
                    if (!rules.game.hardCap?.minutesAfterTimeCap) {
                      return null;
                    }
                    if (!Number.isFinite(allowance) || allowance <= 0) {
                      return (
                        <span className="wizard-cap-note wizard-cap-note--warning">
                          The hard cap must be more than 0 minutes.
                        </span>
                      );
                    }
                    if (!timeCap) {
                      return null;
                    }
                    return (
                      <span className="wizard-cap-note">
                        Hard cap at {timeCap + allowance} min of game time.
                      </span>
                    );
                  })()}
                </label>
              </div>
            </div>
          </div>
          <div className="wizard-cap-examples">
            <p className="wizard-cap-examples-title">Examples</p>
            <dl>
              <div>
                <dt>WFDF</dt>
                <dd>
                  Game to 15. Time cap 100 min (highest + 1). No other limits.
                </dd>
              </div>
              <div>
                <dt>Short tournament</dt>
                <dd>
                  Game to 15. Time cap 90 min (highest + 1). Hard cap 10 min
                  after it (100 min): finish the point; if tied, play a
                  universe point.
                </dd>
              </div>
            </dl>
          </div>
        </div>
        <div className="wizard-divider" />
        <div>
          <p className="wizard-kicker-strong">
            Half
          </p>
          <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Halftime point target
              </span>
              <span className="sc-field-hint">
                Points needed to reach halftime.
              </span>
              <input
                type="number"
                className="sc-input"
                value={rules.half.halftimePointTarget ?? ""}
                onChange={handleRuleNumberInput(["half", "halftimePointTarget"])}
                disabled={isRulesLocked}
              />
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Halftime cap (min)
              </span>
              <span className="sc-field-hint">
                Minutes allowed before the halftime cap.
              </span>
              <input
                type="number"
                className="sc-input"
                value={rules.half.halftimeCapMinutes ?? ""}
                onChange={handleRuleNumberInput(["half", "halftimeCapMinutes"])}
                disabled={isRulesLocked}
              />
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Halftime cap target mode
              </span>
              <span className="sc-field-hint">
                Adjusts the target score when the halftime cap hits.
              </span>
              <select
                className="sc-input"
                value={rules.half.halftimeCapTargetMode || ""}
                onChange={(event) =>
                  setRuleValue(
                    ["half", "halftimeCapTargetMode"],
                    event.target.value || null,
                  )
                }
                disabled={isRulesLocked}
              >
                <option value="">Not set</option>
                <option value="addOneToHighest">Add one to highest</option>
                <option value="none">None</option>
              </select>
            </label>
            <label className="sc-fieldset">
              <span className="sc-field-label">
                Halftime break (min)
              </span>
              <span className="sc-field-hint">
                Length of the halftime break.
              </span>
              <input
                type="number"
                className="sc-input"
                value={rules.half.halftimeBreakMinutes ?? ""}
                onChange={handleRuleNumberInput(["half", "halftimeBreakMinutes"])}
                disabled={isRulesLocked}
              />
            </label>
          </div>
        </div>
      <div className="wizard-divider" />
      <div className="wizard-grid wizard-gap-md wizard-grid-cols-123">
        <label className="sc-fieldset">
          <span className="sc-field-label">
            Running game clock
          </span>
          <span className="sc-field-hint">
            Controls whether the clock pauses between points.
          </span>
          <select
            className="sc-input"
            value={rules.clock.isRunningGameClockEnabled ? "true" : "false"}
            onChange={handleRuleBooleanInput([
              "clock",
              "isRunningGameClockEnabled",
            ])}
            disabled={isRulesLocked}
          >
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </label>
        <label className="sc-fieldset">
          <span className="sc-field-label">
            Pull allowed late
          </span>
          <span className="sc-field-hint">
            Allow the defence to pull late if offence is late.
          </span>
          <select
            className="sc-input"
            value={
              rules.interPoint.pullAllowedLaterIfOffenceReadyLate
                ? "true"
                : "false"
            }
            onChange={handleRuleBooleanInput([
              "interPoint",
              "pullAllowedLaterIfOffenceReadyLate",
            ])}
            disabled={isRulesLocked}
          >
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </label>
        <label className="sc-fieldset">
          <span className="sc-field-label">
            Pre-pull timeouts stack
          </span>
          <span className="sc-field-hint">
            Allow unused pre-pull timeouts to accumulate.
          </span>
          <select
            className="sc-input"
            value={
              rules.interPoint.areTimeoutsStackedBeforePull ? "true" : "false"
            }
            onChange={handleRuleBooleanInput([
              "interPoint",
              "areTimeoutsStackedBeforePull",
            ])}
            disabled={isRulesLocked}
          >
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </label>
      </div>
      <div className="wizard-divider" />
      <div>
        <p className="wizard-kicker-strong">
          Inter-point timing
        </p>
        <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
          {[
            {
              label: "Offence on goal line",
              path: ["interPoint", "offenceOnGoalLineBySeconds"],
              hint: "Seconds offence has to reach the goal line.",
            },
            {
              label: "Offence ready by",
              path: ["interPoint", "offenceReadyBySeconds"],
              hint: "Seconds offence gets to signal ready.",
            },
            {
              label: "Defence pull by",
              path: ["interPoint", "defencePullBySeconds"],
              hint: "Deadline for the defence pull after lining up.",
            },
            {
              label: "Defence pull within",
              path: ["interPoint", "defencePullWithinSecondsAfterOffenceReady"],
              hint: "Seconds defence has after offence signals ready.",
            },
            {
              label: "Pre-pull timeout adds",
              path: ["interPoint", "prePullTimeoutAddsSeconds"],
              hint: "Extra time granted after a timeout before the pull.",
            },
            {
              label: "Mixed ratio announce",
              path: ["interPoint", "mixedRatioAnnouncementDeadlineSeconds"],
              hint: "Seconds to announce mixed ratio before the pull.",
            },
          ].map(({ label, path, hint }) => (
            <label key={label} className="sc-fieldset">
              <span className="sc-field-label">
                {label} (s)
              </span>
              <span className="sc-field-hint">
                {hint}
              </span>
              <input
                type="number"
                className="sc-input"
                value={path.reduce((acc, key) => acc[key], rules) ?? ""}
                onChange={handleRuleNumberInput(path)}
                disabled={isRulesLocked}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="wizard-divider" />
      <div>
        <p className="wizard-kicker-strong">
          Timeouts & in-point timeouts
        </p>
        <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Timeouts per team
            </span>
            <span className="sc-field-hint">
              Total timeouts each team gets per game.
            </span>
            <input
              type="number"
              className="sc-input"
              value={rules.timeouts.perTeamPerGame ?? ""}
              onChange={handleRuleNumberInput(["timeouts", "perTeamPerGame"])}
              disabled={isRulesLocked}
            />
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Timeout duration (s)
            </span>
            <span className="sc-field-hint">
              Seconds each timeout lasts.
            </span>
            <input
              type="number"
              className="sc-input"
              value={rules.timeouts.durationSeconds ?? ""}
              onChange={handleRuleNumberInput(["timeouts", "durationSeconds"])}
              disabled={isRulesLocked}
            />
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              In-point offence set (s)
            </span>
            <span className="sc-field-hint">
              Seconds offence has to reset after an in-point timeout.
            </span>
            <input
              type="number"
              className="sc-input"
              value={rules.inPointTimeout.offenceSetSeconds ?? ""}
              onChange={handleRuleNumberInput([
                "inPointTimeout",
                "offenceSetSeconds",
              ])}
              disabled={isRulesLocked}
            />
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Defence check max (s)
            </span>
            <span className="sc-field-hint">
              Maximum time defence can take to check the disc in.
            </span>
            <input
              type="number"
              className="sc-input"
              value={rules.inPointTimeout.defenceCheckMaxSeconds ?? ""}
              onChange={handleRuleNumberInput([
                "inPointTimeout",
                "defenceCheckMaxSeconds",
              ])}
              disabled={isRulesLocked}
            />
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Defence check within (s)
            </span>
            <span className="sc-field-hint">
              Seconds defence has to check in after offence sets.
            </span>
            <input
              type="number"
              className="sc-input"
              value={
                rules.inPointTimeout.defenceCheckWithinSecondsAfterOffenceSet ??
                ""
              }
              onChange={handleRuleNumberInput([
                "inPointTimeout",
                "defenceCheckWithinSecondsAfterOffenceSet",
              ])}
              disabled={isRulesLocked}
            />
          </label>
        </div>
      </div>
      <div className="wizard-divider" />
      <div>
        <p className="wizard-kicker-strong">
          Discussions
        </p>
        <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
          {[
            ["Captain intervention", ["discussions", "captainInterventionSeconds"]],
            ["Auto contest", ["discussions", "autoContestSeconds"]],
            ["Restart play max", ["discussions", "restartPlayMaxSeconds"]],
          ].map(([label, path]) => (
            <label key={label} className="sc-fieldset">
              <span className="sc-field-label">
                {label} (s)
              </span>
              <span className="sc-field-hint">
                {label === "Captain intervention"
                  ? "Delay before captains intervene in disputes."
                  : label === "Auto contest"
                    ? "How long before an unresolved call auto-contests."
                    : "Deadline to restart play after discussions."}
              </span>
              <input
                type="number"
                className="sc-input"
                value={path.reduce((acc, key) => acc[key], rules) ?? ""}
                onChange={handleRuleNumberInput(path)}
                disabled={isRulesLocked}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="wizard-divider" />
      <div>
        <p className="wizard-kicker-strong">
          Disc in play
        </p>
        <div className="wizard-mt-sm wizard-grid wizard-gap-md wizard-grid-cols-123">
          {[
            {
              label: "Pivot central zone",
              path: ["discInPlay", "pivotCentralZoneMaxSeconds"],
              hint: "Maximal stall time for a pivot in the central zone.",
            },
            {
              label: "Pivot end zone",
              path: ["discInPlay", "pivotEndZoneMaxSeconds"],
              hint: "Maximal stall time for a pivot inside the end zone.",
            },
            {
              label: "Post-pull disc retrieval",
              path: ["discInPlay", "postPullDiscToRestRetrievalMaxSeconds"],
              hint: "Seconds allowed to fetch the disc after a pull.",
            },
            {
              label: "OOB turnover retrieval",
              path: [
                "discInPlay",
                "oobTurnoverDiscToRestRetrievalMaxSeconds",
              ],
              hint: "Seconds allowed to retrieve a disc after an OOB turnover.",
            },
          ].map(({ label, path, hint }) => (
            <label key={label} className="sc-fieldset">
              <span className="sc-field-label">
                {label} (s)
              </span>
              <span className="sc-field-hint">
                {hint}
              </span>
              <input
                type="number"
                className="sc-input"
                value={path.reduce((acc, key) => acc[key], rules) ?? ""}
                onChange={handleRuleNumberInput(path)}
                disabled={isRulesLocked}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="wizard-divider" />
        </>
        )}
      </Panel>
      </div>
    );
  };

  const renderDivisionsStep = () => {
    const manageDivisionId =
      divisionTeamForm.divisionId || divisions[0]?.id || "";
    const manageDivision =
      divisions.find((division) => division.id === manageDivisionId) || null;
    return (
    <div className="wizard-grid wizard-gap-xl wizard-grid-cols-sidebar-md">
      <Panel variant="tinted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader title="Add or edit" />
        <form className="wizard-stack-md" onSubmit={handleDivisionSubmit}>
          <TextField
            label="Name"
            value={divisionForm.name}
            onChange={(event) =>
              setDivisionForm((prev) => ({ ...prev, name: event.target.value }))
            }
          />
          <TextField
            label="Level"
            value={divisionForm.level}
            onChange={(event) =>
              setDivisionForm((prev) => ({
                ...prev,
                level: event.target.value,
              }))
            }
          />
          <button type="submit" className="sc-button is-block">
            {divisionForm.id ? "Save" : "Add division"}
          </button>
        </form>
      </Panel>
      <div className="wizard-stack-md">
        {divisions.length === 0 ? (
          <Panel variant="muted" className="wizard-pad-md wizard-text-muted">
            No divisions yet.
          </Panel>
        ) : (
          divisions.map((division) => (
            <Panel
              key={division.id}
              variant="tinted"
              className="wizard-flex wizard-items-center wizard-justify-between wizard-pad-md"
            >
              <div>
                <p className="wizard-text-strong">{division.name}</p>
                <p className="wizard-text-muted-xs">
                  Level {division.level || "N/A"} / Pools{" "}
                  {division.pools?.length || 0} / Division teams{" "}
                  {division.divisionTeams?.length || 0}
                </p>
              </div>
              <div className="wizard-flex wizard-gap-sm">
                <EditIconButton
                  label="Edit division"
                  onClick={() =>
                    setDivisionForm({
                      id: division.id,
                      name: division.name,
                      level: division.level || "",
                    })
                  }
                />
                <DeleteIconButton
                  label="Delete division"
                  onClick={() =>
                    setDivisions((prev) =>
                      prev.filter((entry) => entry.id !== division.id),
                    )
                  }
                />
              </div>
            </Panel>
          ))
        )}
        {divisions.length > 0 && (
          <>
            <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
              <SectionHeader title="Assign rosters" />
              <form className="wizard-stack-md" onSubmit={handleDivisionTeamSubmit}>
                <label className="sc-fieldset">
                  <span className="sc-field-label">
                    Division
                  </span>
                  <select
                    className="sc-input"
                    value={manageDivisionId}
                    onChange={(event) =>
                      setDivisionTeamForm((prev) => ({
                        ...prev,
                        divisionId: event.target.value,
                      }))
                    }
                  >
                    {divisions.map((division) => (
                      <option key={division.id} value={division.id}>
                        {division.name}
                      </option>
                    ))}
                  </select>
                </label>
                <TextField
                  label="Team"
                  value={divisionTeamForm.name}
                  onChange={(event) =>
                    setDivisionTeamForm((prev) => ({
                      ...prev,
                      name: event.target.value,
                    }))
                  }
                  list="team-options-list"
                  autoComplete="off"
                  placeholder="Search all teams..."
                />
                <button type="submit" className="sc-button is-block">
                  Add team to division
                </button>
              </form>
              {!manageDivision || (manageDivision.divisionTeams || []).length === 0 ? (
                <p className="wizard-text-muted-xs">
                  No teams assigned to {manageDivision?.name || "this division"}.
                </p>
              ) : (
                <div className="wizard-stack-sm">
                  {(manageDivision.divisionTeams || []).map((team) => (
                    <div
                      key={team.id}
                      className="wizard-flex wizard-items-center wizard-justify-between wizard-box-compact"
                    >
                      <span>{team.displayLabel || team.name}</span>
                      <DeleteIconButton
                        label="Remove team"
                        onClick={() =>
                          removeDivisionTeam(
                            manageDivision.id,
                            team.id,
                            team.teamId,
                          )
                        }
                      />
                    </div>
                  ))}
                </div>
              )}
            </Panel>
            <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
              <SectionHeader title="Create new team" />
              <form className="wizard-stack-md" onSubmit={handleCreateTeamSubmit}>
                <label className="sc-fieldset">
                  <span className="sc-field-label">
                    Division
                  </span>
                  <select
                    className="sc-input"
                    value={manageDivisionId}
                    onChange={(event) =>
                      setDivisionTeamForm((prev) => ({
                        ...prev,
                        divisionId: event.target.value,
                      }))
                    }
                  >
                    {divisions.map((division) => (
                      <option key={division.id} value={division.id}>
                        {division.name}
                      </option>
                    ))}
                  </select>
                </label>
                <TextField
                  label="Team name"
                  value={createTeamForm.name}
                  onChange={(event) =>
                    setCreateTeamForm((prev) => ({
                      ...prev,
                      name: event.target.value,
                    }))
                  }
                  placeholder="New team name"
                />
                <TextField
                  label="Short name"
                  value={createTeamForm.shortName}
                  onChange={(event) =>
                    setCreateTeamForm((prev) => ({
                      ...prev,
                      shortName: event.target.value,
                    }))
                  }
                  placeholder="Optional"
                />
                <button
                  type="submit"
                  className="sc-button is-block"
                  disabled={createTeamState.status === "loading"}
                >
                  {createTeamState.status === "loading"
                    ? "Creating..."
                    : "Create team & add"}
                </button>
              </form>
              {createTeamState.error && (
                <div className="sc-alert is-error wizard-text-xs">
                  {createTeamState.error}
                </div>
              )}
            </Panel>
          </>
        )}
      </div>
    </div>
  );
};

  // Pool team assignment. Lives on the Pools step (a pool is not usable until
  // it has teams), and is defined once here because it needs the same
  // division-scoped guards the matches form uses.
  const renderPoolTeamsPanel = () => {
    const currentTeamsPoolId = teamForm.poolId || activePool?.id || "";
    const currentDivisionForTeams = currentTeamsPoolId
      ? poolDivisionMap.get(currentTeamsPoolId) || null
      : null;
    const divisionTeamDatalistId = currentDivisionForTeams
      ? `division-team-options-${currentDivisionForTeams.id}`
      : "team-options-list";
    const canAssignPoolTeams =
      Boolean(currentDivisionForTeams) &&
      (currentDivisionForTeams.divisionTeams || []).length > 0;
    return (
        <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
          <SectionHeader
            title={
              activePool
                ? `Pool ${activePool.name}${
                    activePoolMeta?.divisionName
                      ? ` (${activePoolMeta.divisionName})`
                      : ""
                  }`
                : "Select a pool"
            }
          />
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Pool
            </span>
            <select
              className="sc-input"
              value={teamForm.poolId || activePool?.id || ""}
              onChange={(event) =>
                setTeamForm((prev) => ({ ...prev, poolId: event.target.value }))
              }
            >
              <option value="">Select pool</option>
              {poolOptions.map((pool) => (
                <option key={pool.id} value={pool.id}>
                  {pool.name} ({pool.divisionName})
                </option>
              ))}
            </select>
          </label>
          <div className="wizard-stack-sm">
            <p className="wizard-kicker-strong">
              Availible Division teams for pool
            </p>
            {!currentDivisionForTeams ? (
              <p className="wizard-text-muted-xs">
                Select a pool to view the division roster.
              </p>
            ) : (currentDivisionForTeams.divisionTeams || []).length === 0 ? (
              <p className="wizard-text-muted-xs">
                No teams linked to {currentDivisionForTeams.name || "this division"}.
              </p>
            ) : (
              <div className="wizard-team-grid">
                {(currentDivisionForTeams.divisionTeams || []).map((team) => (
                  <div key={team.id} className="wizard-box-compact">
                    {team.displayLabel || team.name}
                  </div>
                ))}
              </div>
            )}
          </div>
          <TextField
            label="Team name"
            value={teamForm.name}
            onChange={(event) =>
              setTeamForm((prev) => ({ ...prev, name: event.target.value }))
            }
            list={divisionTeamDatalistId}
            autoComplete="off"
            placeholder={
              canAssignPoolTeams
                ? "Select from assigned teams..."
                : "Assign division teams first"
            }
            disabled={!canAssignPoolTeams}
          />
          {!canAssignPoolTeams && (
            <p className="wizard-text-muted-xs">
              Assign teams to the division in Step 2 to populate this pool.
            </p>
          )}
          <TextField
            label="Seed"
            value={teamForm.seed}
            onChange={(event) =>
              setTeamForm((prev) => ({ ...prev, seed: event.target.value }))
            }
          />
          <button
            type="button"
            className="sc-button is-block"
            onClick={handleTeamSubmit}
            disabled={!canAssignPoolTeams}
          >
            {teamForm.id ? "Save team" : "Add team"}
          </button>
          <div className="wizard-stack-sm">
            {!activePool || (activePool.teams || []).length === 0 ? (
              <p className="wizard-text-muted-xs">No teams yet.</p>
            ) : (
              activePool.teams.map((team) => (
                <div
                  key={team.id}
                  className="wizard-flex wizard-items-center wizard-justify-between wizard-box-compact"
                >
                  <span>
                    {team.displayLabel || team.name} - Seed {team.seed || "--"}
                  </span>
                  <div className="wizard-flex wizard-gap-sm">
                    <EditIconButton
                      label="Edit team"
                      onClick={() =>
                        setTeamForm({
                          id: team.id,
                          poolId: activePool.id,
                          teamId: team.teamId || "",
                          name: team.displayLabel || team.name,
                          seed: team.seed || "",
                        })
                      }
                    />
                    <DeleteIconButton
                      label="Delete team"
                      onClick={() =>
                        upsertPoolEntity(activePool.id, (pool) => ({
                          ...pool,
                          teams: (pool.teams || []).filter(
                            (entry) => entry.id !== team.id,
                          ),
                        }))
                      }
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>
    );
  };

  const renderPoolsStep = () => (
    <div className="wizard-stack-xl">
    <div className="wizard-grid wizard-gap-xl wizard-grid-cols-sidebar-md">
      <Panel variant="tinted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader title="Within division" />
        <form className="wizard-stack-md" onSubmit={handlePoolSubmit}>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Division
            </span>
            <select
              className="sc-input"
              value={poolForm.divisionId || activeDivision?.id || ""}
              onChange={(event) =>
                setPoolForm((prev) => ({
                  ...prev,
                  divisionId: event.target.value,
                }))
              }
            >
              <option value="">Choose division</option>
              {divisions.map((division) => (
                <option key={division.id} value={division.id}>
                  {division.name}
                </option>
              ))}
            </select>
          </label>
          <TextField
            label="Pool name"
            value={poolForm.name}
            onChange={(event) =>
              setPoolForm((prev) => ({ ...prev, name: event.target.value }))
            }
          />
          <button type="submit" className="sc-button is-block">
            {poolForm.id ? "Save" : "Add pool"}
          </button>
        </form>
      </Panel>
      <div className="wizard-stack-md">
        {!activeDivision ? (
          <Panel variant="muted" className="wizard-pad-md wizard-text-muted">
            Select a division.
          </Panel>
        ) : (
          (activeDivision.pools || []).map((pool) => (
            <Panel
              key={pool.id}
              variant="tinted"
              className="wizard-flex wizard-items-center wizard-justify-between wizard-pad-md"
            >
              <div>
                <p className="wizard-text-strong">{pool.name}</p>
                <p className="wizard-text-muted-xs">
                  Teams {pool.teams?.length || 0} / Matches{" "}
                  {pool.matches?.length || 0}
                </p>
              </div>
              <div className="wizard-flex wizard-gap-sm">
                <EditIconButton
                  label="Edit pool"
                  onClick={() =>
                    setPoolForm({
                      id: pool.id,
                      divisionId: activeDivision.id,
                      name: pool.name,
                    })
                  }
                />
                <DeleteIconButton
                  label="Delete pool"
                  onClick={() => removePool(pool.id)}
                />
              </div>
            </Panel>
          ))
        )}
      </div>
    </div>
      {teamOptionsLoading && (
        <div className="sc-field-label">Loading team directory...</div>
      )}
      {teamOptionsError && (
        <div className="sc-alert is-error wizard-text-xs">{teamOptionsError}</div>
      )}
      {renderPoolTeamsPanel()}
    </div>
  );

  const renderTeamsStep = () => {
    const currentMatchesPoolId =
      matchForm.matchPoolId ||
      matchForm.poolId ||
      teamForm.poolId ||
      activePool?.id ||
      "";
    const currentDivisionForMatches = currentMatchesPoolId
      ? poolDivisionMap.get(currentMatchesPoolId) || null
      : null;
    const matchDivisionDataListId = currentDivisionForMatches
      ? `division-team-options-${currentDivisionForMatches.id}`
      : "team-options-list";
    const canPlanMatches =
      Boolean(currentDivisionForMatches) &&
      (currentDivisionForMatches.divisionTeams || []).length > 0;
    const handleMatchTeamTabComplete = (field) => (event) => {
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      const suggestion = findTopDivisionTeamSuggestion(
        event.currentTarget.value,
        currentDivisionForMatches?.divisionTeams || [],
      );
      if (!suggestion) {
        return;
      }
      const label = suggestion.displayLabel || suggestion.name || "";
      if (!label) {
        return;
      }
      const idField = field === "teamA" ? "teamAId" : "teamBId";
      setMatchForm((prev) => ({
        ...prev,
        [field]: label,
        [idField]: suggestion.teamId || "",
      }));
    };
    return (
    <div className="wizard-stack-xl">
      {teamOptionsLoading && (
        <div className="sc-field-label">
          Loading team directory...
        </div>
      )}
      {teamOptionsError && (
        <div className="sc-alert is-error wizard-text-xs">{teamOptionsError}</div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="wizard-text-xs text-ink-muted">
          Have a schedule? The AI helper turns it into matches and playoffs.
        </p>
        <button type="button" className="sc-button" onClick={() => setAiHelperOpen(true)}>
          AI helper
        </button>
      </div>
      {aiHelperOpen ? (
        <WizardAiHelperDialog
          buildContext={() =>
            buildAiContext({
              event,
              divisions,
              venues: eventVenues,
              rules,
              templates: aiPlayoffTemplates,
              brackets,
            })
          }
          checkOptions={{ event, divisions, venues: eventVenues, templates: aiPlayoffTemplates }}
          onApply={handleApplyAiResult}
          onClose={() => setAiHelperOpen(false)}
        />
      ) : null}
      <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader
          title="Helper blueprint"
          description="Pick a division, then a pool, then a blueprint to generate that pool's fixtures in one go. Dates and venues are added manually afterwards."
        />
        <label className="sc-fieldset">
          <span className="sc-field-label">Division</span>
          <select
            className="sc-input"
            value={blueprintForm.divisionId}
            onChange={(event) =>
              setBlueprintForm((prev) => ({
                ...prev,
                divisionId: event.target.value,
                poolId: "",
              }))
            }
          >
            <option value="">Select division</option>
            {blueprintDivisionOptions.map((division) => (
              <option key={division.id} value={division.id}>
                {division.name || "Division"}
              </option>
            ))}
          </select>
        </label>
        {blueprintDivisionOptions.length === 0 && (
          <p className="wizard-text-muted-xs">
            Add a division with at least one pool to use blueprints.
          </p>
        )}
        <label className="sc-fieldset">
          <span className="sc-field-label">Pool</span>
          <select
            className="sc-input"
            value={blueprintForm.poolId}
            onChange={(event) =>
              setBlueprintForm((prev) => ({
                ...prev,
                poolId: event.target.value,
              }))
            }
            disabled={!blueprintDivision}
          >
            <option value="">Select pool</option>
            {(blueprintDivision?.pools || []).map((pool) => (
              <option key={pool.id} value={pool.id}>
                {pool.name || "Pool"} ({(pool.teams || []).length} teams)
              </option>
            ))}
          </select>
        </label>
        <label className="sc-fieldset">
          <span className="sc-field-label">Blueprint</span>
          <select
            className="sc-input"
            value={blueprintForm.type}
            onChange={(event) =>
              setBlueprintForm((prev) => ({
                ...prev,
                type: event.target.value,
              }))
            }
            disabled={!blueprintPool}
          >
            {BLUEPRINT_TYPES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <p className="wizard-text-muted-xs">
          {BLUEPRINT_TYPES.find(
            (option) => option.value === blueprintForm.type,
          )?.description || ""}
        </p>
        {blueprintPool && blueprintPreview.teamCount < 2 && (
          <p className="wizard-text-muted-xs">
            {blueprintPool.name || "This pool"} has{" "}
            {blueprintPreview.teamCount} team
            {blueprintPreview.teamCount === 1 ? "" : "s"}. Assign at least two
            teams to the pool to generate fixtures.
          </p>
        )}
        {blueprintPool && blueprintPreview.unlinkedCount > 0 && (
          <p className="wizard-text-muted-xs">
            {blueprintPreview.unlinkedCount} pool entr
            {blueprintPreview.unlinkedCount === 1 ? "y is" : "ies are"} not
            linked to a team in the directory and will be skipped. Re-add
            {blueprintPreview.unlinkedCount === 1 ? " it" : " them"} from the
            teams panel to include
            {blueprintPreview.unlinkedCount === 1 ? " it" : " them"}.
          </p>
        )}
        {blueprintPreview.rounds.length > 0 && (
          <div className="wizard-stack-sm">
            <div className="wizard-toolbar">
              <span>Preview</span>
              <span>
                {blueprintPreview.newCount} new
                {blueprintPreview.existingCount > 0
                  ? ` - ${blueprintPreview.existingCount} already scheduled`
                  : ""}
              </span>
            </div>
            {blueprintPreview.rounds.map((pairings, roundIndex) => (
              <div key={`blueprint-round-${roundIndex}`} className="wizard-stack-sm">
                <p className="wizard-kicker-strong">Round {roundIndex + 1}</p>
                <div className="wizard-grid wizard-gap-sm wizard-grid-cols-2-md">
                  {pairings.map(({ home, away, duplicate }) => (
                    <div
                      key={`${home.id}-${away.id}`}
                      className="wizard-box-compact wizard-box-xs"
                    >
                      <span className="wizard-text-strong">
                        {home.displayLabel || home.name} vs{" "}
                        {away.displayLabel || away.name}
                      </span>
                      {duplicate && (
                        <p className="wizard-text-muted-xs">
                          Already scheduled - will be skipped
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          className="sc-button is-block"
          onClick={handleApplyBlueprint}
          disabled={!blueprintPool || blueprintPreview.newCount === 0}
        >
          {blueprintPreview.newCount > 0
            ? `Generate ${blueprintPreview.newCount} match${
                blueprintPreview.newCount === 1 ? "" : "es"
              }`
            : "Generate matches"}
        </button>
        <p className="wizard-text-muted-xs">
          Generated matches are scheduled with no date and no venue. Set those
          on each match using the Round planning form below.
        </p>
      </Panel>
      <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader
          title="Round planning"
          description="Manual fallback: add or correct a single fixture the blueprint could not express, and set each match's date and venue."
        />
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Pool
            </span>
            <select
              className="sc-input"
              value={
                matchForm.matchPoolId ||
                matchForm.poolId ||
                teamForm.poolId ||
                activePool?.id ||
                ""
              }
              onChange={(event) =>
                setMatchForm((prev) => ({
                  ...prev,
                  matchPoolId: event.target.value,
                }))
              }
            >
              <option value="">Select pool</option>
              {poolOptions.map((pool) => (
                <option key={pool.id} value={pool.id}>
                  {pool.name} ({pool.divisionName})
                </option>
              ))}
            </select>
          </label>
          <div className="wizard-grid wizard-gap-sm wizard-grid-cols-2-md">
            <TextField
              label="Team A"
              value={matchForm.teamA}
              onChange={(event) =>
                setMatchForm((prev) => ({ ...prev, teamA: event.target.value }))
              }
              onKeyDown={handleMatchTeamTabComplete("teamA")}
              list={matchDivisionDataListId}
              autoComplete="off"
              placeholder={
                canPlanMatches
                  ? "Select from division teams..."
                  : "Assign division teams first"
              }
              disabled={!canPlanMatches}
            />
            <TextField
              label="Team B"
              value={matchForm.teamB}
              onChange={(event) =>
                setMatchForm((prev) => ({ ...prev, teamB: event.target.value }))
              }
              onKeyDown={handleMatchTeamTabComplete("teamB")}
              list={matchDivisionDataListId}
              autoComplete="off"
              placeholder={
                canPlanMatches
                  ? "Select from division teams..."
                  : "Assign division teams first"
              }
              disabled={!canPlanMatches}
            />
          </div>
          {!canPlanMatches && (
            <p className="wizard-text-muted-xs">
              Choose a pool tied to a division that has teams assigned to plan matches.
            </p>
          )}
          <TextField
            label="Start"
            type="datetime-local"
            value={matchForm.start}
            onChange={(event) =>
              setMatchForm((prev) => ({ ...prev, start: event.target.value }))
            }
            disabled={!canPlanMatches}
          />
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Status
            </span>
            <select
              className="sc-input"
              value={matchForm.status}
              onChange={(event) =>
                setMatchForm((prev) => ({
                  ...prev,
                  status: event.target.value,
                }))
              }
              disabled={!canPlanMatches}
            >
              {(matchForm.status && !matchStatuses.includes(matchForm.status)
                ? [matchForm.status, ...matchStatuses]
                : matchStatuses
              ).map((status) => (
                <option key={status} value={status}>
                  {describeWizardStatus(status, matchForm.teamA, matchForm.teamB)}
                </option>
              ))}
            </select>
          </label>
          <label className="sc-fieldset">
            <span className="sc-field-label">
              Venue
            </span>
            <select
              className="sc-input"
              value={matchForm.venueRefId || ""}
              onChange={(event) =>
                setMatchForm((prev) => ({
                  ...prev,
                  venueRefId: event.target.value,
                }))
              }
              disabled={!canPlanMatches || eventVenueOptions.length === 0}
            >
              <option value="">No venue selected</option>
              {eventVenueOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {eventVenueOptions.length === 0 && (
            <p className="wizard-text-muted-xs">
              Define event venues in Step 1 to assign them here.
            </p>
          )}
          <button
            type="button"
            className="sc-button is-block"
            onClick={handleMatchSubmit}
            disabled={!canPlanMatches}
          >
            {matchForm.id ? "Save match" : "Add match"}
          </button>
          <div className="wizard-stack-lg">
            {divisions.length === 0 ? (
              <p className="wizard-text-muted-xs">
                Add divisions and pools to start scheduling matches.
              </p>
            ) : (
              divisions.flatMap((division) =>
                (division.pools || []).map((pool) => (
                  <div key={pool.id} className="wizard-stack-sm wizard-divider-top">
                    <div className="wizard-toolbar">
                      <span className="wizard-text-strong">
                        {pool.name || "Pool"}
                        {division.name ? ` (${division.name})` : ""}
                      </span>
                      <span>
                        Matches {(pool.matches || []).length}
                      </span>
                    </div>
                    {(pool.matches || []).length === 0 ? (
                      <p className="wizard-text-muted-xs">
                        No matches yet for this pool.
                      </p>
                    ) : (
                      <div className="wizard-grid wizard-gap-sm wizard-grid-cols-2-md">
                        {[...(pool.matches || [])].sort(compareMatchSchedule).map((match) => (
                          <div
                            key={match.id}
                            className="wizard-box-compact"
                          >
                            <p className="wizard-text-strong">
                              {match.teamALabel || match.teamA || "Team A"} vs{" "}
                              {match.teamBLabel || match.teamB || "Team B"}
                            </p>
                            <p className="wizard-text-muted-xs">
                              {match.status} - {match.start || "TBD"}
                            </p>
                            <p className="wizard-text-muted-xs">
                              Venue: {match.venueLabel || "Not assigned"}
                            </p>
                            <div className="wizard-mt-xs wizard-flex wizard-gap-sm">
                              <EditIconButton
                                label="Edit match"
                                onClick={() =>
                                  setMatchForm(
                                    createEmptyMatchForm({
                                      id: match.id,
                                      poolId: pool.id,
                                      matchPoolId: pool.id,
                                      teamA: match.teamALabel || match.teamA,
                                      teamAId: match.teamAId || "",
                                      teamB: match.teamBLabel || match.teamB,
                                      teamBId: match.teamBId || "",
                                      start: match.start || "",
                                      status: match.status,
                                      venueRefId: match.venueRefId || "",
                                      scoreA:
                                        match.scoreA === null ||
                                        match.scoreA === undefined
                                          ? ""
                                          : match.scoreA,
                                      scoreB:
                                        match.scoreB === null ||
                                        match.scoreB === undefined
                                          ? ""
                                          : match.scoreB,
                                      startingTeamId: match.startingTeamId || "",
                                      abbaPattern: match.abbaPattern || "",
                                      scorekeeperId: match.scorekeeperId || "",
                                      captainsConfirmed: Boolean(
                                        match.captainsConfirmed,
                                      ),
                                    }),
                                  )
                                }
                              />
                              <DeleteIconButton
                                label="Delete match"
                                onClick={() => {
                                  if (
                                    typeof window !== "undefined" &&
                                    !window.confirm("Remove this match?")
                                  ) {
                                    return;
                                  }
                                  upsertPoolEntity(pool.id, (poolState) => ({
                                    ...poolState,
                                    matches: (poolState.matches || []).filter(
                                      (entry) => entry.id !== match.id,
                                    ),
                                  }));
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )),
              )
            )}
          </div>
      </Panel>
    </div>
  );
};

  const renderPlayoffsStep = () => {
    const divisionNames = divisions
      .map((division) => division.name)
      .filter(Boolean);
    const poolsForDivision = (divisionName) => {
      const division = divisions.find((entry) => entry.name === divisionName);
      return (division?.pools || []).map((pool) => pool.name).filter(Boolean);
    };
    // Human-readable label for a wizard sketch source (pool_rank only). The
    // wizard stores names directly, so no id lookup is needed.
    const formatSketchSource = (source) => {
      if (!source || typeof source !== "object") {
        return "Not set";
      }
      const place = source.poolName || source.divisionName || "";
      const rank = source.rank ? `#${source.rank}` : "";
      const label = [place, rank].filter(Boolean).join(" ").trim();
      return label || "Not set";
    };
    const nodeSummaryLabel = (node) => {
      const name = typeof node?.name === "string" ? node.name.trim() : "";
      if (name) return name;
      const round = node?.round ? `Round ${node.round}` : "";
      const position = node?.position ? `Position ${node.position}` : "";
      return [round, position].filter(Boolean).join(" · ") || "Untitled node";
    };
    const renderSourceEditor = (bracket, node, sourceKey, label) => {
      const source = node[sourceKey] || createEmptyBracketSource();
      return (
        <div className="wizard-stack-xs">
          <span className="sc-field-label">{label}</span>
          <div className="wizard-grid wizard-gap-sm wizard-grid-cols-123">
            <select
              className="sc-input"
              value={source.divisionName || ""}
              onChange={(event) =>
                handleBracketNodeSourceChange(
                  bracket.id,
                  node.id,
                  sourceKey,
                  "divisionName",
                  event.target.value,
                )
              }
            >
              <option value="">Division…</option>
              {divisionNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <select
              className="sc-input"
              value={source.poolName || ""}
              onChange={(event) =>
                handleBracketNodeSourceChange(
                  bracket.id,
                  node.id,
                  sourceKey,
                  "poolName",
                  event.target.value,
                )
              }
              disabled={!source.divisionName}
            >
              <option value="">Pool…</option>
              {poolsForDivision(source.divisionName).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <input
              type="number"
              min="1"
              className="sc-input"
              placeholder="Seed / rank"
              value={source.rank ?? ""}
              onChange={(event) =>
                handleBracketNodeSourceChange(
                  bracket.id,
                  node.id,
                  sourceKey,
                  "rank",
                  event.target.value,
                )
              }
            />
          </div>
        </div>
      );
    };
    // Read-only overview of the sketched brackets at the bottom of the step,
    // mirroring the Bracket summary on the Playoff Structure page. Each node is a
    // collapsible row so a large sketch stays scannable.
    const renderPlayoffsSummary = () => {
      if (!brackets.length) {
        return null;
      }
      return (
        <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
          <SectionHeader
            title="Bracket summary"
            description="Overview of the brackets sketched here. Expand a node for its sources."
          />
          <div className="wizard-stack-md">
            {brackets.map((bracket) => {
              const bracketNodes = bracket.nodes || [];
              return (
                <div key={bracket.id} className="wizard-stack-sm wizard-box">
                  <div className="wizard-toolbar">
                    <span className="wizard-text-strong">
                      {bracket.name || "Untitled bracket"}
                    </span>
                    <span className="wizard-text-muted-xs">
                      {(BRACKET_TYPES.find((type) => type.value === bracket.type)
                        ?.label || bracket.type)}{" "}
                      · {bracketNodes.length} node
                      {bracketNodes.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  {!bracketNodes.length ? (
                    <p className="wizard-text-muted-xs">No nodes yet.</p>
                  ) : (
                    <div className="wizard-stack-xs">
                      {bracketNodes.map((node) => (
                        <details
                          key={node.id}
                          className="wizard-box-compact wizard-stack-xs"
                        >
                          <summary className="wizard-cursor-pointer wizard-flex wizard-flex-wrap wizard-items-center wizard-justify-between wizard-gap-sm">
                            <span className="wizard-text-strong">
                              {nodeSummaryLabel(node)}
                            </span>
                            <span className="wizard-text-muted-xs">
                              Round {node.round || "--"} · Position{" "}
                              {node.position || "--"}
                            </span>
                          </summary>
                          <p className="wizard-text-muted-xs">
                            <span className="wizard-text-strong">A:</span>{" "}
                            {formatSketchSource(node.sourceA)}
                          </p>
                          <p className="wizard-text-muted-xs">
                            <span className="wizard-text-strong">B:</span>{" "}
                            {formatSketchSource(node.sourceB)}
                          </p>
                        </details>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>
      );
    };
    // Collapsible explainer shown on both the sketch and handoff branches so a
    // TD always has the "how does this work" context on hand without cluttering
    // the step. Uses a native <details> — no extra state, keyboard-accessible.
    const playoffsGuidance = (
      <Panel
        as="details"
        variant="muted"
        className="wizard-stack-sm wizard-pad-md"
      >
        <summary className="wizard-text-strong wizard-cursor-pointer">
          How playoffs work
        </summary>
        <p className="wizard-text-muted">
          Playoffs are built from <span className="wizard-text-strong">brackets</span>.
          A bracket is a set of <span className="wizard-text-strong">nodes</span> —
          one node per playoff match (a semifinal, a final, a 3rd-place game).
          Each node has two slots (Side A / Side B), and each slot is filled by a{" "}
          <span className="wizard-text-strong">source</span>.
        </p>
        <div>
          <p className="wizard-kicker-strong">A source can be</p>
          <ul className="wizard-mt-xs wizard-list wizard-text-muted">
            <li>
              <span className="wizard-text-strong">Pool / division rank</span> —
              e.g. “winner of Pool A” (Pool A, rank 1). This is the only source
              type the wizard can sketch.
            </li>
            <li>
              <span className="wizard-text-strong">Winner / loser of another node</span>{" "}
              — e.g. “winner of Semifinal 1”. This is how rounds advance.
            </li>
            <li>
              <span className="wizard-text-strong">A specific team</span> — pin a
              known team into a slot.
            </li>
          </ul>
        </div>
        <div>
          <p className="wizard-kicker-strong">Two tools, one job</p>
          <ul className="wizard-mt-xs wizard-list wizard-text-muted">
            <li>
              <span className="wizard-text-strong">This wizard</span> only sketches
              a <span className="wizard-text-strong">starter</span> bracket with
              pool/division-rank sources — a quick outline for a brand-new event.
            </li>
            <li>
              The <span className="wizard-text-strong">Playoff Structure tool</span>{" "}
              (under Admin) is where you add advancement (winner/loser of a node),
              link each node to a real match, and set seeds. It owns brackets once
              they exist — re-saving this wizard never changes them.
            </li>
          </ul>
        </div>
        <div>
          <p className="wizard-kicker-strong">Typical flow</p>
          <ol className="wizard-mt-xs wizard-list wizard-text-muted">
            <li>Sketch a starter bracket here (optional).</li>
            <li>Publish the event.</li>
            <li>
              Open Playoff Structure: link nodes to matches, wire up
              winner/loser advancement.
            </li>
            <li>
              As pool play finishes, use{" "}
              <span className="wizard-text-strong">Resolve playoffs</span> there to
              auto-fill each match with the teams its sources point to.
            </li>
          </ol>
        </div>
      </Panel>
    );
    // This event already has brackets in the DB. The wizard can only express
    // pool_rank sketches and never overwrites existing brackets, so hand off to
    // the Playoff Structure page (the source of truth) rather than showing an
    // editor that can't touch them.
    if (loadedBracketCount > 0) {
      const playoffStructureHref = selectedEventId
        ? `/admin/playoff-structure?eventId=${encodeURIComponent(selectedEventId)}`
        : "/admin/playoff-structure";
      return (
        <div className="wizard-stack-xl">
          <Panel variant="tinted" className="wizard-stack-md wizard-pad-md">
            <SectionHeader
              title="Playoff brackets"
              description="Managed in the Playoff Structure tool."
            />
            <p className="wizard-text">
              This event has {loadedBracketCount} bracket
              {loadedBracketCount === 1 ? "" : "s"} built in the Playoff Structure
              tool. Brackets — including advancement wiring, linked matches, and
              winner/loser sources — are edited there, not in the wizard. Saving
              the wizard leaves these brackets untouched.
            </p>
            <div>
              <Link to={playoffStructureHref} className="sc-button">
                Open Playoff Structure
              </Link>
            </div>
          </Panel>
          {playoffsGuidance}
        </div>
      );
    }
    return (
      <div className="wizard-stack-xl">
        <Panel variant="tinted" className="wizard-stack-sm wizard-pad-md">
          <SectionHeader
            title="Playoff brackets"
            description="Optional starter sketch. Add advancement, linked matches, and winner/loser sources later in the Playoff Structure tool."
          />
          <div className="wizard-toolbar">
            <span className="wizard-text-muted-xs">
              {brackets.length} bracket{brackets.length === 1 ? "" : "s"}
            </span>
            <div className="wizard-flex wizard-flex-wrap wizard-gap-sm wizard-items-center">
              <label className="sc-fieldset">
                <span className="sc-field-label">Start from template</span>
                <select
                  className="sc-input"
                  value=""
                  onChange={(event) => {
                    if (event.target.value) {
                      handleApplyWizardTemplate(event.target.value);
                    }
                  }}
                  disabled={divisions.length === 0}
                >
                  <option value="">Choose a template…</option>
                  {/* A Swiss draw needs its size chosen, which only the
                      Playoff Structure tool offers. */}
                  {listTemplates()
                    .filter((template) => !template.configurable)
                    .map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.label}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                className="sc-button"
                onClick={handleAddBracket}
                disabled={divisions.length === 0}
              >
                Add blank bracket
              </button>
            </div>
          </div>
          {divisions.length === 0 && (
            <p className="wizard-text-muted-xs">
              Add divisions and pools before sketching brackets.
            </p>
          )}
          <p className="wizard-text-muted-xs">
            Templates fill the seeded games from pool positions. Later games show
            empty here but are saved fully wired (winner and loser links, as in
            the Playoff Structure tool), provided no game is added or removed.
            For a Swiss draw, use the Playoff Structure tool.
          </p>
        </Panel>
        {playoffsGuidance}
        <div className="wizard-panels-2col">
        {brackets.map((bracket) => (
          <Panel
            key={bracket.id}
            variant="muted"
            className="wizard-stack-md wizard-pad-md"
          >
            <div className="wizard-grid wizard-gap-md wizard-grid-cols-2-md">
              <TextField
                label="Bracket name"
                value={bracket.name}
                onChange={(event) =>
                  handleBracketFieldChange(
                    bracket.id,
                    "name",
                    event.target.value,
                  )
                }
                placeholder="Championship bracket"
              />
              <label className="sc-fieldset">
                <span className="sc-field-label">Type</span>
                <select
                  className="sc-input"
                  value={bracket.type}
                  onChange={(event) =>
                    handleBracketFieldChange(
                      bracket.id,
                      "type",
                      event.target.value,
                    )
                  }
                >
                  {BRACKET_TYPES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="wizard-toolbar">
              <span className="wizard-text-strong">
                Nodes ({(bracket.nodes || []).length})
              </span>
              <div className="wizard-flex wizard-gap-sm">
                <button
                  type="button"
                  className="sc-button is-ghost"
                  onClick={() => handleAddBracketNode(bracket.id)}
                >
                  Add node
                </button>
                <DeleteIconButton
                  label="Remove bracket"
                  onClick={() => handleRemoveBracket(bracket.id)}
                />
              </div>
            </div>
            {(bracket.nodes || []).map((node) => (
              <details key={node.id} className="wizard-box wizard-stack-sm">
                <summary className="wizard-cursor-pointer wizard-flex wizard-flex-wrap wizard-items-center wizard-justify-between wizard-gap-sm">
                  <span className="wizard-text-strong">{nodeSummaryLabel(node)}</span>
                  <span className="wizard-text-muted-xs">
                    {formatSketchSource(node.sourceA)} vs {formatSketchSource(node.sourceB)}
                  </span>
                </summary>
                <div className="wizard-grid wizard-gap-sm wizard-grid-cols-123">
                  <TextField
                    label="Node name"
                    value={node.name}
                    onChange={(event) =>
                      handleBracketNodeFieldChange(
                        bracket.id,
                        node.id,
                        "name",
                        event.target.value,
                      )
                    }
                    placeholder="Semifinal 1"
                  />
                  <TextField
                    label="Round"
                    type="number"
                    min="1"
                    value={node.round}
                    onChange={(event) =>
                      handleBracketNodeFieldChange(
                        bracket.id,
                        node.id,
                        "round",
                        event.target.value,
                      )
                    }
                  />
                  <TextField
                    label="Position"
                    type="number"
                    min="1"
                    value={node.position}
                    onChange={(event) =>
                      handleBracketNodeFieldChange(
                        bracket.id,
                        node.id,
                        "position",
                        event.target.value,
                      )
                    }
                  />
                </div>
                {renderSourceEditor(bracket, node, "sourceA", "Source A")}
                {renderSourceEditor(bracket, node, "sourceB", "Source B")}
                <div className="wizard-flex wizard-justify-end">
                  <DeleteIconButton
                    label="Remove node"
                    onClick={() =>
                      handleRemoveBracketNode(bracket.id, node.id)
                    }
                  />
                </div>
              </details>
            ))}
            <BracketSketchPreview bracket={bracket} />
          </Panel>
        ))}
        </div>
        {renderPlayoffsSummary()}
      </div>
    );
  };

  const renderReviewStep = () => {
    const submissionSucceeded = submissionState.status === "success";
    return (
    <div className="wizard-stack-xl">
      <div className="wizard-panels-2col">
      <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader
          title={event.name || "Untitled event"}
          description="Verify the baseline metadata."
        />
        <dl className="wizard-definition-list">
          <div>
            <dt className="sc-field-label">
              Type
            </dt>
            <dd className="wizard-text-strong">
              {event.type || "tournament"}
            </dd>
          </div>
          <div>
            <dt className="sc-field-label">
              Location
            </dt>
            <dd className="wizard-text-strong">
              {event.location || "TBD"}
            </dd>
          </div>
          <div>
            <dt className="sc-field-label">
              Start date
            </dt>
            <dd className="wizard-text-strong">
              {event.start_date || "Pending"}
            </dd>
          </div>
          <div>
            <dt className="sc-field-label">
              End date
            </dt>
            <dd className="wizard-text-strong">
              {event.end_date || "Pending"}
            </dd>
          </div>
      <div className="wizard-span-2-sm">
        <dt className="sc-field-label">
          Notes
        </dt>
        <dd className="wizard-text-muted">
          {event.notes || "No additional notes captured."}
        </dd>
      </div>
    </dl>
  </Panel>

      <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader
          title="Event venues"
          description="Confirm the locations tied to this event."
        />
        {eventVenues.length === 0 ? (
          <p className="wizard-text-muted">
            No venues have been added for this event.
          </p>
        ) : (
          <div className="wizard-stack-sm">
            {eventVenues.map((venue) => (
              <div
                key={venue.id}
                className="wizard-box"
              >
                <p className="wizard-text-strong">{venue.name}</p>
                <p className="wizard-text-muted-xs">
                  {formatVenueMetaLabel(venue)}
                </p>
                {(venue.latitude || venue.longitude) && (
                  <p className="wizard-text-muted-xs">
                    {venue.latitude || "?"}, {venue.longitude || "?"}
                  </p>
                )}
                {venue.notes && (
                  <p className="wizard-mt-xs wizard-text-muted-xs">{venue.notes}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader title="Divisions & pools" />
        {divisions.length === 0 ? (
          <p className="wizard-text-muted">
            Add at least one division to review the structure.
          </p>
        ) : (
          <div className="wizard-review-divisions">
            {divisions.map((division) => (
              <div key={division.id} className="wizard-stack-sm">
                <div className="wizard-flex wizard-flex-wrap wizard-items-center wizard-justify-between wizard-gap-sm">
                  <div>
                    <p className="wizard-text-strong">{division.name}</p>
                    <p className="wizard-text-muted-xs">
                      Level {division.level || "N/A"}
                    </p>
                  </div>
                  <Chip>{division.pools?.length || 0} pools</Chip>
                </div>
                {(division.pools || []).length === 0 ? (
                  <p className="wizard-text-muted-xs">
                    No pools have been assigned yet.
                  </p>
                ) : (
                  <div className="wizard-blueprint-pools wizard-stack-sm">
                    {(division.pools || []).map((pool) => (
                      <div key={pool.id}>
                        <div className="wizard-flex wizard-flex-wrap wizard-items-center wizard-justify-between">
                          <p className="wizard-text-strong">{pool.name}</p>
                          <span className="wizard-text-muted">
                            Teams {(pool.teams || []).length} / Matches{" "}
                            {(pool.matches || []).length}
                          </span>
                        </div>
                        {(pool.teams || []).length > 0 && (
                          <ul className="wizard-mt-xs wizard-list wizard-text-muted">
                            {pool.teams.map((team) => (
                              <li key={team.id}>
                                {team.displayLabel || team.name}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      {brackets.length > 0 && (
        <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
          <SectionHeader title="Playoff brackets" />
          <div className="wizard-stack-sm">
            {brackets.map((bracket) => (
              <div key={bracket.id} className="wizard-box">
                <div className="wizard-flex wizard-flex-wrap wizard-items-center wizard-justify-between">
                  <p className="wizard-text-strong">
                    {bracket.name || "Untitled bracket"}
                  </p>
                  <span className="wizard-text-muted">
                    {(bracket.nodes || []).length} node
                    {(bracket.nodes || []).length === 1 ? "" : "s"}
                  </span>
                </div>
                <p className="wizard-text-muted-xs">
                  {BRACKET_TYPES.find((type) => type.value === bracket.type)
                    ?.label || bracket.type}
                </p>
              </div>
            ))}
          </div>
        </Panel>
      )}
      </div>

        <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
          <SectionHeader title="Ready to publish" />
          <div className="wizard-grid wizard-gap-md wizard-grid-cols-2-md">
            <div className="wizard-box">
              <p className="sc-field-label">
                Venues
              </p>
              <p className="wizard-metric-value">
                {summary.eventVenueCount}
              </p>
            </div>
            <div className="wizard-box">
              <p className="sc-field-label">
                Divisions
              </p>
              <p className="wizard-metric-value">
                {divisions.length}
              </p>
            </div>
            <div className="wizard-box">
              <p className="sc-field-label">
                Pools
              </p>
              <p className="wizard-metric-value">
                {summary.poolCount}
              </p>
            </div>
            <div className="wizard-box">
              <p className="sc-field-label">
                Teams (valid)
              </p>
              <p className="wizard-metric-value">
                {derivedSubmissionCounts.validTeams}
              </p>
            </div>
            <div className="wizard-box">
              <p className="sc-field-label">
                Matches (valid)
              </p>
              <p className="wizard-metric-value">
                {derivedSubmissionCounts.validMatches}
              </p>
            </div>
          </div>
        </Panel>

      <Panel variant="muted" className="wizard-stack-md wizard-pad-md">
        <SectionHeader
          title="Outstanding checklist"
          description="Clear each required item before submitting the event hierarchy."
        />
          <div className="wizard-confirm-checklist">
            {confirmationChecklist.map((item) => (
              <label
                key={item.key}
                className={mergeClassNames(
                  "wizard-confirm-checklist__item",
                  item.isComplete && "is-complete",
                )}
              >
                <input
                  type="checkbox"
                  checked={item.isComplete}
                  disabled
                  readOnly
                />
                <span>
                  <span className="wizard-text-strong">{item.label}</span>
                  <span className="wizard-text-muted-xs">{item.detail}</span>
                </span>
              </label>
            ))}
          </div>
          {!isSubmissionReady && (
            <div className="sc-alert is-error">
              Complete the outstanding checklist items before submitting.
            </div>
          )}
          {isSubmissionReady && isPlaceholderEvent && (
            <p className="wizard-text">
              No teams are assigned yet. The event will be saved as a
              placeholder, and its public page will say it is in planning
              until teams or matches are added.
            </p>
          )}
          {isSubmissionReady && (
            <p className="wizard-text">
              Once confirmed, the event, its venues, divisions, pools, pool
              teams, and scheduled matches will be created in the database as a
              single batch.
            </p>
          )}
          {saveLoader.active && (
            <PageLoading
              label="Saving the event..."
              message="Saving is taking long, maybe go practise your throws..."
              leaving={saveLoader.leaving}
            />
          )}
          {submissionState.error && !saveLoader.active && (
            <div className="sc-alert is-error">{submissionState.error}</div>
          )}
          {submissionSucceeded && submissionState.summary && !saveLoader.active && (
            <div className="sc-alert is-success wizard-stack-xs">
              <p>Event created successfully.</p>
              <p className="wizard-text-xs">
                Event ID:{" "}
                <span className="wizard-mono">{submissionState.eventId}</span>
              </p>
              <p className="wizard-text-muted-xs">
                Venues {submissionState.summary.eventVenueCount ?? 0} /
                Divisions {submissionState.summary.divisionCount} / Division
                teams {submissionState.summary.divisionTeamCount ?? 0} / Pools{" "}
                {submissionState.summary.poolCount} / Pool teams{" "}
                {submissionState.summary.poolTeamCount} / Matches{" "}
                {submissionState.summary.matchCount}
              </p>
            </div>
          )}
        </Panel>
      </div>
    );
  };

  const ruleChanges = useMemo(() => listRuleChanges(rules), [rules]);

  // The right-hand rail: what is in place so far, from the first visit on.
  const renderOutline = () => {
    const startLabel = formatOutlineDate(event.start_date);
    const endLabel = formatOutlineDate(event.end_date);
    const datesLabel =
      startLabel && endLabel && startLabel !== endLabel
        ? `${startLabel} – ${endLabel}`
        : startLabel || endLabel || "Not set";
    const venuesWithoutMap = eventVenues.filter((venue) => !buildVenueMapsUrl(venue)).length;
    const isMixed = rules.division === "mixed";
    const formatLabel = RULE_FORMAT_LABELS[rules.format] || rules.format || "Not set";
    const categoryLabel = [
      RULE_DIVISION_LABELS[rules.division] || rules.division || "Not set",
      isMixed && rules.mixedRatio?.isEnabled && rules.mixedRatio?.ratioRule
        ? `ratio rule ${rules.mixedRatio.ratioRule}`
        : "",
    ]
      .filter(Boolean)
      .join(", ");
    const bracketCount = (brackets || []).filter((bracket) => (bracket?.name || "").trim()).length;

    return (
      <div className="wizard-stack-md">
        <section className="wizard-stack-xs">
          <p className="wizard-outline-heading">Event details</p>
          <ul className="wizard-outline-list">
            <OutlineItem done={Boolean(event.name?.trim())} label="Name" value={event.name?.trim() || "Not set"} />
            <OutlineItem done={Boolean(event.type)} label="Type" value={EVENT_TYPE_LABELS[event.type] || event.type || "Not set"} />
            <OutlineItem done={Boolean(startLabel && endLabel)} label="Dates" value={datesLabel} />
            <OutlineItem done={Boolean(event.location?.trim())} label="Location" value={event.location?.trim() || "Not set"} />
          </ul>
        </section>

        <section className="wizard-stack-xs">
          <p className="wizard-outline-heading">Venues</p>
          <ul className="wizard-outline-list">
            <OutlineItem
              done={eventVenues.length > 0}
              label="Assigned"
              value={eventVenues.length ? String(eventVenues.length) : "None"}
            />
            {venuesWithoutMap > 0 && (
              <OutlineItem done={false} label="Without map location" value={String(venuesWithoutMap)} />
            )}
          </ul>
        </section>

        <section className="wizard-stack-xs">
          <p className="wizard-outline-heading">Game configuration</p>
          <ul className="wizard-outline-list">
            <OutlineItem done label="Format" value={formatLabel} />
            <OutlineItem done label="Category" value={categoryLabel} />
          </ul>
          {ruleChanges.length === 0 ? (
            <p className="wizard-text-muted-xs">
              {rules.format === "wfdfChampionship"
                ? "Standard WFDF championship rules."
                : "No rules changed from the WFDF championship yet."}
            </p>
          ) : (
            <>
              <p className="wizard-text-muted-xs">
                {ruleChanges.length} {ruleChanges.length === 1 ? "rule differs" : "rules differ"} from the WFDF championship:
              </p>
              <ul className="wizard-outline-list">
                {ruleChanges.map((change) => (
                  <li key={change.key} className="wizard-outline-change">
                    <span className="wizard-outline-item__label">{change.label}</span>
                    <span className="wizard-outline-item__value">{change.value}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="wizard-stack-xs">
          <p className="wizard-outline-heading">Structure</p>
          <ul className="wizard-outline-list">
            <OutlineItem
              done={divisions.length > 0}
              label="Divisions"
              value={divisions.length ? String(divisions.length) : "None"}
            />
            <OutlineItem
              done={summary.poolCount > 0}
              label="Pools"
              value={summary.poolCount ? String(summary.poolCount) : "None"}
            />
            <OutlineItem
              done={derivedSubmissionCounts.validTeams > 0}
              label="Teams in pools"
              value={derivedSubmissionCounts.validTeams ? String(derivedSubmissionCounts.validTeams) : "None"}
            />
            <OutlineItem
              done={derivedSubmissionCounts.validMatches > 0}
              label="Matches"
              value={derivedSubmissionCounts.validMatches ? String(derivedSubmissionCounts.validMatches) : "None"}
            />
            <OutlineItem
              done={bracketCount > 0}
              label="Playoff brackets"
              value={bracketCount ? String(bracketCount) : "None"}
            />
          </ul>
          {divisions.length > 0 && (
            <div className="wizard-stack-sm wizard-outline-divisions">
              {divisions.map((division) => (
                <div key={division.id} className="wizard-stack-xs">
                  <p className="wizard-text-strong">{division.name}</p>
                  {(division.pools || []).length === 0 ? (
                    <p className="wizard-text-muted-xs">No pools yet</p>
                  ) : (
                    (division.pools || []).map((pool) => (
                      <div key={pool.id} className="wizard-flex wizard-justify-between">
                        <span className="wizard-text-muted-xs">{pool.name}</span>
                        <span className="wizard-text-muted-xs">
                          Teams {pool.teams?.length || 0} / Matches {pool.matches?.length || 0}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  };

  const renderStep = () => {
    switch (STEPS[step].key) {
      case "event":
        return renderEventStep();
      case "divisions":
        return renderDivisionsStep();
      case "pools":
        return renderPoolsStep();
      case "teams":
        return renderTeamsStep();
      case "playoffs":
        return renderPlayoffsStep();
      case "review":
        return renderReviewStep();
      default:
        return null;
    }
  };

  const handleSubmitToDatabase = async () => {
    if (!isSubmissionReady || submissionState.status === "submitting") {
      if (!isSubmissionReady) {
        setFormNotice({
          type: "error",
          message: "Complete the earlier steps before confirming the event.",
        });
      }
      return;
    }
    const payloadBase = {
      event: { ...event, rules },
      divisions,
      eventVenues,
    };
    const payload = isEditingExistingEvent
      ? {
          ...payloadBase,
          eventId: selectedEventId,
          originalHierarchy: originalHierarchyRef.current,
          // Whoever may edit the event may also remove its divisions, pools,
          // teams and field links (RLS: event_update, migration
          // 20261111150000). Only creating/duplicating events is admin-only.
          canRemoveStructure: true,
        }
      : payloadBase;

    let confirmMessage = "Submit this event hierarchy to the database?";
    if (isEditingExistingEvent) {
      let preview;
      try {
        preview = previewEventHierarchyUpdate(payload);
      } catch (err) {
        setFormNotice({ type: "error", message: err?.message || "The event cannot be saved as it is." });
        return;
      }
      if (preview.blocked.length) {
        setFormNotice({
          type: "error",
          message: `Only an admin can remove these from an event: ${preview.blocked.join("; ")}. Put them back, or ask an admin to make the removal.`,
        });
        return;
      }
      if (!preview.lines.length) {
        setFormNotice({ type: "success", message: "Nothing has changed, so there is nothing to save." });
        return;
      }
      confirmMessage = `Save these changes?\n\n${preview.lines.map((line) => `- ${line}`).join("\n")}`;
    }
    if (typeof window !== "undefined" && !window.confirm(confirmMessage)) {
      return;
    }
    setFormNotice(null);
    setSubmissionState({
      status: "submitting",
      error: null,
      eventId: null,
      summary: null,
    });
    try {
      const action = isEditingExistingEvent
        ? replaceEventHierarchy
        : createEventHierarchy;
      const result = await action(payload);
      // Seed the sketched brackets after the hierarchy exists (divisions/pools
      // are needed to resolve node sources by name). Create-only: a no-op once
      // the event already has brackets, so it never clobbers structures built in
      // the Playoff Structure page.
      const bracketResult = await seedEventBracketsIfEmpty(result.eventId, brackets);
      if (isEditingExistingEvent && selectedEventId) {
        const refreshedHierarchy = await getEventHierarchy(selectedEventId);
        applyEventHierarchy(refreshedHierarchy);
      }
      setSubmissionState({
        status: "success",
        error: null,
        eventId: result.eventId,
        summary: { ...result, ...bracketResult },
      });
      setFormNotice({
        type: "success",
        message: isEditingExistingEvent
          ? "Event hierarchy updated successfully."
          : "Event hierarchy submitted successfully.",
      });
      if (isEditingExistingEvent) {
        loadExistingEvents();
      }
    } catch (err) {
      const message = err?.message || "Unable to submit event hierarchy.";
      setSubmissionState({
        status: "error",
        error: message,
        eventId: null,
        summary: null,
      });
      setFormNotice({ type: "error", message });
    }
  };

  return (
    <div className="wizard-page">
      <SectionShell as="header" className="wizard-pad-y-lg">
        <Card className="wizard-stack-lg wizard-pad-responsive">
          <SectionHeader
            title="Event setup wizard"
            action={
              selectedEventId ? (
                <button
                  type="button"
                  className="sc-button sc-button-danger wizard-refresh-button-desktop"
                  onClick={handleRefreshEventFromDatabase}
                  disabled={prefillState.status === "loading"}
                >
                  {prefillState.status === "loading"
                    ? "Refreshing data..."
                    : "Refresh data from database"}
                </button>
              ) : null
            }
          />
          {selectedEventId && (
            <div className="sc-alert is-error wizard-text-xs wizard-refresh-alert">
              <span>
                Refreshing will wipe all local wizard data saved in this browser
                for the selected event and load the current database data instead.
              </span>
              <RefreshIconButton
                className="wizard-refresh-button-mobile"
                label={
                  prefillState.status === "loading"
                    ? "Refreshing data..."
                    : "Refresh data from database"
                }
                onClick={handleRefreshEventFromDatabase}
                disabled={prefillState.status === "loading"}
              />
            </div>
          )}
          <Stepper
            current={step}
            onStepSelect={setStep}
            mode={eventMode}
            modeDetail={stepperModeDetail}
          />
        </Card>
      </SectionShell>

      <SectionShell as="main" className="wizard-shell-grid">
        <div className="wizard-stack-xl wizard-shell-main">
          <div className="wizard-step-header">
            <SectionHeader
              eyebrow={`Step ${step + 1} of ${STEPS.length}`}
              title={STEPS[step].title}
              description={STEPS[step].description}
            />
            <div className="wizard-nav-bar">
              <div className="wizard-nav-metrics">
                <Chip>{`Venues ${summary.eventVenueCount}`}</Chip>
                <Chip>{`Divisions ${divisions.length}`}</Chip>
                <Chip>{`Pools ${summary.poolCount}`}</Chip>
                <Chip>{`Teams ${summary.teamCount}`}</Chip>
                <Chip>{`Matches ${summary.matchCount}`}</Chip>
              </div>
              <div className="wizard-flex wizard-gap-sm">
                <button
                  type="button"
                  className="sc-button is-ghost"
                  disabled={step === 0}
                  onClick={() => setStep((prev) => Math.max(0, prev - 1))}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="sc-button"
                  disabled={
                    step === STEPS.length - 1
                      ? submissionState.status === "submitting" ||
                        !isSubmissionReady
                      : step === 0 && eventMode === "edit" && !selectedEventId
                  }
                  onClick={() => {
                    if (step === STEPS.length - 1) {
                      handleSubmitToDatabase();
                      return;
                    }
                    setStep((prev) => Math.min(STEPS.length - 1, prev + 1));
                  }}
                >
                  {step === STEPS.length - 1
                    ? isEditingExistingEvent
                      ? "Update"
                      : "Submit"
                    : "Next"}
                </button>
              </div>
            </div>
          </div>
          {formNotice && (
            <div
              className={`sc-alert ${formNotice.type === "error" ? "is-error" : "is-success"}`}
            >
              {formNotice.message}
            </div>
          )}
          {renderStep()}
        </div>

        <aside
          className={mergeClassNames(
            "wizard-outline-rail",
            !showOutlineRail && "is-collapsed",
          )}
        >
          <Panel variant="tinted" className="wizard-stack-md wizard-pad-md wizard-outline-rail__panel">
            <div className="wizard-toolbar">
              <span className="wizard-text-strong">
                {event.name || "Untitled event"}
              </span>
              <button
                type="button"
                className="wizard-icon-button"
                onClick={() => setShowOutlineRail((prev) => !prev)}
                aria-expanded={showOutlineRail}
                aria-label={showOutlineRail ? "Hide outline" : "Show outline"}
                title={showOutlineRail ? "Hide outline" : "Show outline"}
              >
                {showOutlineRail ? <EyeIcon /> : <EyeOffIcon />}
              </button>
            </div>
            {showOutlineRail && renderOutline()}
          </Panel>
        </aside>
      </SectionShell>
      <datalist id="team-options-list">
        {teamOptions.map((team) => (
          <option key={team.id} value={formatTeamOptionLabel(team)} />
        ))}
      </datalist>
      {divisions.map((division) => (
        <datalist
          key={`division-team-options-${division.id}`}
          id={`division-team-options-${division.id}`}
        >
          {(division.divisionTeams || []).map((team) => (
            <option
              key={`${division.id}-${team.teamId}`}
              value={team.displayLabel || team.name}
            />
          ))}
        </datalist>
      ))}
    </div>
  );
}
