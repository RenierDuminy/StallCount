// Applying a change another device made (a realtime row) to the log rows the
// console last read, so the log stays current without re-reading it whole.
// Pure: no React, no network. Rows keep the shape `getMatchLogs` returns
// (with `event`, `actor` and `secondary_actor` embeds), ordered by created_at
// like the read.

function timeOf(row) {
  const value = Date.parse(row?.created_at);
  return Number.isFinite(value) ? value : 0;
}

// Stable sort by created_at, the order getMatchLogs reads in.
function sortRows(rows) {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => timeOf(a.row) - timeOf(b.row) || a.index - b.index)
    .map((entry) => entry.row);
}

/**
 * Gives a raw realtime row the embeds a read would have. The event comes from
 * the event definitions; a player name is kept from the row it replaces when
 * the player did not change (otherwise the console names players from the
 * roster). Null when the event type is unknown here: re-read the log instead.
 */
export function enrichLogRow(raw, previous, eventById) {
  const event = eventById.get(raw.event_type_id);
  if (!event) return null;
  const keep = (key, idKey) =>
    previous && previous[idKey] === raw[idKey] && previous[key] ? previous[key] : null;
  return {
    ...raw,
    event: { id: event.id, code: event.code, description: event.description ?? null },
    actor: raw.actor_id ? keep("actor", "actor_id") : null,
    secondary_actor: raw.secondary_actor_id ? keep("secondary_actor", "secondary_actor_id") : null,
  };
}

/**
 * The rows after one change: `{ type: "upsert", row }` or `{ type: "delete", id }`.
 * Returns the same array when nothing changed (a delete of a row not in this
 * log), and null when the change cannot be applied (unknown event type).
 */
export function applyLogRowChange(rows, change, eventById) {
  if (change.type === "delete") {
    const next = rows.filter((row) => row.id !== change.id);
    return next.length === rows.length ? rows : next;
  }
  const raw = change.row;
  if (!raw?.id) return rows;
  const index = rows.findIndex((row) => row.id === raw.id);
  const enriched = enrichLogRow(raw, index >= 0 ? rows[index] : null, eventById);
  if (!enriched) return null;
  const next = index >= 0 ? rows.map((row, i) => (i === index ? enriched : row)) : [...rows, enriched];
  return sortRows(next);
}

/**
 * Re-applies the changes that arrived while a read was in flight (seq greater
 * than `sinceSeq`) on top of what the read returned, so a row that landed
 * during the read is not lost until the next read. A change that cannot be
 * applied is skipped: the read is newer than it.
 */
export function replayLogRowChanges(rows, changes, { matchId, sinceSeq, eventById }) {
  let next = rows;
  for (const change of changes) {
    if (change.seq <= sinceSeq) continue;
    if (change.type === "upsert" && change.row?.match_id !== matchId) continue;
    const applied = applyLogRowChange(next, change, eventById);
    if (applied) next = applied;
  }
  return next;
}
