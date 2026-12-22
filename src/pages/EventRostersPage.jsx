import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Field, SectionShell, Select } from "../components/ui/primitives";
import ScrollEdgeFades from "../components/ScrollEdgeFades";
import { getEventRosterDivisions } from "../services/leagueService";
import { getEventRosters } from "../services/playerService";
import { EVENT_SECTIONS } from "./eventWorkspaces";
import { useEventSectionRoute } from "./eventRouteHooks";
import { usePageMeta, withSiteName } from "../utils/pageMeta";
import { playerPath, teamPath } from "../utils/links";
import { describePublicError } from "../utils/errorMessages";

export default function EventRostersPage() {
  // `/events/<slug>/rosters`: the event comes from the slug (the division is a filter, so it stays a query
  // parameter (`?divisionId=`).
  const { event: routeEvent, element: routeElement } = useEventSectionRoute(EVENT_SECTIONS.ROSTERS);
  const selectedEventId = routeElement ? "" : routeEvent?.id || "";
  usePageMeta(
    routeEvent?.name
      ? { title: withSiteName(`Team rosters – ${routeEvent.name}`), description: `${routeEvent.name}. Team rosters for this event, by division.` }
      : null,
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const initialDivisionId = searchParams.get("divisionId") || "";
  const [divisions, setDivisions] = useState([]);
  const [selectedDivisionId, setSelectedDivisionId] = useState(initialDivisionId);
  const [rosters, setRosters] = useState([]);
  const [loadingDivisions, setLoadingDivisions] = useState(false);
  const [loadingRosters, setLoadingRosters] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!selectedEventId) return;
    setSearchParams(selectedDivisionId ? { divisionId: selectedDivisionId } : {}, { replace: true });
  }, [selectedEventId, selectedDivisionId, setSearchParams]);

  useEffect(() => {
    // No event yet (the slug is still resolving): keep `?divisionId=`.
    if (!selectedEventId) {
      setDivisions([]);
      return;
    }

    let ignore = false;
    async function loadDivisions() {
      setLoadingDivisions(true);
      setError("");
      try {
        const list = await getEventRosterDivisions(selectedEventId);
        if (!ignore) {
          setDivisions(list || []);
        }
      } catch (err) {
        if (!ignore) {
          setError(describePublicError(err, "the divisions"));
          setDivisions([]);
          setSelectedDivisionId("");
        }
      } finally {
        if (!ignore) {
          setLoadingDivisions(false);
        }
      }
    }
    loadDivisions();
    return () => {
      ignore = true;
    };
  }, [selectedEventId]);

  useEffect(() => {
    // Only judge the division once this event's divisions have arrived.
    if (loadingDivisions || !selectedDivisionId || !divisions.length) {
      return;
    }
    if (!divisions.some((division) => division.id === selectedDivisionId)) {
      setSelectedDivisionId("");
    }
  }, [divisions, loadingDivisions, selectedDivisionId]);

  useEffect(() => {
    if (!selectedEventId) {
      setRosters([]);
      return;
    }
    let ignore = false;
    async function loadRosters() {
      setLoadingRosters(true);
      setError("");
      try {
        const list = await getEventRosters(selectedEventId);
        if (!ignore) {
          setRosters(list || []);
        }
      } catch (err) {
        if (!ignore) {
          setError(describePublicError(err, "the rosters"));
          setRosters([]);
        }
      } finally {
        if (!ignore) {
          setLoadingRosters(false);
        }
      }
    }
    loadRosters();
    return () => {
      ignore = true;
    };
  }, [selectedEventId]);

  const selectedDivision = divisions.find((division) => division.id === selectedDivisionId) || null;

  const selectedDivisionTeamIds = useMemo(
    () => new Set(selectedDivision?.teamIds || []),
    [selectedDivision],
  );

  const groupedTeams = useMemo(() => {
    const map = new Map();
    rosters.forEach((entry) => {
      const teamId = entry.team?.id || entry.team_id;
      if (!teamId) return;
      if (selectedDivisionId && !selectedDivisionTeamIds.has(teamId)) return;
      if (!map.has(teamId)) {
        map.set(teamId, {
          teamId,
          name: entry.team?.name || "Team",
          shortName: entry.team?.short_name || null,
          players: [],
        });
      }
      const roster = map.get(teamId);
      roster.players.push({
        id: entry.id,
        playerId: entry.player?.id || entry.player_id || null,
        name: entry.player?.name || "Player",
        jersey: entry.player?.jersey_number ?? null,
        gender: entry.player?.gender_code ?? null,
        isCaptain: Boolean(entry.is_captain),
        isSpiritCaptain: Boolean(entry.is_spirit_captain),
      });
    });

    const getRoleRank = (player) => {
      if (player.isCaptain) return 0;
      if (player.isSpiritCaptain) return 1;
      return 2;
    };

    const teams = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
    teams.forEach((team) => {
      team.players.sort((a, b) => {
        const rankDiff = getRoleRank(a) - getRoleRank(b);
        if (rankDiff !== 0) {
          return rankDiff;
        }
        return a.name.localeCompare(b.name);
      });
    });
    return teams;
  }, [rosters, selectedDivisionId, selectedDivisionTeamIds]);

  const maxPlayers = groupedTeams.reduce((max, team) => Math.max(max, team.players.length), 0);
  const visibleRosterAssignmentCount = groupedTeams.reduce(
    (total, team) => total + team.players.length,
    0,
  );

  if (routeElement) return routeElement;

  return (
    <div className="min-h-screen pb-16 text-ink">
      {/* No cards: the title band, then the content straight on the page.
          Written with the sc-theme-* classes, so it follows the theme. */}
      <div className="sc-theme-band">
        {/* Compact header: title and one details line, then the two pickers
            side by side from 640px. No back button: the phone's own back
            gesture or button does that. */}
        <SectionShell as="header" className="w-full max-w-none space-y-2 py-2 sm:py-3 lg:px-6! xl:px-6!">
          <h1 className="text-h2 font-semibold text-ink">Rosters</h1>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,16rem)]">
            <Field label="Division" htmlFor="event-division-filter">
              <Select
                id="event-division-filter"
                value={selectedDivisionId}
                onChange={(event) => setSelectedDivisionId(event.target.value)}
                disabled={!selectedEventId || loadingDivisions || divisions.length === 0}
              >
                <option value="">All divisions</option>
                {divisions.map((division) => (
                  <option key={division.id} value={division.id}>
                    {division.level ? `${division.name} - ${division.level}` : division.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {error ? <div className="sc-alert is-error">{error}</div> : null}
        </SectionShell>
      </div>

      <SectionShell as="main" className="w-full max-w-none space-y-2 py-2 sm:py-3 px-0! sm:px-0! lg:px-0! xl:px-0!">
        <section className="min-w-0 space-y-2">
          {selectedEventId ? (
            <p className="px-3 text-sm text-ink-muted sm:px-6">
              {`${groupedTeams.length} teams · ${visibleRosterAssignmentCount} players${selectedDivision ? ` in ${selectedDivision.name}` : ""}`}
            </p>
          ) : null}

          {loadingRosters ? (
            <p className="py-6 text-center text-sm text-ink-muted">
              Loading rosters...
            </p>
          ) : !selectedEventId ? (
            <p className="py-6 text-center text-sm text-ink-muted">
              Choose an event to see its rosters.
            </p>
          ) : groupedTeams.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-muted">
              {selectedDivisionId
                ? "No roster entries were found for this division."
                : "No roster entries were found for this event."}
            </p>
          ) : (
            <ScrollEdgeFades>
              <table className="w-full table-auto border-y border-border text-left text-sm text-ink">
                <thead>
                  <tr className="bg-surface-muted text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    {groupedTeams.map((team) => (
                      <th key={team.teamId} className="border-b border-border px-3 py-2 text-center whitespace-nowrap">
                        <div className="text-sm font-semibold text-ink">
                          <Link to={teamPath(team.teamId, { eventId: selectedEventId })} className="text-inherit! hover:text-inherit!">
                            {team.name}
                          </Link>
                        </div>
                        {team.shortName && (
                          <div className="text-xs uppercase tracking-wide text-ink-muted">
                            {team.shortName}
                          </div>
                        )}
                        <div className="text-xs font-normal normal-case tracking-normal text-ink-muted">
                          {team.players.length} {team.players.length === 1 ? "player" : "players"}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: maxPlayers }).map((_, rowIndex) => (
                    <tr key={rowIndex}>
                      {groupedTeams.map((team) => {
                        const player = team.players[rowIndex];
                        return (
                          <td
                            key={`${team.teamId}-${rowIndex}`}
                            className="border-x border-border px-3 py-1.5 align-top whitespace-nowrap"
                          >
                            {player ? (
                              <RosterPlayerCard player={player} eventId={selectedEventId} />
                            ) : (
                              <span className="text-xs text-ink-muted"></span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollEdgeFades>
          )}
        </section>
      </SectionShell>
    </div>
  );
}

function RosterPlayerCard({ player, eventId }) {
  const jerseyLabel = typeof player.jersey === "number" ? `#${player.jersey}` : null;
  const profilePath = player.playerId
    ? eventId
      ? playerPath(player.playerId, { eventId })
      : playerPath(player.playerId)
    : null;
  const genderLabel = player.gender || "--";
  const tags = [];
  if (player.isCaptain) {
    tags.push({ label: "C", title: "Captain" });
  }
  if (player.isSpiritCaptain) {
    tags.push({ label: "SC", title: "Spirit captain" });
  }
  return (
    <div className="flex flex-nowrap items-center gap-2 text-sm font-semibold text-ink">
      {tags.length > 0 && (
        <div className="flex flex-nowrap gap-1">
          {tags.map((tag) => (
            <span
              key={tag.label}
              title={tag.title}
              className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold uppercase tracking-wide"
              style={{
                background: "var(--sc-accent)",
                color: "var(--sc-button-ink)",
                borderColor: "var(--sc-accent-strong)",
              }}
            >
              {tag.label}
            </span>
          ))}
        </div>
      )}
      {profilePath ? (
        <Link to={profilePath} className="sc-theme-link">
          {player.name}
        </Link>
      ) : (
        <span>{player.name}</span>
      )}
      <span className="text-xs font-normal text-ink">({genderLabel})</span>
      {jerseyLabel && (
        <span className="text-xs font-normal text-ink">{jerseyLabel}</span>
      )}
    </div>
  );
}
