// Every push notification the dispatcher can send, side by side, worked out by
// the same wording code the server runs (supabase/functions/_shared/
// notificationText.js, imported directly). Change that file with `npm run dev`
// open and this page follows, so the wording can be tuned on one device with
// one account. "Show on this device" draws the notification through the
// service worker exactly as src/sw.js would, without any push being sent.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Field, Input, Select, SectionShell } from "../../components/ui/primitives";
import usePersistentState from "../../hooks/usePersistentState";
import {
  SILENT_EVENT_CODES,
  buildNotificationText,
  buildPlayerNotificationText,
} from "../../../supabase/functions/_shared/notificationText.js";
import { TARGET_TOPIC_OPTIONS, TOPIC_EVENT_CODES } from "../../constants/notificationTopics";

const PREVIEW_URL = "/admin/system/notification-preview";
const SAMPLE_MATCH_ID = "preview-match";
const SCORER_ID = "preview-player-1";
const ASSIST_ID = "preview-player-2";

const DEFAULT_SAMPLE = {
  teamA: "Riverside Ultimate",
  teamB: "Harbour City",
  scoreA: "13",
  scoreB: "9",
  actingSide: "A",
  player: "Lerato Dlamini",
  second: "James Fourie",
};

const EVENT_LABELS = {
  match_start: "Match start",
  score: "Score",
  callahan: "Callahan",
  turnover: "Turnover",
  block: "Block",
  timeout_start: "Timeout",
  halftime_start: "Halftime",
  stoppage_start: "Stoppage",
  match_end: "Match end",
  timeout_end: "Timeout ends",
  halftime_end: "Halftime ends",
  stoppage_end: "Play resumes",
};

const TARGET_LABELS = { event: "event", division: "division", team: "team", match: "match" };

// Which follows deliver a code with the general wording, and under which tick box.
function describeGeneralAudience(code) {
  const parts = [];
  for (const [target, options] of Object.entries(TARGET_TOPIC_OPTIONS)) {
    if (target === "player") continue;
    const option = options.find((o) => o.topics.some((t) => (TOPIC_EVENT_CODES[t] || []).includes(code)));
    if (option) parts.push({ target, label: option.label });
  }
  if (!parts.length) return "Nobody";
  const byLabel = new Map();
  for (const { target, label } of parts) {
    byLabel.set(label, [...(byLabel.get(label) || []), TARGET_LABELS[target]]);
  }
  return [...byLabel.entries()]
    .map(([label, targets]) => `${joinWords(targets)} follows with “${label}” ticked`)
    .join("; ")
    .replace(/^./, (c) => c.toUpperCase());
}

function describePlayerAudience(code, name, role) {
  const option = TARGET_TOPIC_OPTIONS.player.find((o) => o.topics.some((t) => (TOPIC_EVENT_CODES[t] || []).includes(code)));
  const who = name || "the player";
  return `People following ${who}${role ? ` (${role})` : ""}, with “${option?.label || "?"}” ticked`;
}

function joinWords(words) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

// The live_events.data the database writes for a log row, from the sample.
function buildEventData(sample, { withPlayer = true, withSecond = true, withTeam = true } = {}) {
  const teamName = sample.actingSide === "B" ? sample.teamB : sample.teamA;
  return {
    match_name: `${sample.teamA} vs ${sample.teamB}`,
    team_name: withTeam ? teamName : null,
    player_name: withPlayer ? sample.player : null,
    player_id: withPlayer ? SCORER_ID : null,
    secondary_player_name: withSecond ? sample.second : null,
    secondary_player_id: withSecond ? ASSIST_ID : null,
  };
}

