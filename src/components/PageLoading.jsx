import "./pageLoading.css";
import figure from "./pageLoadingFigure.svg?raw";
import { useOnlineStatus } from "../hooks/useOnlineStatus";

// The page loading animation: two players throwing a disc back and forth, with
// a message underneath (the page's own `label` is read to screen readers only).
// Hidden for the first 0.75 s, so a quick load shows nothing; light pages get
// dark figures automatically. Pages waiting for data pair it with
// useMinimumLoading, which keeps it up for at least 0.5 s once shown and passes
// `leaving` for its fade-out. With no connection it says so instead, and pages
// also show it in place of an error caused by being offline.
//
// The CSS and the figure are each in one file (pageLoading.css,
// pageLoadingFigure.svg); vite.config.js copies both into index.html for the
// first load, before any JavaScript. The CSS is imported here as well, so the
// component never depends on index.html (an installed app's service worker can
// serve an index.html older than the JavaScript).

// Only ever seen once a load has taken 0.75 s. The first-load copy in
// index.html repeats the loading one; keep them in step.
const LOADING_MESSAGE = "Loading is taking long, maybe go practise your throws...";
const OFFLINE_MESSAGE = "No connection, go touch some grass...";

export default function PageLoading({
  label = "Loading...",
  message = LOADING_MESSAGE,
  leaving = false,
  className = "",
  textClassName = "text-ink-muted",
  prompt = "",
}) {
  const online = useOnlineStatus();
  if (prompt) {
    // Waiting for the user to choose something (an event, a match): shown at
    // once, with the prompt as the line underneath.
    return (
      <div className={`sc-load is-prompt flex flex-col items-center gap-3 px-4 py-8 text-center text-sm ${textClassName} ${className}`}>
        <div className="w-full" dangerouslySetInnerHTML={{ __html: figure }} />
        <p>{prompt}</p>
      </div>
    );
  }
  return (
    <div role="status" className={`sc-load${leaving ? " is-leaving" : ""} flex flex-col items-center gap-3 px-4 py-8 text-center text-sm ${textClassName} ${className}`}>
      {/* Static markup bundled with the app, never user content. */}
      <div className="w-full" dangerouslySetInnerHTML={{ __html: figure }} />
      <p>
        <span className="sr-only">{online ? label : "No connection."} </span>
        <span aria-hidden="true">{online ? message : OFFLINE_MESSAGE}</span>
      </p>
    </div>
  );
}
