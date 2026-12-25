import { useMemo, useState } from "react";
import { formatPlayerLabel } from "../../utils/playerList";
import { matchPastedNames } from "./bulkRosterMatch";

/**
 * The results of a pasted list of players, shared by the captain's roster
 * search and the tournament director's bulk add popup, so both get every
 * improvement. Nothing is added here: exact, unique matches (green) can be
 * selected one by one or all at once; players picked for near matches and
 * namesakes (yellow) are selected together with "Add all selected", leaving
 * the skipped names; names with no match (red) are created one by one.
 * Selections go to the host's Selected players list, which adds them.
 * Matching re-runs whenever the directory or rosters change, so a player
 * created from "Not found" moves into "Matched" by itself.
 *
 * With `teams` (tournament director) every row has a team, read from the
 * list's team column and changeable per row; a row needs one to be selected.
 * Without it (captain) everything is for one team.
 */
export default function BulkRosterResults({
  entries,
  playerDirectory,
  rosteredTeamOf,
  selectedIds,
  onToggle,
  onSelectMany,
  onCreatePlayer,
  teams = null,
  light = false,
}) {
  // The player picked for each warning, and a team picked per row, keyed by the typed name.
  const [choices, setChoices] = useState({});
  const [teamChoices, setTeamChoices] = useState({});
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const teamMode = Array.isArray(teams);
  const teamName = (teamId) => (teams || []).find((team) => team.id === teamId)?.name || "another team";
  const teamOf = (row) => (teamMode ? (teamChoices[row.typed] ?? row.teamId) || "" : "");
  const canSelect = (row) => !teamMode || Boolean(teamOf(row));
  const tone = light ? LIGHT_TONES : DARK_TONES;

  const result = useMemo(
    () => matchPastedNames(entries, playerDirectory, rosteredTeamOf),
    [entries, playerDirectory, rosteredTeamOf],
  );

  // A name whose picked player is already selected has been dealt with and
  // leaves the list; it comes back if that player is removed.
  const openWarnings = result.warnings.filter((row) => !(choices[row.typed] && selected.has(choices[row.typed])));
  const picked = openWarnings
    .filter((row) => choices[row.typed] && !rosteredTeamOf(choices[row.typed]) && canSelect(row))
    .map((row) => ({ playerId: choices[row.typed], teamId: teamOf(row) }));

  const unselectedMatches = result.accepted
    .filter((row) => !selected.has(row.player.id) && canSelect(row))
    .map((row) => ({ playerId: row.player.id, teamId: teamOf(row) }));

  const teamSelect = (row) =>
    teamMode ? (
      <select
        className={`${tone.input} w-40 max-w-full`}
        value={teamOf(row)}
        onChange={(event) => setTeamChoices((previous) => ({ ...previous, [row.typed]: event.target.value }))}
        aria-label={`Team for ${row.typed}`}
      >
        <option value="">{row.teamText ? `Unknown team: ${row.teamText}` : "Choose a team"}</option>
        {teams.map((team) => (
          <option key={team.id} value={team.id}>
            {team.name}
          </option>
        ))}
      </select>
    ) : null;

  return (
    <div className="space-y-4 text-sm">
      <ResultGroup
        title="Matched"
        count={result.accepted.length}
        empty="No exact matches."
        tone={tone}
        action={
          unselectedMatches.length > 1 ? (
            <button type="button" className="sc-button is-ghost text-xs" onClick={() => onSelectMany(unselectedMatches)}>
              Select all
            </button>
          ) : null
        }
      >
        {result.accepted.map((row) => {
          const isSelected = selected.has(row.player.id);
          return (
            <li key={row.typed} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{formatPlayerLabel(row.player)}</span>
                <span className="block truncate text-xs opacity-75">
                  {row.player.has_birthday ? "DOB on file" : "DOB unknown"} - {row.player.gender_code || "-"}
                </span>
              </span>
              {isSelected ? null : teamSelect(row)}
              <button
                type="button"
                className={`sc-button text-xs ${isSelected ? "" : "is-ghost"}`}
                aria-pressed={isSelected}
                disabled={!isSelected && !canSelect(row)}
                onClick={() => onToggle(row.player.id, teamOf(row))}
              >
                {isSelected ? "Selected" : "Select"}
              </button>
            </li>
          );
        })}
      </ResultGroup>

      <ResultGroup
        title="Check these"
        variant="warning"
        tone={tone}
        count={openWarnings.length + result.onRoster.length}
        empty="Nothing to check."
        description="Not an exact match, more than one player has this name, or the player is already on a roster. Pick the right player to select them, or leave it on Skip."
      >
        {openWarnings.map((row) => (
          <li key={row.typed} className="space-y-1 py-1.5">
            <p>
              <span className="font-semibold">{row.typed}</span>
              <span className="opacity-75">
                {row.reason === "duplicates" ? " – several players have this name" : " – close matches"}
              </span>
            </p>
            {row.rosteredNear ? (
              <p className={tone.warningText}>
                Close to {formatPlayerLabel(row.rosteredNear)}, who is already on a roster, so this name is
                skipped. Pick a different player only if you meant someone else.
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <select
                className={`${tone.input} min-w-0 flex-1`}
                value={choices[row.typed] || ""}
                onChange={(event) => {
                  const next = event.target.value;
                  setChoices((previous) => ({ ...previous, [row.typed]: next }));
                }}
                aria-label={`Player for ${row.typed}`}
              >
                <option value="">Skip</option>
                {row.candidates.map((player) => (
                  <option key={player.id} value={player.id} disabled={Boolean(rosteredTeamOf(player.id))}>
                    {formatPlayerLabel(player)} · {player.gender_code || "-"} ·{" "}
                    {player.has_birthday ? "DOB on file" : "DOB unknown"}
                    {rosteredTeamOf(player.id) ? " (on a roster)" : ""}
                  </option>
                ))}
              </select>
              {teamSelect(row)}
              <button
                type="button"
                className="sc-button is-ghost text-xs"
                onClick={() => onCreatePlayer(row.typed, teamOf(row))}
              >
                Create
              </button>
            </div>
          </li>
        ))}
        {result.onRoster.map((row) => (
          <li key={`on-roster-${row.typed}`} className="py-1.5">
            <span className="font-semibold">{formatPlayerLabel(row.player)}</span>
            <span className={tone.warningText}>
              {row.otherTeamId
                ? ` – already on ${teamName(row.otherTeamId)} in this event, skipped`
                : teamMode
                  ? ` – already on ${teamName(rosteredTeamOf(row.player.id))}, skipped`
                  : " – already on the roster, skipped"}
            </span>
          </li>
        ))}
        {openWarnings.length ? (
          <li className="pt-2">
            <button
              type="button"
              className="sc-button text-xs"
              onClick={() => onSelectMany(picked)}
              disabled={!picked.length}
            >
              {picked.length ? `Add all selected (${picked.length})` : "Add all selected"}
            </button>
          </li>
        ) : null}
      </ResultGroup>

      <ResultGroup
        title="Not found"
        variant="danger"
        tone={tone}
        count={result.missing.length}
        empty="Every name was found."
        description="No player with a similar name. Create them one by one, and they move to Matched."
      >
        {result.missing.map((row) => (
          <li key={row.typed} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <span className="min-w-0 flex-1 truncate font-semibold">{row.typed}</span>
            {teamSelect(row)}
            <button
              type="button"
              className="sc-button is-ghost text-xs"
              onClick={() => onCreatePlayer(row.typed, teamOf(row))}
            >
              Create player
            </button>
          </li>
        ))}
      </ResultGroup>
    </div>
  );
}

// Same colours as the player editor's duplicate banner: yellow to check, red
// for missing. The light set is for the tournament director's white popup.
const DARK_TONES = {
  warning: "rounded-xl border border-yellow-400/50 bg-yellow-400/10 px-3 py-2",
  danger: "rounded-xl border border-red-500/50 bg-red-500/10 px-3 py-2",
  warningTitle: "text-yellow-100",
  dangerTitle: "text-red-200",
  warningText: "text-yellow-100",
  input: "sc-input",
};
const LIGHT_TONES = {
  warning: "rounded-xl border border-yellow-500/60 bg-yellow-50 px-3 py-2",
  danger: "rounded-xl border border-red-400/70 bg-red-50 px-3 py-2",
  warningTitle: "text-yellow-800",
  dangerTitle: "text-red-700",
  warningText: "text-yellow-800",
  input:
    "rounded-lg border border-[var(--sc-surface-light-border)] bg-white px-2 py-1.5 text-sm text-[var(--sc-surface-light-ink)]",
};

function ResultGroup({ title, variant, tone, count, empty, description, action, children }) {
  const toned = Boolean(count && variant);
  return (
    <section className={`space-y-1 ${toned ? tone[variant] : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <h4 className={`text-base font-semibold ${toned ? tone[`${variant}Title`] : ""}`}>
          {title} <span className="font-normal opacity-80">({count})</span>
        </h4>
        {action}
      </div>
      {description && count ? <p className="opacity-75">{description}</p> : null}
      {count ? <ul className="divide-y divide-border">{children}</ul> : <p className="opacity-75">{empty}</p>}
    </section>
  );
}
