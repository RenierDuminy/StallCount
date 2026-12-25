import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import BulkRosterResults from "../../components/bulkRoster/BulkRosterResults";
import { normaliseName, parsePastedRows } from "../../components/bulkRoster/bulkRosterMatch";
import {
  addPlayerToRoster,
  getEventRosters,
  getPlayerDirectory,
  getPlayerIdsWithBirthday,
  upsertPlayer,
} from "../../services/playerService";
import { getTeamsLinkedToEvent } from "../../services/teamService";
import { formatPlayerLabel } from "../../utils/playerList";

const EMPTY_CREATE = { name: "", teamId: "", gender: "", birthday: "", jersey: "" };

/**
 * Tournament director: paste a list of players with their teams and put them
 * on this event's rosters. Uses the same matching and green / yellow / red
 * results as the captain's roster search (src/components/bulkRoster), with a
 * team per row. Replaced the strict importer on Event access (2026-12-23).
 */
export default function BulkRosterDialog({ eventId, eventName, onClose }) {
  const [teams, setTeams] = useState([]);
  const [directory, setDirectory] = useState([]);
  const [eventRosters, setEventRosters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [text, setText] = useState("");
  const [rows, setRows] = useState([]);
  const [searchedText, setSearchedText] = useState("");

  const [selection, setSelection] = useState([]); // [{ playerId, teamId }]
  const [creating, setCreating] = useState(null); // EMPTY_CREATE shape while open
  const [createError, setCreateError] = useState("");
  const [createSaving, setCreateSaving] = useState(false);

  const [adding, setAdding] = useState(false);
  const [addResult, setAddResult] = useState(null); // { added, failures: [{ label, message }] }

  const loadRosters = useCallback(async () => {
    setEventRosters((await getEventRosters(eventId)) ?? []);
  }, [eventId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getTeamsLinkedToEvent(eventId), getPlayerDirectory(), getEventRosters(eventId)])
      .then(([teamRows, directoryRows, rosterRows]) => {
        if (cancelled) return;
        setTeams([...(teamRows ?? [])].sort((a, b) => String(a.name).localeCompare(String(b.name))));
        setDirectory(directoryRows ?? []);
        setEventRosters(rosterRows ?? []);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Unable to load the event's teams and players.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  const teamByPlayer = useMemo(() => {
    const map = new Map();
    eventRosters.forEach((entry) => {
      if (entry.player?.id && entry.team_id) map.set(entry.player.id, entry.team_id);
    });
    return map;
  }, [eventRosters]);
  const rosteredTeamOf = useCallback((playerId) => teamByPlayer.get(playerId) || null, [teamByPlayer]);

  const playerById = useMemo(() => new Map(directory.map((player) => [player.id, player])), [directory]);
  const teamById = useMemo(() => new Map(teams.map((team) => [team.id, team])), [teams]);
  const selectedIds = useMemo(() => selection.map((pick) => pick.playerId), [selection]);
  const listSearched = rows.length > 0 && searchedText === text;

  function addPicks(picks) {
    setSelection((previous) => {
      const next = previous.filter((pick) => !picks.some((item) => item.playerId === pick.playerId));
      return [...next, ...picks.filter((pick) => pick.playerId && pick.teamId && !teamByPlayer.has(pick.playerId))];
    });
    setAddResult(null);
  }

  function togglePick(playerId, teamId) {
    if (selectedIds.includes(playerId)) {
      setSelection((previous) => previous.filter((pick) => pick.playerId !== playerId));
    } else {
      addPicks([{ playerId, teamId }]);
    }
  }

  function handleSearch() {
    setRows(parsePastedRows(text, teams));
    setSearchedText(text);
    setAddResult(null);
  }

  function handleClear() {
    setText("");
    setRows([]);
    setSearchedText("");
  }

  async function handleCreate(event) {
    event.preventDefault();
    const name = creating.name.trim().replace(/\s+/g, " ");
    if (!name || !creating.gender || !creating.birthday) {
      setCreateError("Name, gender and date of birth are required.");
      return;
    }
    setCreateSaving(true);
    setCreateError("");
    try {
      // A player with this name and date of birth already exists: use them
      // rather than creating a duplicate.
      const bornThatDay = await getPlayerIdsWithBirthday(creating.birthday);
      const existing = directory.find(
        (player) => bornThatDay.has(player.id) && normaliseName(player.name) === normaliseName(name),
      );
      const jersey = creating.jersey === "" ? null : Number(creating.jersey);
      const playerId =
        existing?.id ||
        (await upsertPlayer({ name, gender_code: creating.gender, birthday: creating.birthday, jersey_number: jersey }));
      setDirectory((await getPlayerDirectory()) ?? []);
      if (creating.teamId) addPicks([{ playerId, teamId: creating.teamId }]);
      setCreating(null);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Unable to create the player.");
    } finally {
      setCreateSaving(false);
    }
  }

  async function handleAdd() {
    setAdding(true);
    const failures = [];
    const added = [];
    for (const pick of selection) {
      const player = playerById.get(pick.playerId);
      try {
        await addPlayerToRoster({ playerId: pick.playerId, teamId: pick.teamId, eventId });
        added.push(pick.playerId);
      } catch (err) {
        failures.push({
          label: player ? formatPlayerLabel(player) : "Player",
          message: err instanceof Error ? err.message : "Unable to add",
        });
      }
    }
    try {
      await loadRosters();
    } catch {
      // The adds stand; the matcher catches up when the popup is reopened.
    }
    setSelection((previous) => previous.filter((pick) => !added.includes(pick.playerId)));
    setAddResult({ added: added.length, failures });
    setAdding(false);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 px-3 py-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="td-bulk-roster-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !adding) onClose();
      }}
    >
      <Card variant="light" className="relative max-h-[94vh] w-full max-w-3xl space-y-4 overflow-auto p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="td-bulk-roster-title" className="text-xl font-semibold">
              Bulk add players to rosters
            </h2>
            {eventName ? <p className="text-sm opacity-75">{eventName}</p> : null}
          </div>
          <button type="button" className="sc-button" onClick={onClose} disabled={adding}>
            Close
          </button>
        </div>

        {loading ? (
          <p className="text-sm opacity-75">Loading teams and players...</p>
        ) : loadError ? (
          <div className="sc-alert is-error">{loadError}</div>
        ) : !teams.length ? (
          <p className="text-sm opacity-75">This event has no teams yet.</p>
        ) : (
          <>
            {selection.length ? (
              <div className="space-y-2 rounded-xl border border-[var(--sc-surface-light-border)] p-3 sm:p-4">
                <p className="text-sm font-semibold">Selected players ({selection.length})</p>
                <ul className="list-disc space-y-3 pl-5 text-sm sm:space-y-1.5">
                  {selection.map((pick) => {
                    const player = playerById.get(pick.playerId);
                    return (
                      <li key={pick.playerId}>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <span>
                            {player ? formatPlayerLabel(player) : "Player"}
                            <span className="opacity-75"> – {teamById.get(pick.teamId)?.name || "Team"}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => togglePick(pick.playerId)}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--sc-button-danger-bg)] text-white"
                            aria-label={`Remove ${player?.name || "player"}`}
                          >
                            <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" aria-hidden="true">
                              <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                            </svg>
                          </button>
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" className="sc-button is-primary" onClick={handleAdd} disabled={adding}>
                  {adding ? "Adding..." : `Add ${selection.length} to rosters`}
                </button>
              </div>
            ) : null}

            {addResult ? (
              addResult.failures.length ? (
                <div className="sc-alert is-error space-y-1">
                  <p>
                    {addResult.added} added. These failed and are still selected:
                  </p>
                  <ul className="list-disc pl-5">
                    {addResult.failures.map((failure) => (
                      <li key={failure.label}>
                        {failure.label}: {failure.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="sc-alert is-success">
                  {addResult.added} player{addResult.added === 1 ? "" : "s"} added to rosters.
                </div>
              )
            ) : null}

            <Field
              label="Players"
              hint="One player per line: name, then team (comma or tab between them). Columns pasted from a spreadsheet work too."
            >
              <Textarea
                rows={5}
                className="resize-y"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={"John Doe, Sharks\nJane Doe, Otters"}
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="sc-button" onClick={handleSearch} disabled={!text.trim()}>
                Search list
              </button>
              {text ? (
                <button type="button" className="sc-button is-ghost" onClick={handleClear}>
                  Clear
                </button>
              ) : null}
              <button
                type="button"
                className="sc-button is-ghost"
                onClick={() => {
                  setCreating({ ...EMPTY_CREATE });
                  setCreateError("");
                }}
              >
                Create player
              </button>
            </div>

            {creating ? (
              <form
                onSubmit={handleCreate}
                className="space-y-3 rounded-xl border border-[var(--sc-surface-light-border)] p-3 sm:p-4"
              >
                <p className="text-sm font-semibold">Create player</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Name">
                    <Input
                      value={creating.name}
                      onChange={(event) => setCreating((prev) => ({ ...prev, name: event.target.value }))}
                    />
                  </Field>
                  <Field label="Team">
                    <Select
                      value={creating.teamId}
                      onChange={(event) => setCreating((prev) => ({ ...prev, teamId: event.target.value }))}
                    >
                      <option value="">Choose a team</option>
                      {teams.map((team) => (
                        <option key={team.id} value={team.id}>
                          {team.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Gender">
                    <Select
                      value={creating.gender}
                      onChange={(event) => setCreating((prev) => ({ ...prev, gender: event.target.value }))}
                    >
                      <option value="">Choose</option>
                      <option value="M">Male</option>
                      <option value="F">Female</option>
                    </Select>
                  </Field>
                  <Field label="Date of birth">
                    <Input
                      type="date"
                      value={creating.birthday}
                      onChange={(event) => setCreating((prev) => ({ ...prev, birthday: event.target.value }))}
                    />
                  </Field>
                  <Field label="Jersey (optional)">
                    <Input
                      type="number"
                      min="0"
                      value={creating.jersey}
                      onChange={(event) => setCreating((prev) => ({ ...prev, jersey: event.target.value }))}
                    />
                  </Field>
                </div>
                {createError ? <div className="sc-alert is-error">{createError}</div> : null}
                <div className="flex flex-wrap gap-2">
                  <button type="submit" className="sc-button is-primary" disabled={createSaving}>
                    {createSaving ? "Saving..." : "Create and select"}
                  </button>
                  <button type="button" className="sc-button is-ghost" onClick={() => setCreating(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : null}

            {listSearched ? (
              <BulkRosterResults
                entries={rows}
                playerDirectory={directory}
                rosteredTeamOf={rosteredTeamOf}
                selectedIds={selectedIds}
                onToggle={togglePick}
                onSelectMany={addPicks}
                onCreatePlayer={(name, teamId) => {
                  setCreating({ ...EMPTY_CREATE, name, teamId: teamId || "" });
                  setCreateError("");
                }}
                teams={teams}
                light
              />
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}
