/**
 * When an event or team role link ends. The database job
 * (docs/prune-expired-event-roles.sql, run by pg_cron) deletes the link after
 * this date; keep the two in step. Global grants and admin never expire.
 *
 *   tournament director: 3 months after the event's end date
 *   every other role:    1 month after the event's end date
 */
export const ROLE_EXPIRY_MONTHS = { tournament_director: 3, default: 1 };

const toSlug = (name) =>
  String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

/** The date (a Date at local midnight) a link lapses, or null when it does not. */
export function getRoleExpiryDate(roleName, eventEndDate) {
  const endText = String(eventEndDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endText)) return null;
  const slug = toSlug(roleName);
  if (slug === "admin") return null;
  const months = ROLE_EXPIRY_MONTHS[slug] ?? ROLE_EXPIRY_MONTHS.default;
  const [year, month, day] = endText.split("-").map(Number);
  const expiry = new Date(year, month - 1 + months, day);
  // 31 Jan + 1 month rolls into March; clamp to the month's last day, as
  // Postgres's interval arithmetic does.
  if (expiry.getDate() !== day) expiry.setDate(0);
  return expiry;
}

export function formatExpiryDate(date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
