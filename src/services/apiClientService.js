import { supabase } from "./supabaseClient";

// Keys for the public API (api/public-v1.js), managed on /admin/system.
// Tables: public.api_clients, public.api_usage_daily (docs/public-api.sql,
// applied by hand). RLS lets admins only read and write them.
//
// A key is generated here, in the browser, and only its SHA-256 hash is sent
// to the database. The key itself is shown once and never stored, so a lost
// key is replaced, not recovered. The format must match API_KEY_PATTERN in
// api/_lib/publicApi/auth.js.

const KEY_PREFIX = "sc_live_";
const CLIENT_COLUMNS =
  "id, name, contact_email, notes, key_prefix, per_minute_limit, per_day_limit, created_at, revoked_at, last_used_at";

const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function generateApiKey() {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return `${KEY_PREFIX}${toHex(bytes)}`;
}

async function hashApiKey(key) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return toHex(new Uint8Array(digest));
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Every client with today's request count (UTC day, edge cache misses only). */
export async function listApiClients() {
  const [clients, usage] = await Promise.all([
    supabase.from("api_clients").select(CLIENT_COLUMNS).order("created_at", { ascending: false }).order("id"),
    supabase.from("api_usage_daily").select("client_id, requests").eq("day", todayUtc()),
  ]);
  if (clients.error) throw clients.error;
  if (usage.error) throw usage.error;
  const today = new Map((usage.data || []).map((row) => [row.client_id, row.requests]));
  return (clients.data || []).map((client) => ({ ...client, requests_today: today.get(client.id) || 0 }));
}

/** Create a client; returns `{ client, key }`. The key is shown once. */
export async function createApiClient({ name, contactEmail, notes, perMinuteLimit, perDayLimit }) {
  const key = generateApiKey();
  const row = {
    name: name.trim(),
    contact_email: contactEmail?.trim() || null,
    notes: notes?.trim() || null,
    key_prefix: key.slice(0, KEY_PREFIX.length + 4),
    key_hash: await hashApiKey(key),
    per_minute_limit: perMinuteLimit,
    per_day_limit: perDayLimit,
  };
  const { data, error } = await supabase.from("api_clients").insert(row).select(CLIENT_COLUMNS).single();
  if (error) throw error;
  return { client: { ...data, requests_today: 0 }, key };
}

/**
 * Cancel a key. Read back, because an RLS-refused UPDATE reports success with
 * zero rows. Calls already cached at the edge keep being answered until their
 * cache time runs out (at most an hour for finished events).
 */
export async function revokeApiClient(id) {
  const { data, error } = await supabase
    .from("api_clients")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .is("revoked_at", null)
    .select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("The key was not cancelled (already cancelled, or no permission).");
}