// Every variation, grouped by event. `follow` is null for the general wording,
// or the followed player's id for a player follow.
function buildScenarios(sample) {
  const scoreA = Number.parseInt(sample.scoreA, 10);
  const scoreB = Number.parseInt(sample.scoreB, 10);
  const match = { teamAName: sample.teamA, teamBName: sample.teamB, scoreA, scoreB };
  const noScore = { teamAName: sample.teamA, teamBName: sample.teamB, scoreA: null, scoreB: null };
  const full = buildEventData(sample);
  const noSecond = buildEventData(sample, { withSecond: false });
  const noNames = buildEventData(sample, { withPlayer: false, withSecond: false });
  const general = describeGeneralAudience;

  const groups = [
    { code: "match_start", items: [{ label: "Everyone following", data: full, match, audience: general("match_start") }] },
    {
      code: "score",
      items: [
        { label: "Scorer and assist named", data: full, match, audience: general("score") },
        { label: "Scorer named, no assist", data: noSecond, match, audience: general("score") },
        { label: "No names logged", data: noNames, match, audience: general("score") },
        { label: "Follows the scorer", data: full, match, follow: SCORER_ID, audience: describePlayerAudience("score", sample.player, "scorer") },
        { label: "Follows the scorer, no assist", data: noSecond, match, follow: SCORER_ID, audience: describePlayerAudience("score", sample.player, "scorer") },
        { label: "Follows the assist", data: full, match, follow: ASSIST_ID, audience: describePlayerAudience("score", sample.second, "assist") },
      ],
    },
    {
      code: "callahan",
      items: [
        { label: "Scorer named", data: noSecond, match, audience: general("callahan") },
        { label: "No name logged", data: noNames, match, audience: general("callahan") },
        { label: "Follows the scorer", data: noSecond, match, follow: SCORER_ID, audience: describePlayerAudience("callahan", sample.player, "scorer") },
      ],
    },
    {
      code: "turnover",
      items: [
        { label: "Thrower named", data: noSecond, match, audience: general("turnover") },
        { label: "No name logged", data: noNames, match, audience: general("turnover") },
        { label: "Follows the thrower", data: noSecond, match, follow: SCORER_ID, audience: describePlayerAudience("turnover", sample.player, "thrower") },
      ],
    },
    {
      code: "block",
      items: [
        { label: "Defender named", data: noSecond, match, audience: general("block") },
        { label: "No name logged", data: noNames, match, audience: general("block") },
        { label: "Follows the defender", data: noSecond, match, follow: SCORER_ID, audience: describePlayerAudience("block", sample.player, "defender") },
      ],
    },
    { code: "timeout_start", items: [{ label: "Team named", data: noNames, match, audience: general("timeout_start") }] },
    { code: "halftime_start", items: [{ label: "Everyone following", data: noNames, match, audience: general("halftime_start") }] },
    { code: "stoppage_start", items: [{ label: "Everyone following", data: noNames, match, audience: general("stoppage_start") }] },
    {
      code: "match_end",
      items: [
        { label: "Score known", data: noNames, match, audience: general("match_end") },
        { label: "Score not available", data: noNames, match: noScore, audience: general("match_end") },
      ],
    },
  ];

  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const playerText = item.follow ? buildPlayerNotificationText(group.code, item.data, item.follow) : null;
      const text = playerText || buildNotificationText(group.code, item.data, item.match);
      return {
        ...item,
        text,
        // A player follow whose row has no player wording gets the general text.
        fellBack: Boolean(item.follow && !playerText),
      };
    }),
  }));
}

// The JSON the dispatcher sends (copy of buildPayload's shape in
// supabase/functions/notification-dispatcher/index.ts).
function buildPayloadPreview(code, text, data) {
  const url = `/matches/${SAMPLE_MATCH_ID}`;
  return {
    title: text.title || "StallCount",
    body: text.body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: "live-event-<id>",
    url,
    data: { ...data, url, eventId: "<id>", matchId: SAMPLE_MATCH_ID, eventType: code },
  };
}

