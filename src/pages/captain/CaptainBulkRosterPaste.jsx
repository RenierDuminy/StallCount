import { useMemo, useState } from "react";
import { Field, Textarea } from "../../components/ui/primitives";
import { formatPlayerLabel } from "../../utils/playerList";
import { matchPastedNames, parsePastedNames } from "./bulkRosterMatch";

/**
 * Paste a list of names to build a roster. Exact, unique matches are ticked
 * provisionally; near matches and namesakes wait for the captain to pick a
 * player; names with no match can be created as new players. Matching re-runs
 * whenever the directory or roster changes, so a player created from the
 * "Not found" list moves into the matched list by itself.
 */
export default function CaptainBulkRosterPaste({
  playerDirectory,
  rosterPlayerIds,
  disabled,
  onAddPlayers,
  onCreatePlayer,
}) {
  const [text, setText] = useState("");
  const [names, setNames] = useState(null);
  // Accepted names the captain unticked, keyed by the typed name.
  const [unticked, setUnticked] = useState(() => new Set());
  // Player picked for each warning, keyed by the typed name.
  const [choices, setChoices] = useState({});
  const [adding, setAdding] = useState(false);

  const result = useMemo(
    () => (names ? matchPastedNames(names, playerDirectory, rosterPlayerIds) : null),
    [names, playerDirectory, rosterPlayerIds],
  );

  const selectedIds = useMemo(() => {
    if (!result) return [];
    const ids = new Set();
    result.accepted.forEach((row) => {
      if (!unticked.has(row.typed)) ids.add(row.player.id);
    });
    result.warnings.forEach((row) => {
      const id = choices[row.typed];
      if (id && !rosterPlayerIds.has(id)) ids.add(id);
    });
    return [...ids];
  }, [result, unticked, choices, rosterPlayerIds]);

  function handleCheck() {
    setNames(parsePastedNames(text));
    setUnticked(new Set());
    setChoices({});
  }

  function handleClear() {
    setText("");
    setNames(null);
    setUnticked(new Set());
    setChoices({});
  }

  function toggleAccepted(typed) {
    setUnticked((previous) => {
      const next = new Set(previous);
      if (next.has(typed)) next.delete(typed);
      else next.add(typed);
      return next;
    });
  }

  async function handleAdd() {
    if (!selectedIds.length) return;
    setAdding(true);
    try {
      await onAddPlayers(selectedIds);
      // Added players are now on the roster and drop into "Already on roster".
      setChoices({});
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="space-y-3 border-t border-border-strong pt-4 sm:pt-5">
      <h3 className="text-base font-semibold text-ink">Add from a list</h3>
      <Field
        label="Player names"
        htmlFor="bulk-roster-names"
        hint="One name per line, or separated by commas."
      >
        <Textarea
          id="bulk-roster-names"
          rows={5}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={"Joe Bloggs\nMary Major, Richard Roe"}
          disabled={disabled}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="sc-button is-ghost text-xs"
          onClick={handleCheck}
          disabled={disabled || !text.trim()}
        >
          Check list
        </button>
        {names ? (
          <button type="button" className="sc-button is-ghost text-xs" onClick={handleClear}>
            Clear
          </button>
        ) : null}
      </div>

      {result ? (
        <div className="space-y-4 text-sm">
          <ResultGroup title="Matched" count={result.accepted.length} empty="No exact matches.">
            {result.accepted.map((row) => (
              <li key={row.typed} className="flex items-center gap-2 py-1">
                <input
                  type="checkbox"
                  checked={!unticked.has(row.typed)}
                  onChange={() => toggleAccepted(row.typed)}
                  aria-label={`Add ${row.player.name}`}
                />
                <span className="min-w-0 truncate font-semibold text-ink">{formatPlayerLabel(row.player)}</span>
                <span className="shrink-0 text-ink-muted">{row.player.gender_code || "-"}</span>
              </li>
            ))}
          </ResultGroup>

          <ResultGroup
            title="Check these"
            tone="warning"
            count={result.warnings.length + result.onRoster.length}
            empty="Nothing to check."
            description="Not an exact match, more than one player has this name, or the player is already on the roster. Pick the right player, or leave it on Skip."
          >
            {result.warnings.map((row) => (
              <li key={row.typed} className="space-y-1 py-1.5">
                <p className="text-ink">
                  <span className="font-semibold">{row.typed}</span>
                  <span className="text-ink-muted">
                    {row.reason === "duplicates" ? " – several players have this name" : " – close matches"}
                  </span>
                </p>
                {row.rosteredNear ? (
                  <p className="text-yellow-100">
                    Close to {formatPlayerLabel(row.rosteredNear)}, who is already on the roster, so this name is
                    skipped. Pick a different player only if you meant someone else.
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className="sc-input min-w-0 flex-1"
                    value={choices[row.typed] || ""}
                    onChange={(event) =>
                      setChoices((previous) => ({ ...previous, [row.typed]: event.target.value }))
                    }
                    aria-label={`Player for ${row.typed}`}
                  >
                    <option value="">Skip</option>
                    {row.candidates.map((player) => (
                      <option key={player.id} value={player.id} disabled={rosterPlayerIds.has(player.id)}>
                        {formatPlayerLabel(player)} · {player.gender_code || "-"} ·{" "}
                        {player.has_birthday ? "DOB on file" : "DOB unknown"}
                        {rosterPlayerIds.has(player.id) ? " (on roster)" : ""}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="sc-button is-ghost text-xs"
                    onClick={() => onCreatePlayer(row.typed)}
                  >
                    Create new
                  </button>
                </div>
              </li>
            ))}
            {result.onRoster.map((row) => (
              <li key={`on-roster-${row.typed}`} className="py-1.5">
                <span className="font-semibold text-ink">{formatPlayerLabel(row.player)}</span>
                <span className="text-yellow-100"> – already on the roster, skipped</span>
              </li>
            ))}
          </ResultGroup>

          <ResultGroup
            title="Not found"
            tone="danger"
            count={result.missing.length}
            empty="Every name was found."
            description="No player with a similar name. Create them, and they move to Matched."
          >
            {result.missing.map((row) => (
              <li key={row.typed} className="flex items-center justify-between gap-2 py-1">
                <span className="min-w-0 truncate font-semibold text-ink">{row.typed}</span>
                <button
                  type="button"
                  className="sc-button is-ghost text-xs"
                  onClick={() => onCreatePlayer(row.typed)}
                >
                  Create player
                </button>
              </li>
            ))}
          </ResultGroup>

          <button
            type="button"
            className="sc-button disabled:cursor-not-allowed"
            onClick={handleAdd}
            disabled={disabled || adding || !selectedIds.length}
          >
            {adding
              ? "Adding..."
              : selectedIds.length === 1
                ? "Add 1 to roster"
                : `Add ${selectedIds.length} to roster`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// Same colours as the player editor's duplicate banner: yellow to check, red for missing.
const TONE_CLASSES = {
  warning: "rounded-xl border border-yellow-400/50 bg-yellow-400/10 px-3 py-2",
  danger: "rounded-xl border border-red-500/50 bg-red-500/10 px-3 py-2",
};
const TONE_TITLE_CLASSES = {
  warning: "text-yellow-100",
  danger: "text-red-200",
};

function ResultGroup({ title, tone, count, empty, description, children }) {
  return (
    <section className={`space-y-1 ${count && tone ? TONE_CLASSES[tone] : ""}`}>
      <h4 className={`text-base font-semibold ${count && tone ? TONE_TITLE_CLASSES[tone] : "text-ink"}`}>
        {title} <span className="font-normal opacity-80">({count})</span>
      </h4>
      {description && count ? <p className="text-ink-muted">{description}</p> : null}
      {count ? <ul className="divide-y divide-border">{children}</ul> : <p className="text-ink-muted">{empty}</p>}
    </section>
  );
}
