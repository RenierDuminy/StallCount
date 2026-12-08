import { useCallback, useEffect, useState } from "react";
import { Field, Input, Textarea } from "../../components/ui/primitives";
import { createApiClient, listApiClients, revokeApiClient } from "../../services/apiClientService";
import { describeError } from "../../utils/errorMessages";

const DEFAULT_PER_MINUTE = 60;
const DEFAULT_PER_DAY = 10000;

function formatDateTime(iso) {
  if (!iso) return "Never";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

const toLimit = (value, fallback) => {
  const number = Number.parseInt(value, 10);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

function NewKeyNotice({ client, apiKey, onDone }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="sc-alert space-y-2" role="status">
      <p className="text-sm font-semibold text-ink">Key for {client.name}</p>
      <p className="text-sm text-ink-muted">
        Copy it now and send it to them. It is not stored and cannot be shown again; a lost key is replaced with a new
        one.
      </p>
      <p className="break-all rounded-md border border-border bg-white px-3 py-2 font-mono text-sm text-ink">{apiKey}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="sc-button is-primary text-sm" onClick={copy}>
          {copied ? "Copied" : "Copy key"}
        </button>
        <button type="button" className="sc-button text-sm" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

function CreateClientForm({ onCreated }) {
  const [name, setName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [perMinute, setPerMinute] = useState(String(DEFAULT_PER_MINUTE));
  const [perDay, setPerDay] = useState(String(DEFAULT_PER_DAY));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("Give the client a name.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await createApiClient({
        name,
        contactEmail,
        notes,
        perMinuteLimit: toLimit(perMinute, DEFAULT_PER_MINUTE),
        perDayLimit: toLimit(perDay, DEFAULT_PER_DAY),
      });
      setName("");
      setContactEmail("");
      setNotes("");
      setPerMinute(String(DEFAULT_PER_MINUTE));
      setPerDay(String(DEFAULT_PER_DAY));
      onCreated(result);
    } catch (err) {
      setError(describeError(err, { action: "Create key", technical: true }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="space-y-3" onSubmit={submit}>
      <div className="sc-theme-rule pb-2">
        <h2 className="text-h2 font-semibold text-ink">New key</h2>
      </div>
      <Field label="Name" hint="The website or league, as you will recognise it.">
        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required />
      </Field>
      <Field label="Contact email">
        <Input type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Requests a minute">
          <Input type="number" min="1" value={perMinute} onChange={(event) => setPerMinute(event.target.value)} />
        </Field>
        <Field label="Requests a day">
          <Input type="number" min="1" value={perDay} onChange={(event) => setPerDay(event.target.value)} />
        </Field>
      </div>
      <Field label="Notes">
        <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
      </Field>
      {error ? <p className="text-sm font-semibold text-red-700">{error}</p> : null}
      <button type="submit" className="sc-button is-primary text-sm" disabled={saving}>
        {saving ? "Creating..." : "Create key"}
      </button>
    </form>
  );
}

/**
 * Keys for the public API (/api/v1). Requests are counted only when the
 * database is read (edge cache misses), so "Today" is lower than the calls a
 * client makes. Limits are changed in the Data tab (api_clients).
 */
export default function ApiClientsPanel() {
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [newKey, setNewKey] = useState(null);

  const load = useCallback(async () => {
    try {
      const rows = await listApiClients();
      setClients(rows);
      setError("");
    } catch (err) {
      setError(describeError(err, { action: "Load API keys", technical: true }));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    listApiClients()
      .then((rows) => {
        if (active) setClients(rows);
      })
      .catch((err) => {
        if (active) setError(describeError(err, { action: "Load API keys", technical: true }));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const revoke = async (client) => {
    if (!window.confirm(`Cancel the key for ${client.name}? Their requests will be refused from now on.`)) return;
    try {
      await revokeApiClient(client.id);
      await load();
    } catch (err) {
      setError(describeError(err, { action: "Cancel key", technical: true }));
    }
  };

  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <section className="space-y-3">
        <div className="sc-theme-rule pb-2">
          <h2 className="text-h2 font-semibold text-ink">API keys</h2>
        </div>
        <p className="max-w-3xl text-sm text-ink-muted">
          Read-only access to /api/v1 for websites and fantasy leagues. Today counts the requests that reached the
          database (UTC day); repeat requests answered from the cache are not counted. Change a client&apos;s limits in
          the Data tab, table api_clients.
        </p>
        {error ? <div className="sc-alert is-error">{error}</div> : null}
        {newKey ? <NewKeyNotice client={newKey.client} apiKey={newKey.key} onDone={() => setNewKey(null)} /> : null}
        {loading && !clients.length ? (
          <p className="py-6 text-sm text-ink-muted">Loading keys...</p>
        ) : !clients.length ? (
          <p className="py-6 text-sm text-ink-muted">No keys yet.</p>
        ) : (
          <div className="overflow-auto rounded-md border border-border bg-white">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">Client</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Key</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Limits</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Today</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Last used</th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sc-divider)]">
                {clients.map((client) => (
                  <tr key={client.id} className="sc-theme-row align-top">
                    <td className="px-3 py-2">
                      <div className="font-semibold text-ink">{client.name}</div>
                      {client.contact_email ? <div className="text-ink-muted">{client.contact_email}</div> : null}
                      {client.notes ? <div className="text-xs text-ink-muted">{client.notes}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-ink">{client.key_prefix}…</td>
                    <td className="whitespace-nowrap px-3 py-2 text-ink">
                      {client.per_minute_limit} a minute
                      <div className="text-ink-muted">{client.per_day_limit.toLocaleString("en-GB")} a day</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-ink">{client.requests_today.toLocaleString("en-GB")}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-ink-muted">{formatDateTime(client.last_used_at)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {client.revoked_at ? (
                        <span className="text-ink-muted">Cancelled {formatDateTime(client.revoked_at)}</span>
                      ) : (
                        <button type="button" className="sc-button is-danger text-sm" onClick={() => revoke(client)}>
                          Cancel key
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <CreateClientForm
        onCreated={(result) => {
          setNewKey(result);
          setClients((current) => [result.client, ...current]);
        }}
      />
    </div>
  );
}
