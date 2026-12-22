import { Link } from "react-router-dom";
import { matchPath, playerPath, teamPath } from "../../utils/links";
import { formatPlayerLabel } from "../../utils/playerList";
import { formatSpiritScore } from "../../utils/spirit";
import { getEventPagePath } from "../eventWorkspaces";
import { HomeSectionHeader } from "./HomeSectionHeader";
import { formatDateRange, teamName } from "./homeFormat";

/** The event's name, centred, with its location then dates small beneath. */
function RecapEventName({ event }) {
  const place = [event.location, formatDateRange(event.start_date, event.end_date)].filter(Boolean).join(" · ");
  return (
    <div className="home-recap-event">
      <p className="home-recap-event__name">{event.name || "Latest event"}</p>
      {place ? <p className="home-recap-event__place">{place}</p> : null}
    </div>
  );
}

// Teams listed per division in the phone recap.
const COMPACT_TEAMS = 5;

/**
 * The off-season recap of the most recent event (api/_lib/homeRecap.js):
 * a champion card per division, the event's highlights (spirit award, top
 * scorer, most assists), then every division's key matches beside its final
 * standings, divisions one under the other.
 */
export function HomeRecap({ recap, compact = false }) {
  const event = recap?.event;
  const divisions = recap?.divisions ?? [];
  if (!event || divisions.length === 0) return null;

  const eventId = event.id;
  const several = divisions.length > 1;
  const champions = divisions.filter((division) => division.champion);

  // A smaller recap on a phone: the top five of each division with the
  // champion standing out, then the highlights. No champion cards or key matches.
  if (compact) {
    return (
      <section className="home-section" aria-labelledby="home-recap-title">
        <HomeSectionHeader
          id="home-recap-title"
          title="Latest event"
          action={{ to: getEventPagePath(event), label: "Event page" }}
        />
        <RecapEventName event={event} />
        <h3 className="home-card-list__heading">Final standings</h3>
        <div className="home-recap-stack">
          {divisions.map((division) => {
            // Said per division: only one that is cut says so.
            const cut = division.standings.length > COMPACT_TEAMS;
            const heading = several
              ? `${division.name}${cut ? ` (top ${COMPACT_TEAMS})` : ""}`
              : cut
                ? `Top ${COMPACT_TEAMS}`
                : null;
            return (
            <div key={division.id}>
              {heading ? <h4 className="home-recap-division">{heading}</h4> : null}
              <Standings rows={division.standings.slice(0, COMPACT_TEAMS)} eventId={eventId} champion />
            </div>
            );
          })}
        </div>
        <Highlights divisions={divisions} leaders={recap.leaders} several={several} eventId={eventId} compact />
      </section>
    );
  }

  return (
    <section className="home-section is-long" aria-labelledby="home-recap-title">
      <HomeSectionHeader
        id="home-recap-title"
        title="Latest event"
        action={{ to: getEventPagePath(event), label: "Event page" }}
      />
      <RecapEventName event={event} />

      {champions.length > 0 ? (
        <div className={`home-recap-champions${champions.length > 1 ? " is-multi" : ""}`}>
          {champions.map((division) => (
            <ChampionCard key={division.id} division={division} several={several} eventId={eventId} />
          ))}
        </div>
      ) : null}

      <Highlights divisions={divisions} leaders={recap.leaders} several={several} eventId={eventId} />

      <div className="home-recap-grid">
        <div className="min-w-0">
          <h3 className="home-card-list__heading">Key matches</h3>
          <div className="home-recap-stack">
            {divisions
              .filter((division) => division.key_matches.length > 0)
              .map((division) => (
                <div key={division.id}>
                  {several ? <h4 className="home-recap-division">{division.name}</h4> : null}
                  <ul className="home-recap-list">
                    {division.key_matches.map((match) => (
                      <li key={match.id}>
                        <KeyMatchRow match={match} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </div>
        </div>
        <div className="min-w-0">
          <h3 className="home-card-list__heading">Final standings</h3>
          <div className="home-recap-stack">
            {divisions.map((division) => (
              <div key={division.id}>
                {several ? <h4 className="home-recap-division">{division.name}</h4> : null}
                <Standings rows={division.standings} eventId={eventId} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// A cup on a stem and base, with handles (the standard trophy outline).
const TROPHY_ICON = (
  <svg
    width="26"
    height="26"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </svg>
);

/** Which side won a key match: "a", "b" or null (a draw or no score). */
function winnerSide(match) {
  if (match.forfeit_winner) return match.forfeit_winner;
  if (typeof match.score_a !== "number" || typeof match.score_b !== "number") return null;
  if (match.score_a === match.score_b) return null;
  return match.score_a > match.score_b ? "a" : "b";
}

function ChampionCard({ division, several, eventId }) {
  const champion = division.champion;
  const final = division.key_matches.find((match) => match.id === division.champion_final_match_id) || null;
  const record = division.standings[0];
  let detail = null;
  if (final) {
    const championIsA = final.team_a?.id === champion.id;
    const opponent = championIsA ? final.team_b : final.team_a;
    const scored = typeof final.score_a === "number" && typeof final.score_b === "number";
    const score = scored
      ? ` ${championIsA ? final.score_a : final.score_b}–${championIsA ? final.score_b : final.score_a}`
      : "";
    detail = (
      <Link to={matchPath(final.id)} className="home-recap-champion__detail">
        {`Beat ${teamName(opponent, "TBC")}${score} in the final`}
        <span aria-hidden="true"> →</span>
      </Link>
    );
  } else if (record) {
    detail = (
      <span className="home-recap-champion__detail">{`Finished first with a ${record.wins}–${record.losses} record`}</span>
    );
  }

  return (
    <div className="home-recap-champion">
      <span className="home-recap-champion__icon">{TROPHY_ICON}</span>
      <div className="min-w-0">
        <p className="home-recap-champion__label">{several ? `${division.name} champions` : "Champions"}</p>
        <Link to={teamPath(champion.id, { eventId })} className="home-recap-champion__name">
          {teamName(champion, "Team")}
        </Link>
        {detail}
      </div>
    </div>
  );
}

function TeamLink({ team, eventId }) {
  if (!team?.id) return <span>{teamName(team, "Team")}</span>;
  return (
    <Link to={teamPath(team.id, { eventId })} className="home-recap-link">
      {teamName(team, "Team")}
    </Link>
  );
}

function joinNodes(nodes) {
  return nodes.flatMap((node, index) => {
    if (index === 0) return [node];
    const separator = index === nodes.length - 1 ? " and " : ", ";
    return [<span key={`sep-${index}`}>{separator}</span>, node];
  });
}

/** Spirit award, top scorer and most assists, as three blocks side by side. */
function Highlights({ divisions, leaders, several, eventId, compact = false }) {
  const spirit = divisions.filter((division) => division.spirit);
  const blocks = [];

  if (spirit.length) {
    blocks.push(
      <div key="spirit" className={`home-recap-highlight${compact ? " is-player is-spirit" : ""}`}>
        <p className="home-recap-highlight__label">Spirit award</p>
        {spirit.map((division) => (
          <p key={division.id} className="home-recap-highlight__value home-recap-highlight__spirit">
            {several ? <span>{`${division.name} – `}</span> : null}
            {joinNodes(division.spirit.teams.map((team) => <TeamLink key={team.id} team={team} eventId={eventId} />))}
            <span className="home-recap-highlight__nowrap">
              {` (average ${formatSpiritScore(division.spirit.total)})`}
            </span>
          </p>
        ))}
      </div>,
    );
  }

  [
    ["goals", "Top scorer", "goal"],
    ["assists", "Most assists", "assist"],
    // Goals + assists: the phone recap only (the recap data may predate it).
    ...(compact ? [["points", "Goals + assists", "combined"]] : []),
  ].forEach(([key, label, unit]) => {
    const leader = leaders?.[key];
    if (!leader) return;
    const names = joinNodes(
      leader.players.map(({ player }) => (
        <Link key={player.id} to={playerPath(player.id, { eventId })} className="home-recap-link">
          {formatPlayerLabel(player)}
        </Link>
      )),
    );
    const unitLabel = `${unit === "combined" || leader.value === 1 ? unit : `${unit}s`}${leader.players.length > 1 ? " each" : ""}`;
    const team = leader.players.length === 1 ? leader.players[0].team?.name : null;

    // Phone: centred, as metric / name / figure / "for team".
    if (compact) {
      blocks.push(
        <div key={key} className="home-recap-highlight is-player">
          <p className="home-recap-highlight__label">{label}</p>
          <p className="home-recap-highlight__value">{names}</p>
          <p className="home-recap-highlight__figure">
            <span className="home-recap-highlight__stat">{leader.value}</span>
            {` ${unitLabel}`}
          </p>
          {team ? <p className="home-recap-highlight__team">{`for ${team}`}</p> : null}
        </div>,
      );
      return;
    }

    blocks.push(
      <div key={key} className="home-recap-highlight">
        <p className="home-recap-highlight__label">{label}</p>
        <p className="home-recap-highlight__value">{names}</p>
        <p className="home-recap-highlight__sub">
          <span className="home-recap-highlight__stat">{leader.value}</span>
          {` ${unitLabel}`}
          {team ? ` · ${team}` : ""}
        </p>
      </div>,
    );
  });

  if (!blocks.length) return null;
  return <div className={`home-recap-highlights${compact ? " is-compact" : ""}`}>{blocks}</div>;
}

/** One game: its stage, then both teams with the winner in bold. */
function KeyMatchRow({ match }) {
  const winner = winnerSide(match);
  const side = (key) => (winner === key ? "is-winner" : winner ? "is-loser" : "");
  const scored = typeof match.score_a === "number" && typeof match.score_b === "number";
  return (
    <Link to={matchPath(match.id)} className="home-recap-match">
      {match.label ? <span className="home-recap-match__label">{match.label}</span> : null}
      <span className="home-recap-match__line">
        <span className={`home-recap-match__team ${side("a")}`}>{teamName(match.team_a, "TBC")}</span>
        <span className="home-recap-match__score">
          {scored ? (
            <>
              <span className={side("a")}>{match.score_a}</span>–<span className={side("b")}>{match.score_b}</span>
            </>
          ) : (
            "Forfeit"
          )}
        </span>
        <span className={`home-recap-match__team is-right ${side("b")}`}>{teamName(match.team_b, "TBC")}</span>
      </span>
    </Link>
  );
}

/** A ranked list: the top three stand out, the champion most. */
function Standings({ rows, eventId, champion = false }) {
  return (
    <ol className="home-recap-standings">
      {rows.map((row) => {
        const place = Number.parseInt(row.rank, 10);
        const podium = place >= 1 && place <= 3 ? ` is-podium is-place-${place}` : "";
        const winner = champion && place === 1 ? " is-champion" : "";
        return (
          <li key={row.team.id} className={`home-recap-standing${podium}${winner}`}>
            <span className="home-recap-standing__rank">{row.rank}</span>
            <TeamLink team={row.team} eventId={eventId} />
            <span className="home-recap-standing__record">{`${row.wins}–${row.losses}`}</span>
          </li>
        );
      })}
    </ol>
  );
}
