import { Link } from "react-router-dom";
import { HomeSectionHeader } from "./HomeSectionHeader";

const ICON_PROPS = {
  width: 24,
  height: 24,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": "true",
};

// Worded the way South African players say it: fixtures, logs, squads, Ds.
const TILES = [
  {
    to: "/events",
    title: "Events",
    line: "Leagues, tournaments and logs",
    icon: (
      <svg {...ICON_PROPS}>
        <rect x="3.5" y="5" width="17" height="15" rx="2" />
        <path d="M3.5 10h17M8 3v4M16 3v4" />
      </svg>
    ),
  },
  {
    to: "/matches",
    title: "Matches",
    line: "Fixtures, live scores and results",
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M5 21V3.5" />
        <path d="M5 4.5c2.3-1.4 4.7-1.4 7 0s4.7 1.4 7 0v8.5c-2.3 1.4-4.7 1.4-7 0s-4.7-1.4-7 0" />
      </svg>
    ),
  },
  {
    to: "/teams",
    title: "Teams",
    line: "Squads and match history",
    icon: (
      <svg {...ICON_PROPS}>
        <circle cx="12" cy="8" r="3" />
        <path d="M6.5 19.5c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8" />
        <circle cx="5.5" cy="9.5" r="2.2" />
        <path d="M2 17.5c.4-2 1.7-3.2 3.5-3.4" />
        <circle cx="18.5" cy="9.5" r="2.2" />
        <path d="M22 17.5c-.4-2-1.7-3.2-3.5-3.4" />
      </svg>
    ),
  },
  {
    to: "/players",
    title: "Players",
    line: "Goals, assists and Ds",
    icon: (
      <svg {...ICON_PROPS}>
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
      </svg>
    ),
  },
  {
    to: "/community",
    title: "Community",
    line: "Clubs, rules and how to start",
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M12 21s-6.5-5.6-6.5-11A6.5 6.5 0 0 1 18.5 10c0 5.4-6.5 11-6.5 11z" />
        <circle cx="12" cy="10" r="2.3" />
      </svg>
    ),
  },
  {
    to: "/notifications",
    title: "Notifications",
    line: "Score alerts for your team",
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" />
        <path d="M10 20.5a2 2 0 0 0 4 0" />
      </svg>
    ),
  },
  {
    to: "/events",
    title: "Calendars",
    line: "An event's fixtures on your phone",
    icon: (
      <svg {...ICON_PROPS}>
        <rect x="3.5" y="5" width="17" height="15" rx="2" />
        <path d="M3.5 10h17M8 3v4M16 3v4M9 15l2 2 4-4" />
      </svg>
    ),
  },
  {
    to: "/admin/scrimmage",
    title: "Scrimmage",
    line: "Score a practice or social game",
    icon: (
      <svg {...ICON_PROPS}>
        <circle cx="12" cy="13.5" r="7" />
        <path d="M12 13.5V10M10 3h4M18.5 6.5l1.5-1.5" />
      </svg>
    ),
  },
  {
    to: "/user",
    title: "Profile",
    line: "Your details and follows",
    icon: (
      <svg {...ICON_PROPS}>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
        <circle cx="9.5" cy="11" r="2.2" />
        <path d="M6 16c.5-1.7 1.8-2.6 3.5-2.6s3 .9 3.5 2.6M15 10h3M15 13h3" />
      </svg>
    ),
  },
  {
    to: "/user/api",
    title: "Open data",
    line: "A free API for club websites",
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5l-3 14" />
      </svg>
    ),
  },
];

/** Every part of StallCount in one grid of tiles, at the foot of the home page. */
export function HomeEverythingGrid() {
  return (
    <section className="home-section" aria-labelledby="home-everything-title">
      <HomeSectionHeader
        id="home-everything-title"
        title="Everything you need to play"
        description="Fixtures, logs, live scores and squads, from social leagues to Nationals."
      />
      <ul className="home-everything">
        {TILES.map((tile) => (
          <li key={tile.title}>
            <Link to={tile.to} className="home-everything__tile">
              <span className="home-everything__icon">{tile.icon}</span>
              <span className="home-everything__title">{tile.title}</span>
              <span className="home-everything__line">{tile.line}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