async function showOnThisDevice(text) {
  if (typeof window === "undefined" || !("Notification" in window)) {
    throw new Error("This browser cannot show notifications.");
  }
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notifications are blocked for this site. Allow them in the browser's site settings.");
  }
  // The same options src/sw.js uses for a push, but the tap returns here.
  const title = text.title || "StallCount";
  const options = {
    body: text.body || "Tap to open StallCount.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: `stallcount-preview-${Date.now()}`,
    data: { url: PREVIEW_URL },
    renotify: true,
    vibrate: [100, 50, 100],
    timestamp: Date.now(),
  };
  const registration = await navigator.serviceWorker?.getRegistration?.();
  if (registration) {
    await registration.showNotification(title, options);
  } else {
    new Notification(title, options);
  }
}

function AndroidMock({ text, expanded }) {
  return (
    <div className="w-full max-w-[360px] rounded-3xl bg-white px-4 py-3 shadow-sm ring-1 ring-black/10">
      <div className="flex items-center gap-1.5 text-caption text-slate-600">
        <img src="/icon-192.png" alt="" className="h-4 w-4 rounded-full" />
        <span>StallCount</span>
        <span aria-hidden="true">·</span>
        <span>now</span>
      </div>
      <p className={`mt-1 text-small font-semibold text-slate-900 ${expanded ? "" : "truncate"}`}>{text.title}</p>
      {text.body ? (
        <p className={`text-small text-slate-700 ${expanded ? "" : "truncate"}`}>{text.body}</p>
      ) : null}
    </div>
  );
}

function IphoneMock({ text }) {
  return (
    <div className="flex w-full max-w-[360px] items-start gap-3 rounded-3xl bg-slate-200 px-3.5 py-3 shadow-sm">
      <img src="/icon-192.png" alt="" className="mt-0.5 h-9 w-9 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-small font-semibold text-slate-900">{text.title}</p>
          <span className="shrink-0 text-caption text-slate-500">now</span>
        </div>
        {text.body ? <p className="line-clamp-4 text-small text-slate-800">{text.body}</p> : null}
      </div>
    </div>
  );
}

