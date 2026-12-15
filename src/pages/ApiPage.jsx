import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { Input, SectionShell } from "../components/ui/primitives";
import {
  MAX_ACTIVE_OWN_KEYS,
  createOwnApiKey,
  listOwnApiKeys,
  revokeOwnApiKey,
} from "../services/apiClientService";
import { getSiteOrigin } from "../utils/pageMeta";
import { DATA_LICENCE, OPENAPI_URL, PUBLIC_API_ENDPOINTS } from "../../api/_lib/publicApi/openapi.js";
import { describeError } from "../utils/errorMessages";

// /user/api: the public API's guide, then the signed-in user's own keys.
// The API itself is api/public-v1.js. The endpoint table and the licence come
// from api/_lib/publicApi/openapi.js, which also builds the OpenAPI
// description; keep the rest of this page in step with its fields
// (serialise.js), words (vocab.js), cache times (http.js) and the limits in
// docs/public-api-self-service.sql.

const BASE_URL = `${getSiteOrigin()}/api/v1`;

const ENDPOINTS = PUBLIC_API_ENDPOINTS.map((endpoint) => ({
  path: endpoint.path,
  params: endpoint.query.join(", "),
  description: endpoint.description,
}));

const PARAMETERS = [
  { name: "{event}", values: "The event's id, or the slug from its StallCount address (such as mixed-nationals-2026)." },
  { name: "status", values: "Events: upcoming, live, finished, cancelled. Matches: scheduled, live, halftime, finished, forfeit, cancelled, postponed." },
  { name: "division, team", values: "An id (UUID) taken from an earlier response." },
  { name: "updated_since", values: "An ISO 8601 date and time. Returns only matches changed since then, so you can poll cheaply." },
];

const ERRORS = [
  { status: "400", code: "invalid_parameter, unknown_parameter", meaning: "A query parameter is wrong or not accepted on this endpoint." },
  { status: "401", code: "missing_api_key, invalid_api_key, revoked_api_key", meaning: "No key was sent, or the key is wrong or cancelled." },
  { status: "404", code: "not_found", meaning: "The event, match, team or player does not exist." },
  { status: "429", code: "rate_limited, daily_limit_reached", meaning: "A limit was reached. Wait for the number of seconds in Retry-After." },
  { status: "501", code: "not_available", meaning: "This feature is not available yet." },
  { status: "502, 503", code: "upstream_error, unavailable", meaning: "A temporary problem on our side. Try again shortly." },
];

const CURL_EXAMPLE = `curl -H "X-Api-Key: YOUR_KEY" \\
  ${BASE_URL}/events?status=live`;

const JS_EXAMPLE = `const response = await fetch("${BASE_URL}/events?status=live", {
  headers: { "X-Api-Key": process.env.STALLCOUNT_API_KEY },
});
const { data, meta } = await response.json();`;

const RESPONSE_EXAMPLE = `{
  "data": [
    {
      "id": "8f0c…",
      "slug": "mixed-nationals-2026",
      "name": "Mixed Nationals 2026",
      "type": "tournament",
      "status": "live",
      "start_date": "2026-12-12",
      "end_date": "2026-12-14",
      "location": "Stellenbosch",
      "url": "${getSiteOrigin()}/events/mixed-nationals-2026"
    }
  ],
  "meta": {
    "api_version": "1",
    "generated_at": "2026-12-14T09:30:00.000Z",
    "next_cursor": null,
    "licence": {
      "id": "${DATA_LICENCE.id}",
      "url": "${DATA_LICENCE.url}",
      "attribution": "${DATA_LICENCE.attribution}"
    }
  }
}`;

const MATCH_FIELDS = [
  ["status", "scheduled, live, halftime, finished, forfeit, cancelled, postponed or unknown."],
  ["start_time", "ISO 8601, UTC."],
  ["team_a, team_b", "{ id, name, short_name }, or null while a playoff slot is still to be decided."],
  ["score_a, score_b", "Whole numbers. Null for a forfeit, which carries no score."],
  ["winner", "team_a, team_b or null (not finished, or a draw)."],
  ["forfeited_by", "For a forfeit, the side that forfeited."],
  ["round_name", "The playoff game's name, such as Semifinal 1; null for pool games."],
  ["result_confirmed", "True once both captains have confirmed the result."],
  ["venue", "{ id, name, city, address, latitude, longitude }, or null."],
  ["stream", "{ provider, url } when the match has a stream or replay."],
  ["updated_at", "When the match last changed."],
  ["url", "The match's page on StallCount."],
];

