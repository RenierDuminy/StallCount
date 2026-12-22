import { memo } from "react";
import { Link } from "react-router-dom";
import { Panel } from "../../components/ui/primitives";
import { getEventPagePath } from "../eventWorkspaces";
import {
  buildMatchLink,
  compareByLoggedStart,
  compareByStartTime,
  describeLiveStatus,
  formatClockTime,
  formatDateRange,
  formatDayLabel,
  formatEventType,
  formatMatchup,
  formatScore,
  isMatchLive,
  teamName,
  toTime,
} from "./homeFormat";

const DAY_MS = 24 * 60 * 60 * 1000;
// Games listed on an event's card; the footer counts the rest.
const MATCHES_PER_EVENT = 4;
const PAST_EVENTS_SHOWN = 3;

function eventHref(event, statusTab) {
  const searchParams = new URLSearchParams({ eventId: event.id, status: statusTab });
  return getEventPagePath(event) || `/events?${searchParams.toString()}`;
}

function startOfDay(ms) {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function isToday(value) {
  const ms = toTime(value);
  return ms !== null && startOfDay(ms) === startOfDay(Date.now());
}

/** "Day 2" of an event under way, from its start date; null when undated. */
function eventDayNumber(event) {
  const start = toTime(event?.start_date);
  if (start === null) return null;
  const day = Math.round((startOfDay(Date.now()) - startOfDay(start)) / DAY_MS) + 1;
  return day >= 1 ? day : null;
}

function eventInitials(name) {
  return (name || "")
    .split(/\s+/)
    .filter((word) => /^[A-Za-z]/.test(word))
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");
}

function MatchStatus({ match }) {
  if (isMatchLive(match.status)) {
    return (
      <span className="home-tag is-live is-compact">
        <span className="home-live-dot" aria-hidden="true" />
        {describeLiveStatus(match, null)}
      </span>
    );
  }
  const when = isToday(match.start_time)
    ? formatClockTime(match.start_time)
    : toTime(match.start_time) === null
      ? "TBC"
      : `${formatDayLabel(match.start_time)} ${formatClockTime(match.start_time)}`;
  return <span className="home-event-live__when">{when}</span>;
}

/**
 * An event on now: its name and dates, its next few games (live first, then
 * by start time) as one row each, and a footer with the counts and a link to
 * the full schedule.
 */
const HomeLiveEventCard = memo(function HomeLiveEventCard({ event, matches }) {
  const href = eventHref(event, "active");
  const live = matches.filter((match) => isMatchLive(match.status)).sort(compareByLoggedStart);
  const pending = matches.filter((match) => !isMatchLive(match.status)).sort(compareByStartTime);
  const rows = [...live, ...pending];
  const todayCount = rows.filter((match) => isMatchLive(match.status) || isToday(match.start_time)).length;
  const day = eventDayNumber(event);
  const meta = [event.location, formatDateRange(event.start_date, event.end_date), day ? `Day ${day}` : null]
    .filter(Boolean)
    .join(" · ");
  const more = rows.length - MATCHES_PER_EVENT;

  return (
    <li className="home-event-live">
      <Link to={href} className="home-event-live__head">
        <span className="home-event-live__mark" aria-hidden="true">
          {eventInitials(event.name)}
        </span>
        <span className="home-row__body">
          <span className="home-list-card__title font-semibold text-ink">{event.name}</span>
          <span className="text-xs font-semibold text-ink-muted">{meta}</span>
        </span>
        <span className="home-tag is-compact">
          <span className="home-live-dot" aria-hidden="true" />
          On now
        </span>
      </Link>
      {rows.length > 0 ? (
        <ul className="home-event-live__matches">
          {rows.slice(0, MATCHES_PER_EVENT).map((match) => (
            <li key={match.id}>
              <Link
                to={buildMatchLink(match.id)}
                className="home-event-live__match"
                aria-label={`${formatMatchup(match)} – match details`}
              >
                <span className="home-event-live__team is-a">{teamName(match.team_a, "TBC")}</span>
                <span className={`home-event-live__score${isMatchLive(match.status) ? " is-live" : ""}`}>
                  {isMatchLive(match.status)
                    ? `${formatScore(match.score_a)} – ${formatScore(match.score_b)}`
                    : "vs"}
                </span>
                <span className="home-event-live__team">{teamName(match.team_b, "TBC")}</span>
                <MatchStatus match={match} />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <Link to={href} className="home-event-live__foot">
        <span>
          {live.length} {live.length === 1 ? "game" : "games"} live · {todayCount} today
          {more > 0 ? ` · ${more} more` : ""}
        </span>
        <span>
          Full schedule<span aria-hidden="true"> →</span>
        </span>
      </Link>
    </li>
  );
});

const HomeEventCard = memo(function HomeEventCard({ event, statusTab }) {
  const meta = [formatDateRange(event.start_date, event.end_date), event.location].filter(Boolean).join(" · ");
  const type = formatEventType(event.type);

  return (
    <li>
      <Panel as={Link} to={eventHref(event, statusTab)} variant="tinted" className="home-list-card">
        <span className="home-row__body">
          <span className="home-list-card__title font-semibold text-ink">{event.name}</span>
          <span className="text-xs font-semibold text-ink-muted">{meta}</span>
        </span>
        {type ? (
          <span className="shrink-0 text-xs font-semibold uppercase tracking-wide text-ink-muted">{type}</span>
        ) : null}
      </Panel>
    </li>
  );
});

function EventGroup({ label, children }) {
  return (
    <div className="min-w-0">
      <h3 className="home-card-list__heading">{label}</h3>
      <ul className="home-card-list__items">{children}</ul>
    </div>
  );
}

/**
 * Events in two columns: on now (each with its games) on the left, coming
 * soon on the right. With nothing on now, the left column lists the events
 * that finished most recently instead, so the block is never half empty.
 * On a phone the columns stack in the same order.
 */
export function HomeEventList({ activeEvents, upcomingEvents, pastEvents = [], openMatches = [] }) {
  const matchesByEvent = new Map();
  openMatches.forEach((match) => {
    const eventId = match?.event_id || match?.event?.id;
    if (!eventId) return;
    if (!matchesByEvent.has(eventId)) matchesByEvent.set(eventId, []);
    matchesByEvent.get(eventId).push(match);
  });

  const recentPast = activeEvents.length === 0 ? pastEvents.slice(0, PAST_EVENTS_SHOWN) : [];
  const hasLeft = activeEvents.length > 0 || recentPast.length > 0;
  const hasRight = upcomingEvents.length > 0;

  return (
    <div className="home-card-list">
      {hasLeft || hasRight ? (
        <div className={`home-events-grid${hasLeft && hasRight ? " has-two" : ""}`}>
          {activeEvents.length > 0 ? (
            <EventGroup label="On now">
              {activeEvents.map((event) => (
                <HomeLiveEventCard key={event.id} event={event} matches={matchesByEvent.get(event.id) || []} />
              ))}
            </EventGroup>
          ) : recentPast.length > 0 ? (
            <EventGroup label="Recently finished">
              {recentPast.map((event) => (
                <HomeEventCard key={event.id} event={event} statusTab="past" />
              ))}
            </EventGroup>
          ) : null}
          {hasRight ? (
            <EventGroup label="Coming soon">
              {upcomingEvents.map((event) => (
                <HomeEventCard key={event.id} event={event} statusTab="upcoming" />
              ))}
            </EventGroup>
          ) : null}
        </div>
      ) : (
        <p className="home-card-list__empty">No events on the calendar right now.</p>
      )}
      <div className="home-card-list__footer">
        <Link to="/events?status=past" className="home-see-all">
          Past events<span aria-hidden="true">→</span>
        </Link>
      </div>
    </div>
  );
}
