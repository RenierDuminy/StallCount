// Dev server only. The scorekeeper console in the main states of the primary /
// secondary scorekeeper rules, side by side, so the bars and the takeover
// popup can be tuned without several phones and accounts. Each frame is the
// real console (ScorekeeperPreviewFrame) on the example match; nothing is
// written to the database.
import { useState } from "react";
import { Link } from "react-router-dom";
import { SectionShell } from "../../components/ui/primitives";
import usePersistentState from "../../hooks/usePersistentState";
import {
  SAM_PROFILE_NAMES,
  SCOREKEEPER_PREVIEW_FRAME_PATH,
  SCOREKEEPER_PREVIEW_SCENARIOS,
} from "./scorekeeperPreviewScenarios";

const SIZES = {
  // The screen shared by iPhone 14 Pro, 15, 15 Pro and 16: 393 x 852
  // CSS pixels, the most common size among iPhones in use.
  phone: { label: "iPhone (393 × 852)", width: 393, height: 852, scale: 1 },
  pc: { label: "PC (shown at half size)", width: 1440, height: 900, scale: 0.5 },
};

const linkClass = "text-sm font-semibold text-[var(--sc-light-primary)] hover:underline";

function ScenarioFrame({ scenario, size, samName, reloadKey }) {
  const [ownKey, setOwnKey] = useState(0);
  const src = `${SCOREKEEPER_PREVIEW_FRAME_PATH}/${encodeURIComponent(scenario.id)}?mode=full&setup=1&name=${samName}`;
  const boxWidth = size.width * size.scale;
  const boxHeight = size.height * size.scale;

  return (
    <article className="space-y-2" style={{ width: boxWidth }}>
      <div className="space-y-1">
        <h3 className="text-small font-semibold text-ink">{scenario.title}</h3>
        <p className="text-caption text-ink-muted">{scenario.description}</p>
        <div className="flex gap-4">
          <button type="button" className={linkClass} onClick={() => setOwnKey((key) => key + 1)}>
            Reload
          </button>
          <a href={src} target="_blank" rel="noreferrer" className={linkClass}>
            Open on its own
          </a>
        </div>
      </div>
      <div
        className="overflow-hidden rounded-xl border border-border bg-white"
        style={{ width: boxWidth, height: boxHeight }}
      >
        <iframe
          key={`${reloadKey}-${ownKey}-${samName}`}
          title={scenario.title}
          src={src}
          loading="lazy"
          style={{
            width: size.width,
            height: size.height,
            border: 0,
            transform: size.scale === 1 ? undefined : `scale(${size.scale})`,
            transformOrigin: "top left",
          }}
        />
      </div>
    </article>
  );
}

export default function ScorekeeperPreviewPage() {
  const [sizeKey, setSizeKey] = usePersistentState("scorekeeper-preview:size", "phone");
  const [samName, setSamName] = usePersistentState("scorekeeper-preview:sam-name", "name");
  const [reloadKey, setReloadKey] = useState(0);
  const size = SIZES[sizeKey] || SIZES.phone;
  const groups = [];
  for (const scenario of SCOREKEEPER_PREVIEW_SCENARIOS) {
    let group = groups.find((item) => item.name === scenario.group);
    if (!group) {
      group = { name: scenario.group, scenarios: [] };
      groups.push(group);
    }
    group.scenarios.push(scenario);
  }

  return (
    <div className="sc-theme-light min-h-screen pb-16 text-ink">
      <div className="sc-theme-band">
        <SectionShell as="header" className="w-full max-w-none space-y-3 py-4 sm:py-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-h2 font-semibold text-ink">Scorekeeper console preview</h1>
              <p className="max-w-3xl text-sm text-ink-muted">
                The real console on Long Donkeys v Ghost (Mixed Nationals 2026), once for each screen: setup, every
                banner, each popup and the scorekeeper roles. Each frame clicks through by itself; you can then use it like
                the console. Nothing is saved to the database. Edit the console with the dev server running and the frames reload with the change.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link to="/admin/system" className="sc-button text-sm">
                System admin
              </Link>
              <Link to="/admin/system/notification-preview" className="sc-button text-sm">
                Notification preview
              </Link>
            </div>
          </div>
        </SectionShell>
      </div>

      <SectionShell as="main" className="w-full max-w-none space-y-8 py-4 sm:py-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex gap-1 rounded-full border border-border p-1" role="group" aria-label="Screen size">
            {Object.entries(SIZES).map(([key, option]) => (
              <button
                key={key}
                type="button"
                aria-pressed={sizeKey === key}
                onClick={() => setSizeKey(key)}
                className={`rounded-full px-3 py-1 text-sm font-semibold ${
                  sizeKey === key ? "bg-[var(--sc-light-primary)] text-white" : "text-ink-muted"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-ink-muted">Sam&apos;s profile</span>
            <div className="flex gap-1 rounded-full border border-border p-1" role="group" aria-label="Sam's profile">
              {Object.entries(SAM_PROFILE_NAMES).map(([key, option]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={samName === key}
                  onClick={() => setSamName(key)}
                  className={`rounded-full px-3 py-1 text-sm font-semibold ${
                    samName === key ? "bg-[var(--sc-light-primary)] text-white" : "text-ink-muted"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <button type="button" className={linkClass} onClick={() => setReloadKey((key) => key + 1)}>
            Reload all
          </button>
        </div>

        {groups.map((group) => (
          <section key={group.name} className="space-y-4" aria-label={group.name}>
            <h2 className="sc-theme-rule pb-2 text-lead font-semibold text-ink">{group.name}</h2>
            <div className="flex flex-wrap gap-6">
              {group.scenarios.map((scenario) => (
                <ScenarioFrame
                  key={scenario.id}
                  scenario={scenario}
                  size={size}
                  samName={samName}
                  reloadKey={reloadKey}
                />
              ))}
            </div>
          </section>
        ))}
      </SectionShell>
    </div>
  );
}