function CodeBlock({ children }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-border bg-black/30 p-3 font-mono text-sm leading-relaxed text-ink">
      <code>{children}</code>
    </pre>
  );
}

function Code({ children }) {
  return <code className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[0.9em] text-ink">{children}</code>;
}

function DocSection({ title, children }) {
  return (
    <section className="space-y-3 border-t border-border pt-5">
      <h2 className="text-xl font-semibold text-ink">{title}</h2>
      <div className="space-y-3 text-sm leading-relaxed text-ink">{children}</div>
    </section>
  );
}

function formatDateTime(iso) {
  if (!iso) return "Never";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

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
    <div className="space-y-3 rounded-lg border border-border p-4" role="status">
      <p className="text-sm font-semibold text-ink">Your new key: {client.name}</p>
      <p className="text-sm text-ink">
        Copy it now and keep it somewhere safe. It is not stored and cannot be shown again; if you lose it, cancel it
        and create a new one.
      </p>
      <p className="break-all rounded-md border border-border bg-black/30 px-3 py-2 font-mono text-sm text-ink">{apiKey}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="sc-button text-sm" onClick={copy}>
          {copied ? "Copied" : "Copy key"}
        </button>
        <button type="button" className="sc-button is-ghost text-sm" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

function ApiKeyManager({ userId }) {
  const [keys, setKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(null);
  const [revokingId, setRevokingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setKeys(await listOwnApiKeys(userId));
      setError("");
    } catch (err) {
      setError(describeError(err, { action: "load your API keys" }));
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const activeCount = keys.filter((key) => !key.revoked_at).length;
  const atLimit = activeCount >= MAX_ACTIVE_OWN_KEYS;

  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await createOwnApiKey(name);
      setCreated(result);
      setName("");
      setKeys((current) => [result.client, ...current]);
    } catch (err) {
      setError(describeError(err, { action: "create the key" }));
    } finally {
      setSaving(false);
    }
  };

  const revoke = async (key) => {
    if (!window.confirm(`Cancel the key "${key.name}"? Anything using it will stop working within the hour.`)) return;
    setRevokingId(key.id);
    setError("");
    try {
      await revokeOwnApiKey(key.id);
      await load();
    } catch (err) {
      setError(describeError(err, { action: "cancel the key" }));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section id="keys" className="space-y-4 border-t border-border pt-5">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold text-ink">Your API keys</h2>
        <p className="text-sm text-ink">
          You can have up to {MAX_ACTIVE_OWN_KEYS} active keys. Use a separate key for each website or app, so you can
          cancel one without affecting the others.
        </p>
      </div>

      {created ? <NewKeyNotice client={created.client} apiKey={created.key} onDone={() => setCreated(null)} /> : null}

      {error ? (
        <p className="text-sm text-[var(--sc-warning-ink)]" role="alert">
          {error}
        </p>
      ) : null}

      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-sm font-semibold text-ink">Key name</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="For example: club website"
            maxLength={80}
            disabled={atLimit}
          />
        </label>
        <button type="submit" className="sc-button" disabled={!name.trim() || saving || atLimit}>
          {saving ? "Creating…" : "Create key"}
        </button>
      </form>
      {atLimit ? (
        <p className="text-sm text-ink">Cancel a key below before creating another.</p>
      ) : null}

      {loading ? (
        <p className="text-sm text-ink">Loading your keys…</p>
      ) : keys.length === 0 ? (
        <p className="text-sm text-ink">You have no API keys yet.</p>
      ) : (
        <ul className="divide-y divide-[var(--sc-divider)]">
          {keys.map((key) => (
            <li key={key.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-semibold text-ink">
                  {key.name}
                  {key.revoked_at ? <span className="ml-2 font-normal text-ink">Cancelled</span> : null}
                </p>
                <p className="text-sm text-ink">
                  <span className="font-mono">{key.key_prefix}…</span> · Created {formatDateTime(key.created_at)} · Last
                  used {formatDateTime(key.last_used_at)}
                </p>
                {!key.revoked_at ? (
                  <p className="text-sm text-ink">
                    {key.requests_today.toLocaleString("en-GB")} of {key.per_day_limit.toLocaleString("en-GB")} requests
                    today · {key.per_minute_limit} a minute
                  </p>
                ) : null}
              </div>
              {!key.revoked_at ? (
                <button
                  type="button"
                  className="sc-button is-danger shrink-0 text-sm"
                  onClick={() => revoke(key)}
                  disabled={revokingId === key.id}
                >
                  {revokingId === key.id ? "Cancelling…" : "Cancel key"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function ApiPage() {
  const { session } = useAuth();
  const userId = session?.user?.id;

  return (
    <div className="pb-16 text-ink">
      <SectionShell className="space-y-6">
        <div className="space-y-3">
          <Link to="/user" className="text-sm text-ink hover:underline">
            ← Profile
          </Link>
<h1 className="text-h1 font-semibold text-ink">StallCount API</h1>
          <p className="text-body text-ink">
            Read-only access to StallCount's events, matches, standings, brackets, rosters, player statistics and spirit scores, for club websites, apps, fantasy leagues and anyone else in the community. It is free to use.
          </p>
        </div>

        <DocSection title="Getting started">
          <ol className="list-decimal space-y-1 pl-5">
            <li>
              Create a key at the <a href="#keys" className="sc-theme-link">bottom of this page</a>.
            </li>
            <li>
              Send it with every request in the <Code>X-Api-Key</Code> header.
            </li>
            <li>
              Start from <Code>/events</Code> and follow the ids in each response.
            </li>
          </ol>
          <p>
            Base address: <Code>{BASE_URL}</Code>. Opening it without a key lists every endpoint.
          </p>
          <p>
            The full description, every field included, is published in the OpenAPI format at{" "}
            <a href={OPENAPI_URL} className="sc-theme-link font-mono underline" target="_blank" rel="noreferrer">
              {OPENAPI_URL}
            </a>
            , with no key needed. Load it into Postman, Swagger UI or a code generator to explore the API or to
            generate a client.
          </p>
          <CodeBlock>{CURL_EXAMPLE}</CodeBlock>
          <CodeBlock>{JS_EXAMPLE}</CodeBlock>
          <p>
            Keep your key on your server. A key placed in a web page's own code can be read by anyone who opens it, and
            their use would count against your limits.
          </p>
        </DocSection>

        <DocSection title="Endpoints">
          <p>All endpoints use GET and return JSON.</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-ink">
                  <th className="py-2 pr-4 font-semibold">Path</th>
                  <th className="py-2 pr-4 font-semibold">Parameters</th>
                  <th className="py-2 font-semibold">Returns</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sc-divider)]">
                {ENDPOINTS.map((endpoint) => (
                  <tr key={endpoint.path} className="align-top">
                    <td className="py-2 pr-4 font-mono text-ink">{endpoint.path}</td>
                    <td className="py-2 pr-4 font-mono">{endpoint.params || "–"}</td>
                    <td className="py-2">{endpoint.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="space-y-2">
            {PARAMETERS.map((parameter) => (
              <div key={parameter.name}>
                <dt className="font-mono text-ink">{parameter.name}</dt>
                <dd>{parameter.values}</dd>
              </div>
            ))}
          </dl>
          <p>A parameter an endpoint does not accept is refused with an error rather than ignored, so typos show up.</p>
        </DocSection>

        <DocSection title="Responses">
          <p>
            Every response has the same shape: the result in <Code>data</Code>, and <Code>meta</Code> with the API
            version, when the answer was produced and the data licence. Today every list is complete in one response and{" "}
            <Code>next_cursor</Code> is null. Check it anyway: if a list is ever split into pages, it will hold a value,
            and repeating the request with <Code>cursor</Code> set to that value returns the next page.
          </p>
          <CodeBlock>{RESPONSE_EXAMPLE}</CodeBlock>
          <p>
            Times are ISO 8601 in UTC; dates are <Code>YYYY-MM-DD</Code>. Ids are UUIDs and never change. A value that is
            not known is <Code>null</Code>, never left out. Event <Code>type</Code> is league, tournament, season or
            other, and player <Code>gender</Code> is male or female.
          </p>
          <p className="text-ink">A match has these fields:</p>
          <dl className="space-y-2">
            {MATCH_FIELDS.map(([field, meaning]) => (
              <div key={field}>
                <dt className="font-mono text-ink">{field}</dt>
                <dd>{meaning}</dd>
              </div>
            ))}
          </dl>
          <p>
            Spirit scores use the five WFDF categories by name: Rules knowledge &amp; use, Fouls &amp; body contact,
            Fair-mindedness, Positive attitude &amp; self-control, and Communication, each scored 0 to 4.
          </p>
        </DocSection>

        <DocSection title="Limits and caching">
          <p>
            Each key may make 60 requests a minute and 10,000 a day (the day runs in UTC). Successful responses carry{" "}
            <Code>X-RateLimit-Limit</Code>, the limit a minute. Over a limit you receive 429 with{" "}
            <Code>Retry-After</Code>, the number of seconds to wait.
          </p>
          <p>
            Answers are cached for each key: about 15 seconds for live matches, a minute for standings and statistics,
            ten minutes for other information, and an hour or more for finished events. A request answered from the
            cache does not count against your limits, so polling a live match every 15 seconds is fine.
          </p>
          <p>
            Every response has an <Code>ETag</Code>. Send it back in <Code>If-None-Match</Code> and an unchanged answer
            returns 304 with no body. For match lists, <Code>updated_since</Code> returns only what changed.
          </p>
        </DocSection>

        <DocSection title="Errors">
          <p>
            Errors return a status code and a body of the form{" "}
            <Code>{'{ "error": { "code": "…", "message": "…" } }'}</Code>.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-ink">
                  <th className="py-2 pr-4 font-semibold">Status</th>
                  <th className="py-2 pr-4 font-semibold">Code</th>
                  <th className="py-2 font-semibold">Meaning</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sc-divider)]">
                {ERRORS.map((row) => (
                  <tr key={row.status} className="align-top">
                    <td className="py-2 pr-4 font-mono text-ink">{row.status}</td>
                    <td className="py-2 pr-4 font-mono">{row.code}</td>
                    <td className="py-2">{row.meaning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DocSection>

        <DocSection title="Licence and attribution">
          <p>
            StallCount is free and run for the community. Its data is licensed under the{" "}
            <a href={DATA_LICENCE.url} className="sc-theme-link underline" target="_blank" rel="noreferrer">
              {DATA_LICENCE.name}
            </a>{" "}
            licence (CC BY 4.0): you may use, share and adapt it for any purpose, as long as you clearly credit StallCount
            wherever you show it. For example:
          </p>
          <CodeBlock>{DATA_LICENCE.attribution}</CodeBlock>
          <p>
            Link to StallCount where you can; events, teams and matches carry a <Code>url</Code> for this. Every response
            repeats the licence and this text in <Code>meta.licence</Code>.
          </p>
          <p>
            The licence does not grant privacy or publicity rights. Use players&apos; names and statistics in line with
            the privacy law that applies to you. StallCount&apos;s source code is open under the Apache License 2.0.
          </p>
        </DocSection>

        <DocSection title="Versions and fair use">
          <p>
            This is version 1. Within it, new fields may be added, and new words may join a list of words such as a
            status, but nothing will be renamed or removed. Ignore fields you do not recognise, and treat an unknown
            word as you would <Code>unknown</Code> or <Code>other</Code>. A change that would break existing code becomes
            version 2, and version 1 keeps running for at least six months after that.
          </p>
          <p>
            Not in version 1: the point-by-point match log, webhooks and embeddable widgets. Dates of birth and contact
            details are never available.
          </p>
          <p>Keys used to harm the service or its players may be cancelled.</p>
        </DocSection>

        {userId ? <ApiKeyManager userId={userId} /> : null}
      </SectionShell>
    </div>
  );
}
