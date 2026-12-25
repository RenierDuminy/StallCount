import { useState } from "react";
import { Card, Textarea } from "../../components/ui/primitives";
import { getAiReadiness, parseAiResponse } from "./wizardAiImport";

/**
 * The setup wizard's "AI helper" popup: copy the context (the event so far
 * and the answer format) into any AI, paste its answer back, check it, then
 * fill the matches and playoff sketches. The check refuses anything that
 * does not fit the event; the wizard's own review still runs before saving.
 */
export default function WizardAiHelperDialog({ buildContext, checkOptions, onApply, onClose }) {
  const [copied, setCopied] = useState("");
  const [answer, setAnswer] = useState("");
  const [result, setResult] = useState(null);

  async function handleCopy() {
    const text = buildContext();
    try {
      await navigator.clipboard.writeText(text);
      setCopied("Copied. Paste it into your AI, then add the schedule at the end.");
    } catch {
      setCopied("Copying was blocked by the browser. Select the text below and copy it instead.");
      setResult({ contextFallback: text });
    }
  }

  function handleCheck() {
    setResult(parseAiResponse(answer, checkOptions));
  }

  const readiness = getAiReadiness(checkOptions);
  const blocked = readiness.some((item) => item.required && !item.done);
  const ready = result && !result.contextFallback && !result.errors.length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-3 py-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wizard-ai-helper-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <Card className="relative max-h-[94vh] w-full max-w-2xl space-y-4 overflow-auto p-4 shadow-none! sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="wizard-ai-helper-title" className="text-xl font-semibold text-ink">
            AI helper
          </h2>
          <button type="button" className="sc-button is-ghost" onClick={onClose}>
            Close
          </button>
        </div>

        <section className="space-y-2">
          <p className="text-sm font-semibold text-ink">Before you start</p>
          <ul className="space-y-1 text-sm">
            {readiness.map((item) => (
              <li key={item.label} className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    item.done ? "bg-[var(--sc-button-bg)] text-black" : item.required ? "bg-[var(--sc-button-danger-bg)] text-white" : "bg-yellow-400 text-black"
                  }`}
                >
                  {item.done ? "✓" : "!"}
                </span>
                <span className={item.done ? "text-ink-muted" : "text-ink"}>
                  {item.label}
                  {!item.done && !item.required ? " (optional)" : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-2 border-t border-border pt-4">
          <p className="text-sm font-semibold text-ink">1. Copy the context</p>
          <p className="text-sm text-ink-muted">
            It holds the event so far (divisions, pools, teams, fields, matches already set up, playoff templates)
            and the rules for the answer. Paste it into any AI with your schedule.
          </p>
          <button type="button" className="sc-button" onClick={handleCopy} disabled={blocked}>
            Copy context
          </button>
          {blocked ? <p className="text-sm text-ink-muted">Finish the items marked ! above first.</p> : null}
          {copied ? <p className="text-sm text-ink-muted">{copied}</p> : null}
          {result?.contextFallback ? (
            <Textarea rows={6} readOnly value={result.contextFallback} onFocus={(event) => event.target.select()} />
          ) : null}
        </section>

        <section className="space-y-2 border-t border-border pt-4">
          <p className="text-sm font-semibold text-ink">2. Paste the answer</p>
          <Textarea
            rows={8}
            value={answer}
            onChange={(event) => {
              setAnswer(event.target.value);
              setResult(null);
            }}
            placeholder='{ "matches": [ ... ], "playoffs": [ ... ] }'
          />
          <button type="button" className="sc-button" onClick={handleCheck} disabled={!answer.trim()}>
            Check answer
          </button>
        </section>

        {result && !result.contextFallback ? (
          <section className="space-y-2 border-t border-border pt-4 text-sm">
            {result.errors.length ? (
              <div className="sc-alert is-error space-y-1">
                <p className="font-semibold">
                  {result.errors.length} problem{result.errors.length === 1 ? "" : "s"}. Nothing will be added until they are fixed
                  (ask the AI to correct them, or edit the answer).
                </p>
                <ul className="list-disc pl-5">
                  {result.errors.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {result.warnings.length ? (
              <div className="rounded-xl border border-yellow-400/50 bg-yellow-400/10 px-3 py-2 text-yellow-100">
                <ul className="list-disc space-y-0.5 pl-5">
                  {result.warnings.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {ready ? (
              <>
                <p className="text-ink">
                  Ready to add {result.matches.length} match{result.matches.length === 1 ? "" : "es"}
                  {result.playoffs.length
                    ? ` and ${result.playoffs.length} playoff bracket${result.playoffs.length === 1 ? "" : "s"}`
                    : ""}
                  .{result.playoffs.length ? " Playoff brackets show a preview on the Playoffs step." : ""}
                </p>
                <button
                  type="button"
                  className="sc-button"
                  onClick={() => {
                    onApply(result);
                    onClose();
                  }}
                >
                  Fill matches and playoffs
                </button>
              </>
            ) : null}
          </section>
        ) : null}
      </Card>
    </div>
  );
}

