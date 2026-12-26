import { useEffect, useMemo, useState } from "react";
import PageLoading from "../components/PageLoading";
import { EVENT_SECTIONS } from "./eventWorkspaces";
import { useEventSectionRoute } from "./eventRouteHooks";
import { usePageMeta, withSiteName } from "../utils/pageMeta";
import { SectionHeader, SectionShell } from "../components/ui/primitives";
import { getEventsList } from "../services/leagueService";
import { isPastEvent } from "../utils/eventStandings";
import { describePublicError } from "../utils/errorMessages";

const parseEventRules = (rawRules) => {
  if (!rawRules) return null;
  if (typeof rawRules === "string") {
    try {
      return JSON.parse(rawRules);
    } catch {
      return null;
    }
  }
  if (typeof rawRules === "object") return rawRules;
  return null;
};


const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Cap keys, whose raw names read wrongly: the hard cap was briefly stored in
// `softCapMinutes`, and old events stored the *time cap* as `hardCapMinutes`.
const RULE_KEY_LABELS = {
  timeCapMinutes: "Time cap (min)",
  timeCapTargetMode: "Time cap target",
  hardCap: "Hard cap",
  minutesAfterTimeCap: "Minutes after the time cap",
  // Old events store the time cap here.
  hardCapMinutes: "Time cap (min)",
  halftimeCapMinutes: "Halftime cap (min)",
  halftimeCapTargetMode: "Halftime cap target",
};

// Retired keys the console ignores (CLAUDE.md, Cap handling). They are left out
// of the list, since they no longer describe how the event plays.
const RETIRED_RULE_KEYS = new Set([
  "softCapMinutes",
  "softCapMode",
  "softCapEndMode",
  "timeCapEndMode",
  "halftimeCapEndMode",
]);

const RULE_VALUE_LABELS = {
  addOneToHighest: "Highest score + 1",
  addTwoToHighest: "Highest score + 2",
  afterPoint: "After the point",
  immediate: "Immediate",
};

