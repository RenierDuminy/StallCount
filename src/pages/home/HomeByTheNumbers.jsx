import { HomeSectionHeader } from "./HomeSectionHeader";
import { formatCount } from "./homeFormat";

const TILES = [
  { key: "events", label: "Events" },
  { key: "teams", label: "Teams" },
  { key: "players", label: "Players" },
  { key: "matchesPlayed", label: "Matches played" },
  { key: "points", label: "Points scored" },
  { key: "spiritScores", label: "Spirit scores" },
];

/**
 * Site-wide totals as a row of tiles. Until the counts arrive each tile keeps
 * its size with an empty bar; a count that failed to load shows a dash.
 */
export function HomeByTheNumbers({ stats, loaded }) {
  const since = loaded && stats?.firstYear ? `Every event run on StallCount since ${stats.firstYear}.` : null;

  return (
    <section className="home-section" aria-labelledby="home-numbers-title">
      <HomeSectionHeader id="home-numbers-title" title="So far" description={since} />
      <ul className="home-numbers" aria-busy={!loaded}>
        {TILES.map((tile) => {
          const value = stats?.[tile.key];
          return (
            <li key={tile.key} className="home-numbers__tile">
              {loaded ? (
                <span className="home-numbers__value">{value > 0 ? formatCount(value) : "–"}</span>
              ) : (
                <span className="home-skeleton__bar is-short home-numbers__pending" aria-hidden="true" />
              )}
              <span className="home-numbers__label">{tile.label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
