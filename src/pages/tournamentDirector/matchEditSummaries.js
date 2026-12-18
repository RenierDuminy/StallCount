/**
 * The states shown beside the section titles of the tournament director's
 * edit-match dialog, drawn by `SectionSummary` (MatchEditSections.jsx). Each
 * returns either a plain line ("Not entered") or one part per team:
 * `{ name, value, label }`: the name, then `true` drawn as a tick, `false` as
 * a cross, anything else as text, then the optional label.
 */

/** Ticked or not, per team. */
export function summariseConfirmation(sides) {
  return sides.map(({ name, confirmed }) => ({ name, value: Boolean(confirmed) }));
}

/** Each team's total ("–" for none), or "Not entered" when neither has one. */
export function summariseSpirit(sides) {
  if (!sides.some(({ total }) => total !== null)) return "Not entered";
  return sides.map(({ name, total }) => ({ name, value: total === null ? "–" : String(total) }));
}

/**
 * Per team: a tick when every award of the event is given, a cross when none
 * is, and "1 of 2" in between.
 */
export function summariseMvps(categories, teams, selection) {
  if (!categories?.length) return "";
  const parts = teams
    .filter(({ teamId }) => teamId)
    .map(({ teamId, name }) => {
      const given = categories.filter(({ key }) => selection?.[teamId]?.[key]).length;
      const value = given === categories.length ? true : given === 0 ? false : `${given} of ${categories.length}`;
      return { name, value };
    });
  return parts.length ? parts : "Choose the teams first";
}

/** A tick with the provider, or a cross. */
export function summariseMedia(hasMedia, provider) {
  const name = typeof provider === "string" ? provider.trim() : "";
  return [{ value: Boolean(hasMedia), label: hasMedia ? name : "" }];
}