const formatRuleKey = (key) => {
  if (!key) return "";
  if (RULE_KEY_LABELS[key]) return RULE_KEY_LABELS[key];
  const normalized = `${key}`
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  if (!normalized) return "";
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

const formatRuleValue = (value) => {
  if (value === null || value === undefined || value === "") return "Not set";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "Not set";
  return RULE_VALUE_LABELS[value] || String(value);
};

const TOP_LEVEL_RULE_ORDER = ["format", "division", "game", "half"];

// One rule: label left, value right. Nested objects become a small heading
// with their own rows; arrays list their items.
function RuleRows({ node, depth = 0 }) {
  const entries = Object.entries(node).filter(([key]) => !RETIRED_RULE_KEYS.has(key));
  return (
    <dl className={depth > 0 ? "mt-1 space-y-1.5 pl-3 sm:pl-4" : "space-y-1.5"}>
      {entries.map(([key, value]) => {
        if (isPlainObject(value)) {
          return (
            <div key={key} className="pt-2">
              <dt className="text-sm font-semibold text-ink">{formatRuleKey(key)}</dt>
              <dd>
                <RuleRows node={value} depth={depth + 1} />
              </dd>
            </div>
          );
        }
        const display = Array.isArray(value)
          ? value.length === 0
            ? "None"
            : value.map((item) => (isPlainObject(item) ? JSON.stringify(item) : formatRuleValue(item))).join(", ")
          : formatRuleValue(value);
        return (
          <div key={key} className="flex items-baseline justify-between gap-4 text-sm">
            <dt className="text-ink-muted">{formatRuleKey(key)}</dt>
            <dd className="text-right font-semibold text-ink">{display}</dd>
          </div>
        );
      })}
    </dl>
  );
}

// The ruleset as plain sections (as on the event page): a rule above and a
// heading per top-level group, the event name first.
// The simple view: the rules people ask about, one section, no timers.
const SIMPLE_RULE_FIELDS = [
  { path: ["format"], label: "Format" },
  { path: ["division"], label: "Category" },
  { path: ["game", "pointTarget"], label: "Game to", unit: "points" },
  { path: ["game", "timeCapMinutes"], label: "Time cap", unit: "min" },
  { path: ["game", "hardCapMinutes"], label: "Time cap", unit: "min" },
  { path: ["game", "timeCapTargetMode"], label: "Target after the time cap" },
  { path: ["game", "hardCap", "minutesAfterTimeCap"], label: "Hard cap after the time cap", unit: "min" },
  { path: ["half", "halftimePointTarget"], label: "Halftime at", unit: "points" },
  { path: ["half", "halftimeBreakMinutes"], label: "Halftime break", unit: "min" },
  { path: ["timeouts", "perTeamPerGame"], label: "Timeouts per team" },
  { path: ["timeouts", "durationSeconds"], label: "Timeout length", unit: "s" },
  { path: ["mixedRatio", "ratioRule"], label: "Mixed ratio rule", mixedOnly: true },
];

function SimpleRules({ value, eventName }) {
  const read = (path) => path.reduce((n, k) => (isPlainObject(n) ? n[k] : undefined), value);
  const isMixed = value?.division === "mixed";
  const seen = new Set();
  const rows = SIMPLE_RULE_FIELDS.filter((f) => isMixed || !f.mixedOnly)
    .map((f) => ({ f, v: read(f.path) }))
    .filter(({ f, v }) => v !== undefined && v !== null && v !== "" && !seen.has(f.label) && seen.add(f.label))
    .map(({ f, v }) => [f.label, typeof v === "number" && f.unit ? `${v} ${f.unit}` : formatRuleValue(v)]);
  return (
    <section className="sc-rule-section space-y-3" aria-label="Summary">
      <h2 className="text-xl font-extrabold tracking-tight text-ink">Summary</h2>
      {/* One column on a phone, two side by side from 640px, three on a
          full-width screen. */}
      <dl className="grid gap-x-12 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3">
        {[["Event", eventName || "Not set"], ...rows].map(([label, display]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 text-sm">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="text-right font-semibold text-ink">{display}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function RulesSections({ value, eventName }) {
  if (!isPlainObject(value)) return null;
  const entries = Object.entries(value);
  const ordered = [
    ...TOP_LEVEL_RULE_ORDER.map((key) => entries.find(([k]) => k === key)).filter(Boolean),
    ...entries.filter(([k]) => !TOP_LEVEL_RULE_ORDER.includes(k)),
  ].filter(([key]) => !RETIRED_RULE_KEYS.has(key));
  const scalars = ordered.filter(([, v]) => !isPlainObject(v));
  const groups = ordered.filter(([, v]) => isPlainObject(v));
  return (
    // Stacked on a phone; the groups sit two across from 768px (split
    // screen) and three across from 1280px (full screen).
    <div className="grid items-start gap-6 sm:gap-8 md:grid-cols-2 xl:grid-cols-3">
      <section className="sc-rule-section space-y-3" aria-label="General">
        <h2 className="text-xl font-extrabold tracking-tight text-ink">General</h2>
        <RuleRows node={{ eventName: eventName || "Not set", ...Object.fromEntries(scalars) }} />
      </section>
      {groups.map(([key, group]) => (
        <section key={key} className="sc-rule-section space-y-3" aria-label={formatRuleKey(key)}>
          <h2 className="text-xl font-extrabold tracking-tight text-ink">{formatRuleKey(key)}</h2>
          <RuleRows node={group} />
        </section>
      ))}
    </div>
  );
}

export default function EventRulesPage() {
  // `/events/<slug>/rules`: the event comes from the slug.
  const { event: routeEvent, element: routeElement } = useEventSectionRoute(EVENT_SECTIONS.RULES);
  const selectedEventId = routeElement ? "" : routeEvent?.id || "";
  usePageMeta(
    routeEvent?.name
      ? { title: withSiteName(`Rules – ${routeEvent.name}`), description: `${routeEvent.name}. Match rules for this event: game length, caps, timeouts, halftime and mixed ratio.` }
      : null,
  );
  const [events, setEvents] = useState([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState("simple");

  useEffect(() => {
    let ignore = false;
    async function loadEvents() {
      setLoadingEvents(true);
      setError("");
      try {
        const list = await getEventsList(100);
        if (!ignore) {
          setEvents(list || []);
        }
      } catch (err) {
        if (!ignore) {
          setError(describePublicError(err, "the events"));
        }
      } finally {
        if (!ignore) {
          setLoadingEvents(false);
        }
      }
    }
    loadEvents();
    return () => {
      ignore = true;
    };
  }, []);

  const selectedEvent = useMemo(
    // The route's own event row stands in when the event is older than the
    // picker's list (it carries `rules` when it came from the cached list).
    () =>
      events.find((event) => event.id === selectedEventId) ||
      (routeEvent?.id === selectedEventId ? routeEvent : null),
    [events, selectedEventId, routeEvent],
  );

  const rules = useMemo(() => parseEventRules(selectedEvent?.rules), [selectedEvent?.rules]);

  if (routeElement) return routeElement;

  return (
    <div className="min-h-screen pb-16 text-ink">
      {/* The title band; the rules sit below it in cards. Written with the
          sc-theme-* classes, so it follows the theme. */}
      <div className="sc-theme-band">
        <SectionShell as="header" className="space-y-4 py-4 sm:py-6">
          <SectionHeader title="Event rules" />
          {selectedEvent ? <p className="text-base font-semibold text-ink">{selectedEvent.name}</p> : null}
        </SectionShell>
      </div>

      <SectionShell as="main" className="space-y-6 py-4 sm:space-y-8 sm:py-6">
        {/* The rules of play themselves. Left out for past events, which may
            have played under older rules. */}
        {selectedEvent && !isPastEvent({ status: selectedEvent.status, endDate: selectedEvent.end_date }) ? (
          <section className="sc-rule-section space-y-2" aria-label="WFDF rules of ultimate">
            <h2 className="text-xl font-extrabold tracking-tight text-ink">WFDF rules of ultimate</h2>
            <p className="text-sm text-ink-muted">
              The official 2025–2028 rules this event plays under, published by the World Flying Disc Federation.
            </p>
            <a
              href="https://wfdf.sport/2025/01/wfdf-publishes-2025-2028-ultimate-rules/"
              target="_blank"
              rel="noreferrer"
              className="sc-button rounded-lg! inline-block whitespace-nowrap"
            >
              Read the WFDF rules
            </a>
          </section>
        ) : null}

        {error && <p className="text-sm text-ink-muted">{error}</p>}

        {selectedEventId && rules ? (
          <div className="sc-filter-pills flex justify-center" role="group" aria-label="Level of detail">
            {[
              ["simple", "Simple"],
              ["advanced", "Advanced"],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`sc-filter-pill ${detail === key ? "is-on" : ""}`}
                aria-pressed={detail === key}
                onClick={() => setDetail(key)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}

        {loadingEvents ? (
          <p className="text-sm text-ink-muted">Loading events...</p>
        ) : !selectedEventId ? (
          <PageLoading prompt="Choose an event to see its rules." />
        ) : !rules ? (
          <p className="text-sm text-ink-muted">This event does not have a valid ruleset configured.</p>
        ) : detail === "simple" ? (
          <SimpleRules value={rules} eventName={selectedEvent?.name} />
        ) : (
          <RulesSections value={rules} eventName={selectedEvent?.name} />
        )}
      </SectionShell>
    </div>
  );
}