function ScenarioRow({ code, item, view }) {
  const [status, setStatus] = useState("");
  const payload = useMemo(() => buildPayloadPreview(code, item.text, item.data), [code, item]);
  const handleShow = async () => {
    setStatus("");
    try {
      await showOnThisDevice(item.text);
      setStatus("Sent to this device.");
    } catch (error) {
      setStatus(error?.message || "Could not show the notification.");
    }
  };

  return (
    <div className="grid gap-3 border-t border-border py-4 first:border-t-0 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
      <div className="space-y-1">
        <p className="text-small font-semibold text-ink">{item.label}</p>
        <p className="text-caption text-ink-muted">{item.audience}</p>
        {item.fellBack ? (
          <p className="text-caption text-ink-muted">No player wording for this row: they get the general text.</p>
        ) : null}
        <p className="text-caption text-ink-muted">
          Title {item.text.title.length} characters · body {item.text.body.length}
        </p>
      </div>
      <div className="space-y-2">
        <div className="flex flex-wrap gap-3">
          {view !== "iphone" ? <AndroidMock text={item.text} expanded={view === "android-expanded"} /> : null}
          {view === "both" || view === "iphone" ? <IphoneMock text={item.text} /> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="text-sm font-semibold text-[var(--sc-light-primary)] hover:underline" onClick={handleShow}>
            Show on this device
          </button>
          <details className="text-caption text-ink-muted">
            <summary className="cursor-pointer">Payload</summary>
            <pre className="mt-2 max-w-full overflow-x-auto rounded-lg border border-border p-3 text-caption">
              {JSON.stringify(payload, null, 2)}
            </pre>
          </details>
          {status ? <span className="text-caption text-ink-muted" role="status">{status}</span> : null}
        </div>
      </div>
    </div>
  );
}

export default function NotificationPreviewPage() {
  const [sample, setSample] = usePersistentState("notification-preview:sample", DEFAULT_SAMPLE);
  const [view, setView] = usePersistentState("notification-preview:view", "both");
  const current = { ...DEFAULT_SAMPLE, ...(sample || {}) };
  const groups = useMemo(() => buildScenarios(current), [current.teamA, current.teamB, current.scoreA, current.scoreB, current.actingSide, current.player, current.second]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (key) => (event) => setSample({ ...current, [key]: event.target.value });

  return (
    <div className="sc-theme-light min-h-screen pb-16 text-ink">
      <div className="sc-theme-band">
        <SectionShell as="header" className="w-full max-w-none space-y-3 py-4 sm:py-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-h2 font-semibold text-ink">Notification preview</h1>
              <p className="max-w-3xl text-sm text-ink-muted">
                Every push notification, worked out by the wording code the server uses
                (<code>supabase/functions/_shared/notificationText.js</code>). Change that file with the dev server
                running and this page follows. The server only sends the new wording once the
                notification-dispatcher function is redeployed.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link to="/admin/system" className="sc-button text-sm">
                System admin
              </Link>
            </div>
          </div>
        </SectionShell>
      </div>

      <SectionShell as="main" className="w-full max-w-none space-y-6 py-4 sm:py-5">
        <section className="space-y-3" aria-labelledby="sample-heading">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="sample-heading" className="text-lead font-semibold text-ink">
              Sample match
            </h2>
            <button type="button" className="text-sm font-semibold text-[var(--sc-light-primary)] hover:underline" onClick={() => setSample(DEFAULT_SAMPLE)}>
              Reset sample
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Team A">
              <Input value={current.teamA} onChange={update("teamA")} />
            </Field>
            <Field label="Team B">
              <Input value={current.teamB} onChange={update("teamB")} />
            </Field>
            <Field label="Final score A">
              <Input type="number" min="0" value={current.scoreA} onChange={update("scoreA")} />
            </Field>
            <Field label="Final score B">
              <Input type="number" min="0" value={current.scoreB} onChange={update("scoreB")} />
            </Field>
            <Field label="Team on the entry">
              <Select value={current.actingSide} onChange={update("actingSide")}>
                <option value="A">{current.teamA || "Team A"}</option>
                <option value="B">{current.teamB || "Team B"}</option>
              </Select>
            </Field>
            <Field label="Player (scorer, thrower, defender)">
              <Input value={current.player} onChange={update("player")} />
            </Field>
            <Field label="Second player (assist)">
              <Input value={current.second} onChange={update("second")} />
            </Field>
            <Field label="Show">
              <Select value={view} onChange={(event) => setView(event.target.value)}>
                <option value="both">Android and iPhone</option>
                <option value="android">Android, collapsed</option>
                <option value="android-expanded">Android, expanded</option>
                <option value="iphone">iPhone</option>
              </Select>
            </Field>
          </div>
          <p className="max-w-3xl text-caption text-ink-muted">
            The phone drawings are close to Android and iPhone but not exact: how much of a line fits depends on the
            phone. Use Show on this device for the real thing (it draws the notification here; no push is sent, and
            tapping it comes back to this page). Someone who follows a player named on an entry gets the player
            wording, even if they also follow the team or match.
          </p>
        </section>

        {groups.map((group) => (
          <section key={group.code} aria-labelledby={`n-${group.code}`}>
            <h2 id={`n-${group.code}`} className="sc-theme-rule pb-2 text-lead font-semibold text-ink">
              {EVENT_LABELS[group.code] || group.code}
            </h2>
            <div>
              {group.items.map((item) => (
                <ScenarioRow key={item.label} code={group.code} item={item} view={view} />
              ))}
            </div>
          </section>
        ))}

        <section className="space-y-2" aria-labelledby="silent-heading">
          <h2 id="silent-heading" className="sc-theme-rule pb-2 text-lead font-semibold text-ink">
            No notification
          </h2>
          <p className="max-w-3xl text-sm text-ink-muted">
            These entries are marked sent without alerting anyone (<code>SILENT_EVENT_CODES</code>):{" "}
            {joinWords([...SILENT_EVENT_CODES].map((code) => (EVENT_LABELS[code] || code).toLowerCase()))}.
          </p>
        </section>
      </SectionShell>
    </div>
  );
}
