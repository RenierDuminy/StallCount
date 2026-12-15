// One "Not now" for every install prompt on this device: the top install bar
// (ConnectionBanner) and the event pages' "Install the StallCount app" card
// (GetTheAppCard). Hiding either hides both. Each had its own key before
// 2026-12-14; both old keys still count, so nobody sees a prompt again that
// they already dismissed. The header's Install app button is not a prompt
// and always stays.

const KEYS = ["stallcount:install-banner-dismissed", "stallcount:get-app-card-dismissed"];

export function isInstallPromptDismissed() {
  try {
    return KEYS.some((key) => window.localStorage.getItem(key) === "1");
  } catch {
    return false;
  }
}

export function dismissInstallPrompts() {
  try {
    KEYS.forEach((key) => window.localStorage.setItem(key, "1"));
  } catch {
    // Storage blocked: hidden for this visit only.
  }
}
