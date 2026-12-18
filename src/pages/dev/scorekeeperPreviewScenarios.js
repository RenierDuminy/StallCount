// Dev server only. The console's main screens, every banner and every popup,
// each on the example match the real console runs on through a fake backend,
// so the interface can be looked at and tuned without a live match, several
// phones or accounts. Kept to one frame per distinct screen, so the gallery
// reloads quickly. Used by ScorekeeperPreviewPage (the
// gallery) and ScorekeeperPreviewFrame (one console per frame).
//
// A scenario says who you are on the match, what the fake database does, and
// what the frame clicks after opening the console (`drive`).

export const SCOREKEEPER_PREVIEW_FRAME_PATH = "/dev/scorekeeper-preview-frame";

export const SAM_ID = "00000000-0000-4000-8000-00000000a5a5";
// How the other scorekeeper's profile is named: a real name, an email kept as the
// name (the sign-up default), or nothing. The gallery switches between them.
export const SAM_PROFILE_NAMES = {
  name: { label: "Full name", value: "Sam Keeper" },
  email: { label: "Email only", value: "sam.keeper@gmail.com" },
  none: { label: "No name", value: "" },
};

export const SCOREKEEPER_PREVIEW_SCENARIOS = [
  {
    id: "setup-secondary",
    group: "Match setup",
    title: "Setup page",
    description:
      "Sam is already the primary scorekeeper, so the setup page shows its notice above the initialise button.",
    primary: "sam",
    stage: "setup",
  },
  {
    id: "banners",
    group: "Banners",
    title: "Every banner at once",
    description:
      "Every wording of the halftime, time cap, hard cap and match target banners, an error line, the red line naming Sam, and two entries waiting to sync.",
    primary: "me",
    samPresent: true,
    showAllBanners: true,
    pendingQueue: true,
  },
  {
    id: "popup-add-score",
    group: "Popups",
    title: "Add score",
    description: "The frame taps Score for the first team.",
    primary: "me",
    drive: "openAddScore",
  },
  {
    id: "popup-edit-score",
    group: "Popups",
    title: "Edit a score",
    description: "The frame taps edit on the latest score in the log (the same popup, with Delete).",
    primary: "me",
    drive: "editScore",
  },
  {
    id: "popup-turnover",
    group: "Popups",
    title: "Turnover / block",
    description: "The frame taps edit on the latest turnover or block in the log.",
    primary: "me",
    drive: "editTurnover",
  },
  {
    id: "popup-time",
    group: "Popups",
    title: "Time options",
    description: "Timeouts, halftime and stoppage: the frame taps the stopwatch button.",
    primary: "me",
    drive: "openTimeOptions",
  },
  {
    id: "popup-end-match",
    group: "Popups",
    title: "End match",
    description: "The frame taps End match.",
    primary: "me",
    drive: "openEndMatch",
  },
  {
    id: "secondary-takeover-dialog",
    group: "Scorekeeper roles",
    title: "Secondary: Take over scoring?",
    description:
      "Sam is the primary, so the console is the secondary's. The frame taps Take over scoring; four more scorekeepers show the list's order and tags.",
    primary: "sam",
    samPresent: true,
    extraScorekeepers: 4,
    drive: "openTakeover",
  },
  {
    id: "staff",
    group: "Scorekeeper roles",
    title: "Staff, not the primary",
    description: "Sam is the primary; you are tournament staff, so you can still log and correct entries.",
    primary: "sam",
    staff: true,
    samPresent: true,
  },
];

export function findScorekeeperPreviewScenario(id) {
  return SCOREKEEPER_PREVIEW_SCENARIOS.find((scenario) => scenario.id === id) || null;
}
