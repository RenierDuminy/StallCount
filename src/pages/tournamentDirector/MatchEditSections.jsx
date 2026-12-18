/**
 * Building blocks of the tournament director's edit-match dialog
 * (TournamentOverviewPanel). Kept apart so the dev preview (/dev/mvp-preview)
 * draws the same sections.
 */

const INK = "text-[var(--sc-surface-light-ink)]";

/**
 * A section that opens and closes, closed by default. `summary` is the short
 * state shown on the right of the title, from matchEditSummaries.js.
 */
export function EditSection({ title, summary, children, defaultOpen = false }) {
  return (
    <details className="group border-t border-light-edge/25" open={defaultOpen}>
      <summary
        className={`flex cursor-pointer list-none items-center gap-3 py-3 ${INK} [&::-webkit-details-marker]:hidden`}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-4 w-4 shrink-0 opacity-60 transition-transform group-open:rotate-90"
          aria-hidden="true"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
        <span className="text-sm font-semibold">{title}</span>
        {summary ? (
          <span className="ml-auto min-w-0 truncate text-right text-sm text-[var(--sc-surface-light-ink)]/65">
            <SectionSummary summary={summary} />
          </span>
        ) : null}
      </summary>
      <div className="space-y-3 pb-4 sm:pl-7">{children}</div>
    </details>
  );
}

function TickIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-light-primary" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-rose-700" aria-hidden="true">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

/**
 * A section's state: a plain line, or one part per team ("RIV ✓ · HBC ✗").
 * The icons carry a spoken "yes" / "no".
 */
function SectionSummary({ summary }) {
  if (!Array.isArray(summary)) return summary;
  return (
    <span className="inline-flex items-center gap-2 align-middle">
      {summary.map(({ name, value, label }, index) => (
        <span key={index} className="inline-flex items-center gap-1">
          {index > 0 ? <span className="mr-1 opacity-60" aria-hidden="true">·</span> : null}
          {name ? <span>{name}</span> : null}
          {value === true ? (
            <>
              <TickIcon />
              <span className="sr-only">yes</span>
            </>
          ) : value === false ? (
            <>
              <CrossIcon />
              <span className="sr-only">no</span>
            </>
          ) : (
            <span className="tabular-nums">{value}</span>
          )}
          {label ? <span>{label}</span> : null}
        </span>
      ))}
    </span>
  );
}

/**
 * The spirit score grid: one row per category, one number box per team, and
 * the totals. `values[teamKey][categoryKey]` is a string ("" = blank).
 */
export function SpiritScoreTable({ categories, teams, values, maxScore, onChange, getTotal, disabled = false }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-light-edge/25 bg-white">
      <table className={`w-full text-sm ${INK}`}>
        <thead className="bg-light-tint">
          <tr>
            <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-[var(--sc-surface-light-ink)]/70">
              Category
            </th>
            {teams.map(({ key, name }) => (
              <th
                key={key}
                scope="col"
                className="w-16 px-1 py-2 text-center sm:w-24 sm:px-2 text-xs font-semibold text-[var(--sc-surface-light-ink)]/70"
              >
                <span className="block truncate">{name}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {categories.map((category) => (
            <tr key={category.key} className="border-t border-light-edge/15">
              <th scope="row" className="px-3 py-1.5 text-left font-medium leading-snug">
                {category.label}
              </th>
              {teams.map(({ key, name }) => (
                <td key={key} className="px-1 py-1.5 text-center sm:px-2">
                  <input
                    type="number"
                    min="0"
                    max={maxScore}
                    step="1"
                    inputMode="numeric"
                    value={values[key]?.[category.key] ?? ""}
                    onChange={(event) => onChange(key, category.key, event.target.value)}
                    disabled={disabled}
                    className="w-12 rounded-md border border-light-edge/40 bg-white px-1 py-1 sm:w-14 text-center tabular-nums focus:border-[var(--sc-border-strong)] focus:outline-none"
                    aria-label={`${category.label}, ${name}`}
                  />
                </td>
              ))}
            </tr>
          ))}
          <tr className="border-t border-light-edge/25 bg-light-zebra">
            <th scope="row" className="px-3 py-2 text-left font-semibold">
              Total
            </th>
            {teams.map(({ key }) => {
              const total = getTotal(values[key]);
              return (
                <td key={key} className="px-1 py-2 text-center font-semibold tabular-nums">
                  {total === null ? "–" : total}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
