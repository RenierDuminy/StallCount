import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getEventsList } from "../services/leagueService";
import { Input, SectionHeader, SectionShell, Select } from "../components/ui/primitives";
import PageLoading from "../components/PageLoading";
import { useMinimumLoading } from "../hooks/useMinimumLoading";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import EventSummaryPanel from "./events/EventSummaryPanel";
import { getEventPagePath, getEventSlug } from "./eventWorkspaces";
import { CLOSED_STATUSES, IN_PROGRESS_STATUSES, PENDING_STATUSES } from "../constants/statusCodes";
import { describePublicError } from "../utils/errorMessages";

const DIVISION_LABELS = {
  mixed: "Mixed",
  open: "Open",
  openwomen: "Open/Women",
  women: "Women",
};
// The category pills, in this order (only those some event has are shown).
const CATEGORY_ORDER = ["mixed", "open", "women", "openwomen"];
// Tab KEYS are UI groupings; the VALUES are canonical match_status codes,
// since events.Status is a FK to that table. Kept exactly-cased (not
// lowercased) because getEventsList filters server-side with an exact match
// against events.Status — pass the constants through verbatim.
const EVENT_STATUS_TAB_CODES = {
  current: IN_PROGRESS_STATUSES,
  past: CLOSED_STATUSES,
  upcoming: PENDING_STATUSES,
};

// Search results, grouped in this order.
const SEARCH_GROUPS = [
  { key: "current", label: "Active" },
  { key: "past", label: "Past" },
  { key: "upcoming", label: "Upcoming" },
];
const SEARCH_LIMIT = 500;

// What an empty tab says: none for this option, so look at the other two.
const EMPTY_TAB_MESSAGES = {
  current: "There are no active events at the moment. Have a look at the Past or Upcoming events.",
  past: "There are no past events yet. Have a look at the Active or Upcoming events.",
  upcoming: "There are no upcoming events at the moment. Have a look at the Active or Past events.",
};

const normaliseSearchText = (value) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const getEventTabKey = (event) =>
  Object.keys(EVENT_STATUS_TAB_CODES).find((key) => EVENT_STATUS_TAB_CODES[key].includes(event?.status)) || null;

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

// An event's category: its rules' division, lower-cased ("mixed", "open"...).
const getEventCategory = (event) => {
  const division = parseEventRules(event?.rules)?.division;
  return division ? `${division}`.trim().toLowerCase() : "";
};

// The year an event starts in (else ends in), "" when undated.
const getEventYear = (event) => {
  const date = `${event?.start_date || event?.end_date || ""}`;
  return /^\d{4}/.test(date) ? date.slice(0, 4) : "";
};

const normalizeEventStatusTab = (value) => {
  const normalized = (value || "").toString().trim().toLowerCase();
  if (normalized === "active" || normalized === "current" || normalized === "live") {
    return "current";
  }
  if (normalized === "past" || normalized === "completed" || normalized === "finished") {
    return "past";
  }
  if (normalized === "upcoming" || normalized === "upcomming" || normalized === "scheduled") {
    return "upcoming";
  }
  return "current";
};


// The selected event is kept in the address by its slug: `/events?status=past&event=<slug>`.
// Old links carry `?eventId=<uuid>` (before 2026-11-20); they still select the
// event and the address is rewritten to the slug form. Retire after 2027-01-20.
const findEventIdByParam = (events, slug, legacyId) => {
  if (legacyId) return events.some((evt) => evt.id === legacyId) ? legacyId : null;
  if (!slug) return null;
  return events.find((evt) => getEventSlug(evt) === slug)?.id || null;
};

