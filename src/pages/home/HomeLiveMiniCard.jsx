import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { HomeScoreboard } from "./HomeScoreboard";
import {
  buildMatchLink,
  describeLiveStatus,
  formatKickoff,
  formatMatchup,
  isMatchLive,
  teamName,
} from "./homeFormat";

/** The event name, hidden when one of its words is too wide to fit whole. */
function EventName({ name }) {
  const ref = useRef(null);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setClipped(element.scrollWidth > element.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [name]);

  return (
    <span ref={ref} className={`home-live-mini__event${clipped ? " is-clipped" : ""}`}>
      {name}
    </span>
  );
}

/**
 * A compact card beside or under the lead card in "Live now": the live tag
 * (or the scheduled start time), the event, the two teams with their scores
 * when live, and the field. The whole card is one link to the match.
 */
export function HomeLiveMiniCard({ match, liveEvent }) {
  if (!match) return null;
  const live = isMatchLive(match.status);
  return (
    <Link
      to={buildMatchLink(match.id)}
      className={`home-live-mini${live ? " is-live" : ""}`}
      aria-label={`${formatMatchup(match)} – match details`}
    >
      <span className="home-live-mini__top">
        {live ? (
          <span className="home-tag is-live is-compact">
            <span className="home-live-dot" aria-hidden="true" />
            {describeLiveStatus(match, liveEvent)}
          </span>
        ) : (
          <span className="home-live-mini__when">{formatKickoff(match.start_time)}</span>
        )}
        {match.event?.name ? <EventName name={match.event.name} /> : null}
      </span>
      {live ? (
        <HomeScoreboard match={match} size="sm" />
      ) : (
        <span className="home-scoreboard">
          <span className="home-scoreboard__team">{teamName(match.team_a, "TBC")}</span>
          <span className="home-vs">vs</span>
          <span className="home-scoreboard__team">{teamName(match.team_b, "TBC")}</span>
        </span>
      )}
      {match.venue?.name ? <span className="home-live-mini__meta">{match.venue.name}</span> : null}
    </Link>
  );
}
