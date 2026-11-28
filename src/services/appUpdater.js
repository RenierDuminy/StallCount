// Automatic PWA update handling.
//
// When a new build is deployed, vite-plugin-pwa produces a new service worker
// and a new precached bundle. The running page keeps executing the OLD
// JavaScript until it is reloaded, which is why updates otherwise require a
// manual refresh. This module detects the new version and reloads the page
// automatically to load the new code.
//
// Because a code update can only be applied by reloading the whole page (there
// is no per-section hot-swap in production), the reload is full-page. To avoid
// interrupting a live match, the reload is deferred while a scorekeeper or
// scrimmage session is active (see liveActivity.js); it fires as soon as the
// activity ends or on the next navigation.
//
// Since 2026-11-28 only the scoring pages apply an update by themselves. On
// any other page a waiting version is offered by UpdateToast ("New version
// available. Refresh"), and otherwise starts the next time the app is opened.

import { isLiveActivity, onLiveActivityChange } from "./liveActivity";
import { rememberUpdateReload } from "./buildInfo";

// How often to poll the server for a new service worker (a deploy that happens
// while the tab stays open). 30 minutes is a reasonable balance.
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

// Grace period for a quick look at another tab. Returning to the tab within this
// window skips the update check entirely, so briefly checking something else
// cannot trigger a reload that discards in-page state (filters, scroll, a
// half-filled form). A longer absence is treated as coming back to the app and
// does check for a new build.
const VISIBILITY_UPDATE_GRACE_MS = 30 * 1000;

let reloadPending = false;
let hasReloaded = false;
let lastHiddenAt = 0;

function doReload() {
  if (hasReloaded) return;
  hasReloaded = true;
  // Lets the account page confirm "Updated to …" after a background update too.
  rememberUpdateReload();
  window.location.reload();

  // reload() is asynchronous and can be refused (a beforeunload prompt the user
  // dismisses, or a bfcache restore). If this code is still running shortly
  // after, the navigation did not happen -- clear both latches so a later
  // update attempt is not silently swallowed.
  setTimeout(() => {
    hasReloaded = false;
    reloadPending = false;
  }, 5000);
}

// Reload now if it is safe, otherwise wait until no live activity is running.
//
// The deferred path must be careful with `pagehide`: on mobile it fires when the
// tab is merely backgrounded, and the page is then restored from the bfcache
// rather than unloaded. Treating that as an unload would mark the reload as
// done while the old bundle is still running, leaving the tab pinned to the old
// build forever (every later controllerchange would return at the guard below).
// So a bfcache restore explicitly releases the latch and re-arms the update.
function reloadWhenSafe() {
  if (reloadPending) return;
  reloadPending = true;

  if (!isLiveActivity()) {
    doReload();
    return;
  }

  // Declared before the subscription below: onLiveActivityChange invokes its
  // listener synchronously with the current state, so `stop` must already be
  // assignable by the time the listener can run.
  let stop = () => {};

  function cleanup() {
    stop();
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
  }

  // A match is live — defer until it ends, or until the document really unloads.
  stop = onLiveActivityChange((active) => {
    if (!active) {
      cleanup();
      doReload();
    }
  });

  // Only reload here if the match has genuinely finished; otherwise let the
  // live-activity listener above own the timing.
  function onPageHide() {
    if (!isLiveActivity()) {
      cleanup();
      doReload();
    }
  }

  // Restored from the bfcache: the page never unloaded and is still on the old
  // bundle. Release the latch so a future controllerchange can retry.
  function onPageShow(event) {
    if (event.persisted) {
      cleanup();
      reloadPending = false;
    }
  }

  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
}

// Pages where a scorekeeper records a match. There the update is applied as
// before (activated at once, the reload deferred while a match is live). On
// every other page a waiting update is only offered (UpdateToast.jsx), so a
// visitor reading a match is never reloaded under their thumb.
const SCORING_PATH_PREFIXES = ["/scorekeeper", "/admin/scrimmage"];

function isOnScoringPage() {
  const path = typeof window !== "undefined" ? window.location.pathname : "";
  return SCORING_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

// "A new version is waiting" for UpdateToast, as a tiny external store.
let updateAvailable = false;
let applyWaitingUpdateFn = null;
const updateListeners = new Set();

function setUpdateAvailable(value) {
  if (updateAvailable === value) return;
  updateAvailable = value;
  updateListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // A broken listener must not stop the others.
    }
  });
}

export function subscribeUpdateAvailable(listener) {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
}

export function isUpdateAvailable() {
  return updateAvailable;
}

/** Activate the waiting version; the page then reloads onto it (reloadWhenSafe). */
export function applyWaitingUpdate() {
  if (applyWaitingUpdateFn) {
    applyWaitingUpdateFn();
  } else {
    window.location.reload();
  }
}

export async function registerAutoUpdate() {
  if (!("serviceWorker" in navigator)) return;

  const { registerSW } = await import("virtual:pwa-register");

  const updateSW = registerSW({
    immediate: true,
    // Fired when a new service worker has been installed and is waiting.
    onNeedRefresh() {
      applyWaitingUpdateFn = () => {
        void updateSW(true);
      };
      if (isOnScoringPage()) {
        // Activate the waiting worker; the reload is deferred while live.
        void updateSW(true);
        return;
      }
      setUpdateAvailable(true);
    },
    // The plugin reloads the page itself when the new worker takes control,
    // unless this is given. Without it, a deploy reloaded a live scorekeeper
    // console mid-point and the "defer while live" guard never ran.
    onNeedReload() {
      reloadWhenSafe();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      // Poll periodically so long-lived tabs pick up deploys without a manual
      // check. The first check happens immediately via registerSW(immediate).
      setInterval(() => {
        // Only check when the tab is visible and online to avoid useless work.
        if (document.visibilityState === "visible" && navigator.onLine) {
          registration.update().catch(() => {});
        }
      }, UPDATE_CHECK_INTERVAL_MS);
    },
  });

  // When the new service worker takes control, the fresh bundle is available.
  // Reload (deferred if a match is live) so the page runs the new code.
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    reloadWhenSafe();
  });

  // Re-check for updates when the tab regains focus after a real absence.
  // Quick tab switches (under the grace period) are skipped so that glancing at
  // another tab never costs the user their place on this one.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      lastHiddenAt = Date.now();
      return;
    }

    if (document.visibilityState !== "visible") return;

    const hiddenFor = lastHiddenAt ? Date.now() - lastHiddenAt : Infinity;
    if (hiddenFor < VISIBILITY_UPDATE_GRACE_MS) return;

    navigator.serviceWorker.getRegistration().then((reg) => {
      reg?.update().catch(() => {});
    });
  });
}
