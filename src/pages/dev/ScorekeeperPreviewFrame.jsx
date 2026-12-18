// Dev server only. One scenario of the scorekeeper console preview, full page
// (the gallery shows it in an iframe so it gets a phone's width and its own
// window). The real console runs on a fake backend; this page clicks through
// match setup, and then whatever the scenario asks, the way a person would.
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import ModularScoreKeeperView from "../scorekeeper/ModularScoreKeeperView";
import { createScorekeeperPreviewBackend, loadScorekeeperPreviewSource } from "./scorekeeperPreviewBackend";
import { SCOREKEEPER_PREVIEW_SCENARIOS, findScorekeeperPreviewScenario } from "./scorekeeperPreviewScenarios";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await sleep(60);
  }
  return check();
}

const buttons = (root) => [...root.querySelectorAll("button")];
const findButton = (root, pattern) => buttons(root).find((button) => pattern.test(button.textContent.trim()));
const findSelectWith = (root, value) =>
  [...root.querySelectorAll("select")].find((select) => [...select.options].some((option) => option.value === value));

function chooseOption(select, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

async function runScenario(root, scenario, backend) {
  const { eventId, pullingTeamId, abbaPattern } = backend.setup;
  const eventSelect = await waitFor(() => findSelectWith(root, eventId));
  if (!eventSelect) return "The event list did not load.";
  chooseOption(eventSelect, eventId);
  const matchSelect = await waitFor(() => findSelectWith(root, backend.matchId));
  if (!matchSelect) return "The match list did not load.";
  chooseOption(matchSelect, backend.matchId);
  const pullSelect = await waitFor(() => findSelectWith(root, pullingTeamId));
  if (pullSelect) chooseOption(pullSelect, pullingTeamId);
  await sleep(250);
  const lineSelect = findSelectWith(root, abbaPattern);
  if (lineSelect) chooseOption(lineSelect, abbaPattern);
  await sleep(500);
  if (scenario.stage === "setup") {
    const submit = findButton(root, /initialise/i);
    submit?.scrollIntoView({ block: "center" });
    return null;
  }

  const submit = findButton(root, /initialise/i);
  if (!submit) return "The initialise button was not found.";
  submit.closest("form")?.requestSubmit();
  // Open once setup has closed and the log shows (a secondary has no add
  // score buttons to wait for).
  const opened = await waitFor(
    () => !findButton(root, /initialise/i) && root.querySelector('button[aria-label="Edit event"]'),
  );
  if (!opened) return "The console did not open.";
  await sleep(800);

  return driveScenario(root, scenario.drive);
}

// The log card (an <article> with an edit button) of the newest entry whose
// text matches, as the log lists newest first.
function findLogEditButton(root, pattern, exclude = null) {
  const card = [...root.querySelectorAll("article")].find(
    (article) =>
      article.querySelector('button[aria-label="Edit event"]') &&
      pattern.test(article.textContent) &&
      !(exclude && exclude.test(article.textContent)),
  );
  return card?.querySelector('button[aria-label="Edit event"]') || null;
}

async function driveScenario(root, drive) {
  if (!drive) return null;
  let target = null;
  if (drive === "openTakeover") {
    target = await waitFor(() => root.querySelector('button[aria-label="Take over scoring"]'));
  } else if (drive === "openAddScore") {
    target = await waitFor(() => findButton(root, /^Score /));
  } else if (drive === "editScore") {
    target = await waitFor(() => findLogEditButton(root, /score|goal/i, /turnover|block|timeout|half|stoppage|match start/i));
  } else if (drive === "editTurnover") {
    target = await waitFor(() => findLogEditButton(root, /turnover|block/i));
  } else if (drive === "openTimeOptions") {
    target = await waitFor(() => root.querySelector('button[aria-label="Additional time options"]'));
  } else if (drive === "openEndMatch") {
    target = await waitFor(() => findButton(root, /^End match/i));
  }
  if (!target) return `Could not find what to tap (${drive}).`;
  target.click();
  return null;
}

export default function ScorekeeperPreviewFrame() {
  const { session } = useAuth();
  const myId = session?.user?.id || null;
  const { scenarioId } = useParams();
  const scenario = findScorekeeperPreviewScenario(scenarioId);
  const index = SCOREKEEPER_PREVIEW_SCENARIOS.findIndex((item) => item.id === scenarioId);
  // Read once: the console rewrites the query string when it opens.
  const [searchParams] = useSearchParams();
  const [samName] = useState(() => searchParams.get("name") || "name");

  // The example match, read once from the database.
  const [source, setSource] = useState(null);
  const [sourceError, setSourceError] = useState(null);
  useEffect(() => {
    let cancelled = false;
    loadScorekeeperPreviewSource()
      .then((loaded) => {
        if (!cancelled) setSource(loaded);
      })
      .catch((error) => {
        if (!cancelled) setSourceError(error?.message || "The example match could not be read.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const backend = useMemo(() => {
    if (!scenario || !myId || !source) return null;
    // A fresh match on every load: forget what the last run saved.
    const ruleset = `preview-${scenario.id}`;
    try {
      window.localStorage.removeItem(`scorekeeper:session:${ruleset}:${myId}`);
    } catch {
      // storage unavailable: the console then has nothing to restore anyway
    }
    return createScorekeeperPreviewBackend(scenario, myId, index, { source, samName });
  }, [scenario, myId, index, samName, source]);

  const rootRef = useRef(null);
  const [driveError, setDriveError] = useState(null);
  // Once per load (StrictMode runs effects twice in development).
  const drivenRef = useRef(false);
  useEffect(() => {
    if (!backend || !rootRef.current || drivenRef.current) return;
    drivenRef.current = true;
    runScenario(rootRef.current, scenario, backend).then((error) => {
      if (error) setDriveError(error);
    });
  }, [backend, scenario]);

  if (!scenario) return <p className="p-4 text-sm">Unknown scenario.</p>;
  if (!myId) return <p className="p-4 text-sm">Sign in to preview the console.</p>;
  if (sourceError) return <p className="p-4 text-sm text-rose-700">Preview: {sourceError}</p>;
  if (!backend) return <p className="p-4 text-sm">Loading the example match…</p>;

  return (
    <div ref={rootRef}>
      {driveError ? <p className="bg-rose-50 p-2 text-sm text-rose-700">Preview: {driveError}</p> : null}
      <ModularScoreKeeperView format="full" previewBackend={backend} />
    </div>
  );
}
