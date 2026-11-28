import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { EVENT_SECTIONS, getEventSectionPath } from "./eventWorkspaces";
import { useEventSectionRoute } from "./eventRouteHooks";
import { usePageMeta, withSiteName } from "../utils/pageMeta";
import { Card, Field, Panel, SectionHeader, SectionShell, Select } from "../components/ui/primitives";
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

const formatDate = (value) => {
  if (!value) return "TBC";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "TBC";
  return date.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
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
// of the list, since they no longer describe how the event plays; the raw JSON
// below still shows everything stored.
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

function RulesIndentedList({ value, eventName }) {
  const headingClassByDepth = (depth) => {
    if (depth <= 0) return "text-base font-semibold text-ink";
    if (depth === 1) return "text-sm font-semibold text-ink";
    return "text-xs font-semibold uppercase tracking-wide text-ink";
  };

  const renderRuleNode = (label, node, path = [], depth = 0) => {
    const key = [...path, label || "root"].join(".");

    if (!isPlainObject(node) && !Array.isArray(node)) {
      return (
        <li key={key} className="relative pl-4 before:absolute before:top-0 before:bottom-0 before:left-0 before:w-px before:bg-border/80 after:absolute after:top-3 after:left-0 after:h-px after:w-3 after:bg-border">
          <div className="text-sm text-ink">
          {label ? <span className="font-semibold">{formatRuleKey(label)}: </span> : null}
          <span className="text-ink-muted">{formatRuleValue(node)}</span>
          </div>
        </li>
      );
    }

    if (Array.isArray(node)) {
      return (
        <li key={key} className="relative space-y-1 pl-4 before:absolute before:top-0 before:bottom-0 before:left-0 before:w-px before:bg-border/80 after:absolute after:top-3 after:left-0 after:h-px after:w-3 after:bg-border">
          {label ? <p className={headingClassByDepth(depth)}>{formatRuleKey(label)}</p> : null}
          {node.length === 0 ? (
            <p className="text-sm text-ink-muted">No values configured.</p>
          ) : (
            <ul className="relative space-y-1 border-l-2 border-border pl-3 before:absolute before:top-0 before:bottom-0 before:-left-[3px] before:w-px before:bg-border/60">
              {node.map((entry, index) =>
                renderRuleNode(`Item ${index + 1}`, entry, [...path, label || "array"], depth + 1),
              )}
            </ul>
          )}
        </li>
      );
    }

    return (
      <li key={key} className="relative space-y-1 pl-4 before:absolute before:top-0 before:bottom-0 before:left-0 before:w-px before:bg-border/80 after:absolute after:top-3 after:left-0 after:h-px after:w-3 after:bg-border">
        {label ? <p className={headingClassByDepth(depth)}>{formatRuleKey(label)}</p> : null}
        <ul className="relative space-y-1 border-l-2 border-border pl-3 before:absolute before:top-0 before:bottom-0 before:-left-[3px] before:w-px before:bg-border/60">
          {Object.entries(node)
            .filter(([childKey]) => !RETIRED_RULE_KEYS.has(childKey))
            .map(([childKey, childValue]) =>
              renderRuleNode(childKey, childValue, [...path, label || "object"], depth + 1),
            )}
        </ul>
      </li>
    );
  };

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    const orderedEntries = [
      ...TOP_LEVEL_RULE_ORDER
        .map((key) => entries.find(([entryKey]) => entryKey === key))
        .filter(Boolean),
      ...entries.filter(([entryKey]) => !TOP_LEVEL_RULE_ORDER.includes(entryKey)),
    ];

    return (
      <ul className="space-y-2">
        <li className="relative pl-4 text-sm text-ink before:absolute before:top-0 before:bottom-0 before:left-0 before:w-px before:bg-border/80 after:absolute after:top-3 after:left-0 after:h-px after:w-3 after:bg-border">
          <span className="font-semibold">Event name: </span>
          <span className="text-ink-muted">{formatRuleValue(eventName || "Not set")}</span>
        </li>
        {orderedEntries.map(([key, entry]) => renderRuleNode(key, entry))}
      </ul>
    );
  }

  return <ul className="space-y-2">{renderRuleNode("", value)}</ul>;
}

