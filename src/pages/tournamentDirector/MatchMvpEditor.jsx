import MvpAwards from "../../components/MvpAwards";

/**
 * The MVP block of the tournament director's match editor: one column per
 * team with the MVPs it received (MvpAwards, light). Drawn inside the editor's
 * collapsible MVPs section, so it carries no heading or box of its own. Also
 * drawn by the dev preview (/dev/mvp-preview), so a visual change shows there.
 *
 * @param {{teamId:string,name:string}[]} teams  team A then team B ("" = not chosen)
 * @param {Record<string, object[]|null>} rosters  team id → candidates (null = loading)
 * @param {Record<string, Record<string,string>>} selection  team id → category → player id
 */
export default function MatchMvpEditor({ categories, teams, rosters, selection, onChange, disabled = false }) {
  return (
    // sc-theme-light: light colours for the shared field labels inside.
    <div className="sc-theme-light grid gap-4 sm:grid-cols-2">
      {teams.map(({ teamId, name }, index) => (
        <div key={index} className="min-w-0 space-y-1">
          {teamId ? (
            <MvpAwards
              light
              heading={name}
              teamName={name}
              categories={categories}
              candidates={rosters[teamId] ?? null}
              value={selection[teamId] || {}}
              onChange={(next) => onChange(teamId, next)}
              disabled={disabled}
            />
          ) : (
            <>
              {/* Same heading as MvpAwards. */}
              <p className="sc-field-label">{name}</p>
              <p className="text-sm text-[var(--sc-surface-light-ink)]/70">Choose the team first.</p>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