export default function EventsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialEventId = searchParams.get("eventId") || null;
  const initialStatusTab = normalizeEventStatusTab(searchParams.get("status"));
  // Events are fetched per-tab, lazily: only the initial tab is loaded up
  // front. `null` means "not fetched yet" for that tab (vs. `[]`, fetched
  // and empty), so tab switches only hit the DB the first time they're used.
  const [eventsByTab, setEventsByTab] = useState({ current: null, past: null, upcoming: null });
  const [eventsLoadingTab, setEventsLoadingTab] = useState(null);
  const [eventStatusTab, setEventStatusTab] = useState(initialStatusTab);
  // Opening /events with no tab named: an empty Active tab moves on to
  // Upcoming, and an empty Upcoming to Past. Off once a tab has events, the
  // last one is reached, or the visitor picks something.
  const [autoSkipEmptyTabs, setAutoSkipEmptyTabs] = useState(
    () => !searchParams.get("status") && !searchParams.get("event") && !searchParams.get("eventId"),
  );
  const [selectedEventId, setSelectedEventId] = useState(initialEventId);
  const [error, setError] = useState(null);
  // Search covers every status at once, loaded the first time someone types.
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const [timelineFilter, setTimelineFilter] = useState("");
  const [yearFilter, setYearFilter] = useState("");
  // The categories ticked; none ticked means every category.
  const [categoryFilters, setCategoryFilters] = useState([]);
  const [searchPool, setSearchPool] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchInputRef = useRef(null);
  const searchTerm = search.trim();
  // Results replace the tabs once anything is typed or filtered.
  const searchActive =
    searchOpen && Boolean(searchTerm || locationFilter || timelineFilter || yearFilter || categoryFilters.length);

  const loading = eventsLoadingTab === eventStatusTab && eventsByTab[eventStatusTab] === null;
  const events = useMemo(() => {
    const all = Object.values(eventsByTab).flatMap((list) => list || []);
    const seen = new Set(all.map((evt) => evt.id));
    (searchPool || []).forEach((evt) => {
      if (!seen.has(evt.id)) all.push(evt);
    });
    return all;
  }, [eventsByTab, searchPool]);
  const filteredEvents = eventsByTab[eventStatusTab] || [];

  // Fetch a tab's events from the DB the first time it's needed, filtered
  // server-side to that tab's status codes so switching tabs only ever
  // loads the events relevant to it.
  useEffect(() => {
    if (eventsByTab[eventStatusTab] !== null) return undefined;
    let ignore = false;
    setEventsLoadingTab(eventStatusTab);
    setError(null);
    getEventsList(50, { status: EVENT_STATUS_TAB_CODES[eventStatusTab] })
      .then((list) => {
        if (ignore) return;
        setEventsByTab((prev) => ({ ...prev, [eventStatusTab]: list || [] }));
      })
      .catch((err) => {
        if (ignore) return;
        setError(describePublicError(err, "the events"));
        setEventsByTab((prev) => ({ ...prev, [eventStatusTab]: [] }));
      })
      .finally(() => {
        if (!ignore) setEventsLoadingTab(null);
      });
    return () => {
      ignore = true;
    };
  }, [eventStatusTab, eventsByTab]);

  useEffect(() => {
    if (!searchOpen || searchPool !== null) return undefined;
    let ignore = false;
    setSearchLoading(true);
    getEventsList(SEARCH_LIMIT, {
      status: [...EVENT_STATUS_TAB_CODES.current, ...EVENT_STATUS_TAB_CODES.past, ...EVENT_STATUS_TAB_CODES.upcoming],
    })
      .then((list) => {
        if (!ignore) setSearchPool(list || []);
      })
      .catch((err) => {
        if (!ignore) setError(describePublicError(err, "the events"));
      })
      .finally(() => {
        if (!ignore) setSearchLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [searchOpen, searchPool]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const locationOptions = useMemo(
    () =>
      [...new Set((searchPool || []).map((event) => (event.location || "").trim()).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [searchPool],
  );

  // Newest year first; the categories some event actually has.
  const yearOptions = useMemo(
    () => [...new Set((searchPool || []).map(getEventYear).filter(Boolean))].sort((a, b) => b.localeCompare(a)),
    [searchPool],
  );
  const categoryOptions = useMemo(() => {
    const present = new Set((searchPool || []).map(getEventCategory).filter(Boolean));
    return CATEGORY_ORDER.filter((key) => present.has(key)).map((key) => ({
      key,
      label: DIVISION_LABELS[key] || key,
    }));
  }, [searchPool]);

  const toggleCategory = (key) =>
    setCategoryFilters((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));

  const closeSearch = () => {
    setSearchOpen(false);
    setSearch("");
    setLocationFilter("");
    setTimelineFilter("");
    setYearFilter("");
    setCategoryFilters([]);
  };

  // Every word must match the name or location, accents and case ignored;
  // then the location and timeline filters.
  const searchGroups = useMemo(() => {
    if (!searchActive || !searchPool) return null;
    const words = normaliseSearchText(searchTerm).split(/\s+/).filter(Boolean);
    const matches = searchPool.filter((event) => {
      if (locationFilter && (event.location || "").trim() !== locationFilter) return false;
      if (timelineFilter && getEventTabKey(event) !== timelineFilter) return false;
      if (yearFilter && getEventYear(event) !== yearFilter) return false;
      if (categoryFilters.length && !categoryFilters.includes(getEventCategory(event))) return false;
      const haystack = normaliseSearchText(`${event.name} ${event.location || ""}`);
      return words.every((word) => haystack.includes(word));
    });
    return SEARCH_GROUPS.map((group) => ({
      ...group,
      events: matches.filter((event) => getEventTabKey(event) === group.key),
    })).filter((group) => group.events.length > 0);
  }, [searchActive, searchTerm, searchPool, locationFilter, timelineFilter, yearFilter, categoryFilters]);

  const requestedSlug = searchParams.get("event") || null;
  const legacyEventId = searchParams.get("eventId") || null;
  const requestedEventId = useMemo(
    () => findEventIdByParam(events, requestedSlug, legacyEventId),
    [events, requestedSlug, legacyEventId],
  );
  const requestedStatusTab = normalizeEventStatusTab(searchParams.get("status"));
  const slugOf = (eventId) => {
    const event = events.find((evt) => evt.id === eventId);
    return event ? getEventSlug(event) : null;
  };

  useEffect(() => {
    setEventStatusTab(requestedStatusTab);
  }, [requestedStatusTab]);

  useEffect(() => {
    if (!autoSkipEmptyTabs) return;
    const list = eventsByTab[eventStatusTab];
    if (list === null) return; // still loading
    if (list.length === 0 && eventStatusTab !== "past") {
      // A replace: the page choosing its opening tab, not the visitor moving on.
      setSearchParams({ status: eventStatusTab === "current" ? "upcoming" : "past" }, { replace: true });
      return;
    }
    setAutoSkipEmptyTabs(false);
  }, [autoSkipEmptyTabs, eventStatusTab, eventsByTab, setSearchParams]);

  useEffect(() => {
    if (eventsByTab[eventStatusTab] === null) return; // this tab hasn't loaded yet
    let nextId = requestedEventId;

    // Nothing is selected until someone picks an event (or the link names one).
    if (!nextId || !filteredEvents.some((evt) => evt.id === nextId)) {
      nextId = null;
    }
    setSelectedEventId(nextId);
    // Settle the address on the slug form (a replace: this is the page
    // choosing a default or tidying an old link, not the user moving on).
    const nextSlug = nextId ? getEventSlug(filteredEvents.find((evt) => evt.id === nextId)) : null;
    if (nextSlug) {
      if (legacyEventId || requestedSlug !== nextSlug || requestedStatusTab !== eventStatusTab) {
        setSearchParams({ status: eventStatusTab, event: nextSlug }, { replace: true });
      }
    } else if (requestedSlug || legacyEventId) {
      setSearchParams({ status: eventStatusTab }, { replace: true });
    }
  }, [eventStatusTab, eventsByTab, filteredEvents, legacyEventId, requestedEventId, requestedSlug, requestedStatusTab, setSearchParams]);

  const selectedEvent = useMemo(
    () => events.find((evt) => evt.id === selectedEventId) || null,
    [events, selectedEventId],
  );

  const handleSelectEvent = (eventId, tabKey = eventStatusTab) => {
    setAutoSkipEmptyTabs(false);
    // A choice is a new history entry, so Back returns to the previous one.
    // From search, the event's own status becomes the tab, so the selection
    // survives clearing the search.
    setEventStatusTab(tabKey);
    setSelectedEventId(eventId);
    const slug = eventId ? slugOf(eventId) : null;
    setSearchParams(slug ? { status: tabKey, event: slug } : { status: tabKey });
  };

  const handleSelectEventStatusTab = (tabKey) => {
    setAutoSkipEmptyTabs(false);
    const nextTab = normalizeEventStatusTab(tabKey);
    const cachedEvents = eventsByTab[nextTab];
    const nextEventId = null;

    setEventStatusTab(nextTab);
    // If this tab's events aren't loaded yet, leave selection to the effect
    // above once the fetch resolves and filteredEvents updates - don't guess.
    if (cachedEvents !== null) {
      setSelectedEventId(nextEventId);
    }
    const nextSlug = nextEventId ? slugOf(nextEventId) : null;
    setSearchParams(nextSlug ? { status: nextTab, event: nextSlug } : { status: nextTab });
  };

  const formatDate = (value) => {
    if (!value) return "TBC";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "TBC";
    return date.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  };

  const selectedEventRules = useMemo(
    () => parseEventRules(selectedEvent?.rules),
    [selectedEvent?.rules],
  );

  const divisionLabel = useMemo(() => {
    const division = selectedEventRules?.division;
    if (!division) return null;
    const normalized = `${division}`.trim().toLowerCase();
    if (!normalized) return null;
    return DIVISION_LABELS[normalized] || normalized[0].toUpperCase() + normalized.slice(1);
  }, [selectedEventRules]);

  const renderEventCard = (event, tabKey = eventStatusTab) => {
    const isActive = event.id === selectedEventId;
    const eventWorkspacePath = getEventPagePath(event);
    // The selected card turns light; its summary is the dark part, tucked
    // behind the card's bottom edge (the card keeps its shape).
    const wrapClass = `${
      isActive ? "sc-button is-square" : "sc-button is-ghost is-square"
    } flex min-h-[88px] lg:min-h-[58px] w-full overflow-hidden shadow-none! hover:translate-y-0! hover:shadow-none! rounded-[var(--sc-radius-md)] p-0 relative z-10`;

    return (
      <div
        key={event.id}
        className={wrapClass}
        style={{ borderColor: isActive ? undefined : "rgba(255,255,255,0.9)" }}
      >
        <button
          type="button"
          // Choosing the selected event again closes its summary.
          onClick={() => handleSelectEvent(isActive ? null : event.id, tabKey)}
          className={`flex min-h-[88px] lg:min-h-[58px] flex-1 items-center justify-start bg-transparent px-4 text-left text-inherit transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${
            isActive
              ? "hover:bg-black/[0.06] focus-visible:ring-black/40"
              : "hover:bg-white/[0.06] focus-visible:ring-white/50"
          }`}
          aria-pressed={isActive}
          aria-expanded={isActive}
        >
          <span className="text-base font-semibold leading-tight">{event.name}</span>
        </button>
        {eventWorkspacePath ? (
          <Link
            to={eventWorkspacePath}
            // A selected card swaps to the light-green button
            // background, so the white divider/hover/ring used on
            // ghost cards would vanish against it — invert them to
            // dark so "Open" stays legible either way.
            //
            // text-inherit! (not plain text-inherit): theme.css sets
            // `a { color: var(--sc-accent-strong) }` unlayered, which
            // outranks Tailwind's layered utilities. The !important
            // flips that precedence and covers a:hover too; without
            // it the link renders bright green and vanishes against
            // a selected card.
            className={`flex min-h-[88px] lg:min-h-[58px] w-16 shrink-0 items-center justify-center border-l bg-transparent px-3 text-sm font-semibold uppercase tracking-[0.18em] text-inherit! transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${
              isActive
                ? "border-black/25 hover:bg-black/[0.10] focus-visible:ring-black/40"
                : "border-white/30 hover:bg-white/[0.10] focus-visible:ring-white/50"
            }`}
            aria-label={`Open ${event.name}`}
            title={`Open ${event.name}`}
          >
            Open
          </Link>
        ) : (
          <span
            className={`flex min-h-[88px] lg:min-h-[58px] w-16 shrink-0 items-center justify-center border-l px-3 text-sm font-semibold uppercase tracking-[0.18em] select-none ${
              isActive
                ? "border-black/15 text-black/30"
                : "border-white/10 text-ink-muted/40"
            }`}
          >
            Open
          </span>
        )}
      </div>
    );
  };

  // The cards in a grid; the selected event's summary opens in a full-width
  // row right after its card (dense flow pulls the next cards up beside it).
  const renderEventGrid = (list, tabKey = eventStatusTab) => (
    <div className="grid grid-flow-dense gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {list.map((event) => (
        <div key={event.id} className="self-start">
          {renderEventCard(event, tabKey)}
          {event.id === selectedEventId ? (
            <div className="sc-event-summary" role="region" aria-label={`${event.name} summary`}>
              <p className="sc-event-summary__meta">
                {[
                  `${formatDate(event.start_date)} - ${formatDate(event.end_date)}`,
                  event.location || "Location TBC",
                  divisionLabel,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <EventSummaryPanel eventId={event.id} compact />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );

  const online = useOnlineStatus(() => {
    if (!error) return;
    setError(null);
    setEventsByTab((prev) => ({ ...prev, [eventStatusTab]: null }));
  });
  // Offline with nothing to show: the loader says so instead of an error.
  const noConnection = !online && filteredEvents.length === 0 && Boolean(error || loading);
  const pageLoader = useMinimumLoading(Boolean((loading || autoSkipEmptyTabs) && filteredEvents.length === 0));

  return (
    <div className="pb-16 text-ink">
      <SectionShell as="main" className="space-y-4 sm:space-y-6 pt-6">
        {error && !noConnection && <div className="sc-alert is-error">{error}</div>}

        <div>
          <section className="sc-rule-section space-y-4 border-t-0! pt-0!" aria-label="Select an event">
            <SectionHeader
              title="Select an event"
              // With the filter panel open the tabs are hidden, so the close
              // button stays on the title's row on a phone.
              className={searchOpen ? "flex-row! items-center! justify-between!" : ""}
              action={
                <div className={`flex flex-col gap-2 sm:w-auto sm:items-end ${searchOpen ? "" : "w-full"}`}>
                  <div className={`flex items-center gap-2 sm:w-auto ${searchOpen ? "" : "w-full"}`}>
                  <div className={`grid flex-1 grid-cols-3 gap-2 sm:flex-none ${searchOpen ? "hidden" : ""}`}>
                    {[
                      { key: "current", label: "Active" },
                      { key: "past", label: "Past" },
                      { key: "upcoming", label: "Upcoming" },
                    ].map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => handleSelectEventStatusTab(tab.key)}
                        className={`${eventStatusTab === tab.key ? "sc-button" : "sc-button is-ghost"} min-w-0 justify-center rounded-2xl! px-3`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                    className={`${searchOpen ? "sc-button" : "sc-button is-ghost"} ml-auto shrink-0 justify-center rounded-2xl! px-3`}
                    aria-label={searchOpen ? "Close search" : "Search events"}
                    aria-expanded={searchOpen}
                    title={searchOpen ? "Close search" : "Search events"}
                  >
                    {searchOpen ? <CloseIcon /> : <SearchIcon />}
                  </button>
                  </div>
                </div>
              }
            />
            {searchOpen ? (
              <div className="space-y-3">
                <Input
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") closeSearch();
                  }}
                  placeholder="Search events"
                  aria-label="Search events"
                />
                {yearOptions.length > 0 ? (
                  <FilterRow label="Year" labelId="events-year-label">
                    <PillRadioGroup
                      labelId="events-year-label"
                      value={yearFilter}
                      onChange={setYearFilter}
                      options={[{ value: "", label: "All years" }, ...yearOptions.map((year) => ({ value: year, label: year }))]}
                    />
                  </FilterRow>
                ) : null}
                <FilterRow label="Status" labelId="events-status-label">
                  <PillRadioGroup
                    labelId="events-status-label"
                    value={timelineFilter}
                    onChange={setTimelineFilter}
                    options={[
                      { value: "", label: "Any" },
                      ...SEARCH_GROUPS.map((group) => ({ value: group.key, label: group.label })),
                    ]}
                  />
                </FilterRow>
                {categoryOptions.length > 0 ? (
                  <FilterRow label="Category" labelId="events-category-label">
                    <div role="group" aria-labelledby="events-category-label" className="sc-filter-pills">
                      {categoryOptions.map((category) => {
                        const on = categoryFilters.includes(category.key);
                        return (
                          <button
                            key={category.key}
                            type="button"
                            aria-pressed={on}
                            onClick={() => toggleCategory(category.key)}
                            className={`sc-filter-pill${on ? " is-on" : ""}`}
                          >
                            {category.label}
                            {on ? <CheckIcon /> : null}
                          </button>
                        );
                      })}
                    </div>
                  </FilterRow>
                ) : null}
                {locationOptions.length > 0 ? (
                  <FilterRow label="Location" labelId="events-location-label">
                    <Select
                      value={locationFilter}
                      onChange={(event) => setLocationFilter(event.target.value)}
                      aria-labelledby="events-location-label"
                      className="sm:max-w-xs"
                    >
                      <option value="">All locations</option>
                      {locationOptions.map((location) => (
                        <option key={location} value={location}>
                          {location}
                        </option>
                      ))}
                    </Select>
                  </FilterRow>
                ) : null}
              </div>
            ) : null}
            {searchActive ? (
              searchLoading || !searchGroups ? (
                <p className="py-4 text-center text-sm text-ink-muted">Searching events...</p>
              ) : searchGroups.length === 0 ? (
                <p className="py-4 text-center text-sm text-ink-muted">No events match your search.</p>
              ) : (
                <div className="space-y-4">
                  {searchGroups.map((group) => (
                    <section key={group.key} className="space-y-2">
                      <h3 className="text-base font-semibold text-ink">
                        {group.label} <span className="font-normal text-ink-muted">({group.events.length})</span>
                      </h3>
                      {renderEventGrid(group.events, group.key)}
                    </section>
                  ))}
                </div>
              )
            ) : pageLoader.active || noConnection ? (
              <PageLoading label="Loading events..." leaving={pageLoader.leaving} />
            ) : filteredEvents.length === 0 ? (
              <p className="py-4 text-center text-sm text-ink-muted">{EMPTY_TAB_MESSAGES[eventStatusTab]}</p>
            ) : (
              renderEventGrid(filteredEvents)
            )}
          </section>
        </div>
      </SectionShell>
    </div>
  );
}

/** A filter's label, with its choices beside it from 640px and under it on a phone. */
function FilterRow({ label, labelId, children }) {
  return (
    <div className="sc-filter-row">
      <span id={labelId} className="sc-filter-row__label">
        {label}
      </span>
      {children}
    </div>
  );
}

/** One choice of several as pills; arrows move it, and only the chosen pill is a tab stop. */
function PillRadioGroup({ labelId, value, onChange, options }) {
  const handleKeyDown = (event) => {
    const steps = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(event.key in steps)) return;
    event.preventDefault();
    const index = Math.max(0, options.findIndex((option) => option.value === value));
    const next = options[(index + steps[event.key] + options.length) % options.length];
    onChange(next.value);
    event.currentTarget.querySelector(`[data-value="${next.value}"]`)?.focus();
  };

  return (
    <div role="radiogroup" aria-labelledby={labelId} onKeyDown={handleKeyDown} className="sc-filter-pills is-scroll">
      {options.map((option) => (
        <button
          key={option.value || "any"}
          type="button"
          role="radio"
          data-value={option.value}
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          onClick={() => onChange(option.value)}
          className={`sc-filter-pill${value === option.value ? " is-on" : ""}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