export default function EventRulesPage() {
  // `/events/<slug>/rules`: the event comes from the slug; the picker moves
  // to another event's rules URL.
  const navigate = useNavigate();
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

  const handleSelectEvent = (eventId) => {
    const next = events.find((event) => event.id === eventId);
    const path = next ? getEventSectionPath(next, EVENT_SECTIONS.RULES) : null;
    if (path) navigate(path, { replace: true });
  };

  if (routeElement) return routeElement;

  return (
    <div className="min-h-screen pb-16 text-ink">
      {/* The title band; the rules sit below it in cards. Written with the
          sc-theme-* classes, so it follows the theme. */}
      <div className="sc-theme-band">
        <SectionShell as="header" className="space-y-4 py-4 sm:py-6">
          <SectionHeader
            title="Event rules"
            description="The match rules each event plays under: game length, caps, timeouts, halftime and mixed ratio."
            action={
              <Field className="w-full max-w-xs" label="Select event" htmlFor="event-rules-filter">
                <Select
                  id="event-rules-filter"
                  value={selectedEventId}
                  onChange={(event) => handleSelectEvent(event.target.value)}
                  disabled={loadingEvents || events.length === 0}
                >
                  {events.length === 0 ? (
                    <option value="">No events available</option>
                  ) : (
                    events.map((event) => (
                      <option key={event.id} value={event.id}>
                        {event.name}
                      </option>
                    ))
                  )}
                </Select>
              </Field>
            }
          />
          {selectedEvent && (
            <div className="text-sm text-ink-muted">
              {selectedEvent.location ? `${selectedEvent.location} - ` : ""}
              {formatDate(selectedEvent.start_date)} to {formatDate(selectedEvent.end_date)}
            </div>
          )}
        </SectionShell>
      </div>

      <SectionShell as="main" className="space-y-4 py-4 sm:space-y-6 sm:py-6">
        {/* The rules of play themselves. Moved here from the event page header;
            left out for past events, which may have played under older rules. */}
        {selectedEvent && !isPastEvent({ status: selectedEvent.status, endDate: selectedEvent.end_date }) ? (
          <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-ink">WFDF rules of ultimate</h2>
              <p className="text-sm text-ink-muted">
                The official 2025–2028 rules this event plays under, published by the World Flying Disc Federation.
              </p>
            </div>
            <a
              href="https://wfdf.sport/2025/01/wfdf-publishes-2025-2028-ultimate-rules/"
              target="_blank"
              rel="noreferrer"
              className="sc-button rounded-lg! shrink-0 whitespace-nowrap"
            >
              Read the WFDF rules
            </a>
          </Card>
        ) : null}

        {error && (
          <Card variant="muted" className="p-4 text-sm text-ink-muted">
            {error}
          </Card>
        )}

        <Card className="space-y-4 p-4 sm:p-6">
          <SectionHeader
            className="sc-theme-rule pb-3"
            title="Ruleset"
            description={
              selectedEventId
                ? "Structured view of the full event ruleset."
                : "Select an event to display its rules."
            }
          />

          {loadingEvents ? (
            <Panel variant="muted" className="p-5 text-center text-sm text-ink-muted">
              Loading events...
            </Panel>
          ) : !selectedEventId ? (
            <Panel variant="muted" className="p-5 text-center text-sm text-ink-muted">
              Choose an event to see its rules.
            </Panel>
          ) : !rules ? (
            <Panel variant="muted" className="p-5 text-center text-sm text-ink-muted">
              This event does not have a valid ruleset configured.
            </Panel>
          ) : (
            <div className="space-y-3">
              <Panel variant="muted" className="space-y-3 p-4">
                <RulesIndentedList value={rules} eventName={selectedEvent?.name} />
              </Panel>
              <details>
                <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  Raw JSON
                </summary>
                <Panel variant="muted" className="mt-2 p-3">
                  <pre className="overflow-x-auto whitespace-pre-wrap break-words text-xs text-ink">
                    {JSON.stringify(rules, null, 2)}
                  </pre>
                </Panel>
              </details>
            </div>
          )}
        </Card>
      </SectionShell>
    </div>
  );
}
