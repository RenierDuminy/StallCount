import { useState } from "react";
import { formatPlayerLabel, sortPlayersByName } from "../utils/playerList";
import { playerFitsCategory } from "../services/matchMvpService";

/**
 * The MVPs one team receives: the awards chosen so far, one row each (a letter
 * badge M / F / S, the player, an edit icon that reopens the popup to change
 * or deselect them), and a "+ MVP" button that opens the MVP popup. The popup copies the
 * scorekeeper's possession popup: the award options on top (an award already
 * given is greyed out), then the team's players as tiles, number over name.
 * Tapping a player sets the award and closes the popup; tapping the chosen
 * player again deselects them. Male and female awards
 * list only players of that gender, plus any whose gender is not on file.
 *
 * Used under Notes on the Spirit Scores page (`light`) and in the captain
 * portal's spirit form.
 *
 * @param {{key:string,label:string,option:string,gender:string|null}[]} categories
 * @param {{id:string,name:string,jersey_number:number|null,gender_code:string|null}[]|null} candidates
 * @param {Record<string,string>} value  category → player id ("" = none)
 */
export default function MvpAwards({
  teamName,
  categories,
  candidates,
  value,
  onChange,
  light = false,
  disabled = false,
  // The label above the list; the match editor puts the team name here.
  heading = "MVPs",
}) {
  const [popup, setPopup] = useState(null); // { category, editing }
  if (!categories?.length) return null;

  const playersById = new Map((candidates || []).map((player) => [player.id, player]));
  const given = categories.filter((category) => value?.[category.key]);
  const open = categories.filter((category) => !value?.[category.key]);
  // The heading is the shared field label, so it matches "Notes" beside it.
  // A `light` list must sit inside `sc-theme-light` (the Spirit Scores page's
  // sections, the match editor's MVP block): the label takes its colour from
  // the theme tokens, which are the dark theme's anywhere else.
  const ink = light ? "text-[var(--sc-surface-light-ink)]" : "text-ink";
  const muted = light ? "text-[var(--sc-surface-light-ink)]/70" : "text-ink-muted";

  const setAward = (categoryKey, playerId) => onChange({ ...(value || {}), [categoryKey]: playerId });

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="sc-field-label">{heading}</span>
      {given.length ? (
        <ul className={`divide-y ${light ? "divide-light-edge/15" : "divide-border"}`}>
          {given.map((category) => {
            const player = playersById.get(value[category.key]);
            return (
              <li key={category.key} className="flex items-center gap-2 py-1">
                <span
                  title={category.label}
                  aria-label={category.label}
                  className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1 text-xs font-bold ${
                    light ? "bg-light-primary text-white" : "bg-accent text-[var(--sc-button-ink)]"
                  }`}
                >
                  {category.badge}
                </span>
                <span className={`min-w-0 flex-1 truncate text-sm font-semibold ${ink}`}>
                  {player ? formatPlayerLabel(player) : "Player not on roster"}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setPopup({ category: category.key, editing: true })}
                  aria-label={`Edit ${category.label}`}
                  title={`Edit ${category.label}`}
                  // !border-0: the Tournament Director page borders every button.
                  className={`shrink-0 rounded p-1 !border-0 ${muted} hover:opacity-70 disabled:cursor-not-allowed`}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {open.length ? (
        candidates ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPopup({ category: open[0].key, editing: false })}
            className={
              light
                ? "self-start rounded-md border border-light-primary/40 bg-white px-3 py-1 text-sm font-semibold text-light-primary transition hover:bg-light-tint disabled:cursor-not-allowed disabled:opacity-50"
                : "sc-button is-ghost self-start text-xs disabled:cursor-not-allowed"
            }
          >
            + MVP
          </button>
        ) : (
          <p className={`text-sm ${muted}`}>Loading roster...</p>
        )
      ) : null}

      {popup ? (
        <MvpPopup
          teamName={teamName}
          categories={categories}
          candidates={candidates || []}
          value={value || {}}
          category={popup.category}
          editing={popup.editing}
          onCategoryChange={(key) => setPopup((current) => ({ ...current, category: key }))}
          onPick={(playerId) => {
            setAward(popup.category, playerId);
            setPopup(null);
          }}
          onRemove={() => {
            setAward(popup.category, "");
            setPopup(null);
          }}
          onClose={() => setPopup(null)}
        />
      ) : null}
    </div>
  );
}

const OPTION_ACTIVE = "border-[var(--sk-popup-ink)] bg-[var(--sk-popup-ink)] text-white";
const OPTION_IDLE = "border-[var(--sk-popup-ink)]/30 bg-white text-[var(--sk-popup-ink)]";

function MvpPopup({ teamName, categories, candidates, value, category, editing, onCategoryChange, onPick, onRemove, onClose }) {
  const current = categories.find((entry) => entry.key === category) || categories[0];
  const players = sortPlayersByName(candidates.filter((player) => playerFitsCategory(player, current)));
  const columns = categories.length === 1 ? "grid-cols-1" : categories.length === 2 ? "grid-cols-2" : "grid-cols-3";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 py-3 backdrop-blur-[2px]">
      {/* The text colour is set here: the popup sits inside forms whose
          inherited colour is the dark theme's pale one. */}
      <div className="flex max-h-[85vh] w-full max-w-sm flex-col rounded-[16px] bg-white p-1.5 text-[var(--sk-popup-ink)]">
        <div className="mb-2 flex items-start justify-between">
          <h3 className="text-2xl font-semibold text-[var(--sk-popup-ink)]">
            {editing ? `Change ${current.label}` : "Add MVP"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="!border-0 text-2xl font-semibold text-[var(--sk-popup-ink)] transition hover:text-[var(--sk-popup-ink-hover)]"
          >
            X
          </button>
        </div>
        {/* Only the player list scrolls; the options and Remove stay put. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 text-[var(--sk-popup-ink)]">
          <div role="radiogroup" aria-label="Award" className={`grid gap-2 text-sm font-semibold ${columns}`}>
            {categories.map((entry) => {
              // An award already given is not available to add again; change
              // it from its own row instead.
              const taken = !editing && Boolean(value[entry.key]);
              const active = entry.key === current.key;
              return (
                <button
                  key={entry.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={taken || (editing && !active)}
                  onClick={() => onCategoryChange(entry.key)}
                  className={`flex min-h-[52px] items-center justify-center rounded-2xl border px-3 py-3 text-center disabled:cursor-not-allowed disabled:opacity-35 ${
                    active ? OPTION_ACTIVE : OPTION_IDLE
                  }`}
                >
                  {entry.option}
                </button>
              );
            })}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1 border-t border-[var(--sk-popup-ink)]/30 pt-3">
            <p className="text-center text-sm font-semibold uppercase tracking-wide text-[var(--sk-popup-ink)]/70">
              {teamName || "Player"}
            </p>
            <div className="grid min-h-0 grid-cols-3 gap-2 overflow-y-auto">
              {!players.length ? (
                <div className="col-span-3 rounded-xl border border-dashed border-[var(--sk-popup-ink)]/30 px-2 py-2 text-center text-xs font-semibold text-[var(--sk-popup-ink)]/60">
                  No players
                </div>
              ) : null}
              {players.map((player) => {
                const chosen = value[current.key] === player.id;
                const hasNumber =
                  player.jersey_number !== null &&
                  player.jersey_number !== undefined &&
                  `${player.jersey_number}`.trim() !== "";
                return (
                  <button
                    key={player.id}
                    type="button"
                    // Tapping the chosen player again deselects them.
                    onClick={() => (chosen ? onRemove() : onPick(player.id))}
                    className={`flex flex-col items-center rounded-xl border px-2 pb-1.5 pt-1 text-center text-sm font-semibold transition ${
                      chosen ? OPTION_ACTIVE : `${OPTION_IDLE} hover:border-[var(--sk-popup-ink)]/60`
                    }`}
                  >
                    {hasNumber ? (
                      <>
                        <span className="text-xs font-extrabold leading-none">{player.jersey_number}</span>
                        <span className="mb-0.5 mt-1 h-px w-4/5 shrink-0 bg-current opacity-30" aria-hidden="true" />
                      </>
                    ) : null}
                    <span className="flex flex-1 items-center justify-center leading-tight">{player.name || "Player"}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {editing ? (
            <div className="border-t border-[var(--sk-popup-ink)]/30 pt-3">
              <button type="button" onClick={onRemove} className="sc-button is-danger w-full">
                Remove {current.label}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
