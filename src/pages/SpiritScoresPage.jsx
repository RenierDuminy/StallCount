import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { getEventsList } from "../services/leagueService";
import { getMatchById, getMatchesByEvent, updateMatchStatus } from "../services/matchService";
import { getMatchConfirmationState } from "../services/captainService";
import { getSubmittedSpiritScores, submitSpiritScores } from "../services/spiritScoreService";
import { getRoleCatalog } from "../services/userService";
import {
  loadSpiritScoresSession,
  saveSpiritScoresSession,
} from "../services/spiritScoreSessionStore";
import { Field, SectionShell, Select, Textarea } from "../components/ui/primitives";
import SpiritScoreBlocks, { SpiritScaleLegend } from "../components/SpiritScoreBlocks";
import MvpAwards from "../components/MvpAwards";
import {
  getEventMvpConfig,
  getMatchMvps,
  getMvpCandidates,
  getMvpCategories,
  mvpSelection,
  saveOfficialMatchMvps,
} from "../services/matchMvpService";
import { SPIRIT_DIMENSIONS, SPIRIT_MAX_SCORE } from "../utils/spirit";
import {
  ADMIN_OVERRIDE_PERMISSIONS,
  SPIRIT_SCORES_ACCESS_ROLES,
  userHasAnyPermission,
  userHasAnyRole,
} from "../utils/accessControl";
import { MODULAR_SCOREKEEPER_MENU_PATH } from "./scorekeeper/scorekeeperConstants";
import { MATCH_STATUS } from "../constants/statusCodes";

// The form's own keys (kept: saved drafts use them) for each spirit_scores
// column. Order, labels and descriptions come from SPIRIT_DIMENSIONS, so this
// form reads exactly like the captain portal and the pages that show the score.
const FORM_KEY_BY_COLUMN = {
  rules_knowledge: "rulesKnowledge",
  fouls_contact: "fouls",
  self_control: "fairness",
  positive_attitude: "positiveAttitude",
  communication: "communication",
};
const SPIRIT_CATEGORIES = SPIRIT_DIMENSIONS.map((dimension) => ({
  ...dimension,
  column: dimension.key,
  key: FORM_KEY_BY_COLUMN[dimension.key],
}));

// Every block of the page (title, introduction, match, each team, submit) is
// one of these: white on the app's dark green (no background of its own, as
// on the home page), the same gap between all of them,
// so each reads as its own section. On a phone they run to the screen edge,
// without side borders or rounded corners.
// sc-theme-light switches the shared tokens (labels, inputs, selects,
// buttons) to the light theme inside each white section; without it they kept
// the dark theme's colours (pale labels, dark-grey boxes on white).
export const PAGE_SECTION =
  "sc-theme-light rounded-2xl border border-light-edge/20 bg-white px-4 py-3 text-[var(--sc-surface-light-ink)] sm:px-5 max-sm:rounded-none max-sm:border-x-0";

const SPIRIT_MATCH_STATUSES = new Set([MATCH_STATUS.LIVE, MATCH_STATUS.FINISHED, MATCH_STATUS.COMPLETED]);

// Every category starts blank (null), never on the neutral 2: a team the
// operator did not fill in must not be saved as straight 2s, which would look
// exactly like a real score (user's rule, 2026-12-18). A card is either filled
// in completely or left blank, and a blank card is not submitted.
const createDefaultScores = () => ({
  rulesKnowledge: null,
  fouls: null,
  fairness: null,
  positiveAttitude: null,
  communication: null,
  notes: "",
});

/** How many of the five categories a card has filled in. */
const filledCategoryCount = (card) =>
  SPIRIT_CATEGORIES.filter((category) => Number.isFinite(card?.[category.key])).length;

const createDefaultTeamScores = () => ({
  teamA: createDefaultScores(),
  teamB: createDefaultScores(),
});

// A submitted spirit_scores row as form values. A missing category stays
// blank, like a fresh form.
const scoresFromRow = (row) => {
  if (!row) return createDefaultScores();
  const pick = (value) => (Number.isFinite(value) ? value : null);
  return {
    rulesKnowledge: pick(row.rules_knowledge),
    fouls: pick(row.fouls_contact),
    fairness: pick(row.self_control),
    positiveAttitude: pick(row.positive_attitude),
    communication: pick(row.communication),
    notes: typeof row.comments === "string" ? row.comments : "",
  };
};

const formatSubmittedAt = (value) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export default function SpiritScoresPage() {
  const { session, roles, rolesLoading } = useAuth();
  const userId = session?.user?.id ?? null;
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const prefilledEventId = searchParams.get("eventId") || "";
  const prefilledMatchId = searchParams.get("matchId") || "";

  const [selectedEventId, setSelectedEventId] = useState("");
  const [selectedMatchId, setSelectedMatchId] = useState("");
  const [teamScores, setTeamScores] = useState(createDefaultTeamScores);
  const [draftsByMatchId, setDraftsByMatchId] = useState({});
  const draftsByMatchIdRef = useRef({});
  const [draftReady, setDraftReady] = useState(false);

  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState(null);
  const [roleCatalog, setRoleCatalog] = useState([]);
  const [roleCatalogLoading, setRoleCatalogLoading] = useState(false);
  const [matches, setMatches] = useState([]);
  const [matchListLoading, setMatchListLoading] = useState(false);
  const [matchDetailLoading, setMatchDetailLoading] = useState(false);
  const [matchError, setMatchError] = useState(null);
  const [selectedMatch, setSelectedMatch] = useState(null);
  // Scores already submitted for the selected match (by anyone), so a second
  // person sees and edits them instead of a blank form that would overwrite
  // them. `matchId` says which match this answer belongs to.
  const [submitted, setSubmitted] = useState({ matchId: "", byTeam: null, error: "" });
  const [submitState, setSubmitState] = useState({ message: null, variant: null });
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (prefilledEventId) {
      setSelectedEventId(prefilledEventId);
    }
  }, [prefilledEventId, setSelectedEventId]);

  useEffect(() => {
    if (prefilledMatchId) {
      setSelectedMatchId(prefilledMatchId);
    }
  }, [prefilledMatchId, setSelectedMatchId]);

  useEffect(() => {
    if (!userId) {
      setDraftReady(true);
      return;
    }

    const record = loadSpiritScoresSession(userId);
    const data = record?.data ?? null;
    const restoredDrafts = normalizePersistedDrafts(data);

    if (data) {
      if (!prefilledEventId && typeof data.selectedEventId === "string") {
        setSelectedEventId(data.selectedEventId);
      }
      if (!prefilledMatchId && typeof data.selectedMatchId === "string") {
        setSelectedMatchId(data.selectedMatchId);
      }
      setDraftsByMatchId(restoredDrafts);

      const restoredMatchId =
        prefilledMatchId || (typeof data.selectedMatchId === "string" ? data.selectedMatchId : "");
      const restoredDraft = restoredMatchId ? restoredDrafts[restoredMatchId] : null;
      if (restoredDraft?.teamScores) {
        setTeamScores(normalizePersistedTeamScores(restoredDraft.teamScores));
      } else if (data.teamScores) {
        setTeamScores(normalizePersistedTeamScores(data.teamScores));
      }
    }

    setDraftReady(true);
  }, [prefilledEventId, prefilledMatchId, userId]);

  useEffect(() => {
    let ignore = false;

    async function loadEvents() {
      setEventsLoading(true);
      setEventsError(null);
      try {
        const rows = await getEventsList(100);
        if (!ignore) {
          setEvents(rows ?? []);
        }
      } catch (err) {
        if (!ignore) {
          setEventsError(err instanceof Error ? err.message : "Unable to load events.");
          setEvents([]);
        }
      } finally {
        if (!ignore) {
          setEventsLoading(false);
        }
      }
    }

    loadEvents();
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let ignore = false;

    async function loadRoleCatalog() {
      setRoleCatalogLoading(true);
      try {
        const catalog = await getRoleCatalog();
        if (!ignore) {
          setRoleCatalog(Array.isArray(catalog) ? catalog : []);
        }
      } catch (err) {
        if (!ignore) {
          console.error("[SpiritScoresPage] Unable to load role catalog:", err);
          setRoleCatalog([]);
        }
      } finally {
        if (!ignore) {
          setRoleCatalogLoading(false);
        }
      }
    }

    loadRoleCatalog();
    return () => {
      ignore = true;
    };
  }, []);

  const loadMatchesForEvent = useCallback(
    async (eventId, preferredMatchId = "") => {
      if (!eventId) {
        setMatches([]);
        return;
      }

      setMatchListLoading(true);
      setMatchError(null);
      try {
        const rows = await getMatchesByEvent(eventId, null, { includeFinished: true });
        // Spirit scores are entered once a match is under way or over, so
        // scheduled, postponed and cancelled matches are left out.
        const nextMatches = (rows ?? []).filter((match) =>
          SPIRIT_MATCH_STATUSES.has(String(match?.status || "").toLowerCase()),
        );
        setMatches(nextMatches);

        const targetMatchId = preferredMatchId || selectedMatchId;
        if (targetMatchId && !nextMatches.some((match) => match.id === targetMatchId)) {
          setSelectedMatchId("");
        }
      } catch (err) {
        setMatches([]);
        setMatchError(err instanceof Error ? err.message : "Unable to load matches for the selected event.");
      } finally {
        setMatchListLoading(false);
      }
    },
    [selectedMatchId, setSelectedMatchId],
  );

  useEffect(() => {
    if (!selectedMatchId) {
      setMatchDetailLoading(false);
      setSelectedMatch(null);
      return;
    }

    const cached = matches.find((match) => match.id === selectedMatchId);
    if (cached) {
      setMatchDetailLoading(false);
      setSelectedMatch(cached);
      if (cached.event_id && cached.event_id !== selectedEventId) {
        setSelectedEventId(cached.event_id);
      }
      return;
    }

    let ignore = false;

    async function fetchMatch() {
      setMatchDetailLoading(true);
      setMatchError(null);
      try {
        const match = await getMatchById(selectedMatchId);
        if (ignore) return;

        if (!match) {
          setSelectedMatch(null);
          setMatchError("Unable to load the selected match.");
          return;
        }

        setSelectedMatch(match);

        const resolvedEventId = match.event_id || match.event?.id || "";
        if (resolvedEventId && resolvedEventId !== selectedEventId) {
          setSelectedEventId(resolvedEventId);
        }

        setMatches((current) => {
          if (current.some((entry) => entry.id === match.id)) {
            return current;
          }
          // Same rule as the list: only matches under way or over.
          if (!SPIRIT_MATCH_STATUSES.has(String(match.status || "").toLowerCase())) {
            return current;
          }
          return [...current, match].sort(compareMatchesByStartTime);
        });
      } catch (err) {
        if (!ignore) {
          setSelectedMatch(null);
          setMatchError(err instanceof Error ? err.message : "Unable to load the selected match.");
        }
      } finally {
        if (!ignore) {
          setMatchDetailLoading(false);
        }
      }
    }

    fetchMatch();
    return () => {
      ignore = true;
    };
  }, [matches, selectedEventId, selectedMatchId, setSelectedEventId]);

  useEffect(() => {
    draftsByMatchIdRef.current = draftsByMatchId;
  }, [draftsByMatchId]);

  useEffect(() => {
    if (!draftReady) return;
    if (!selectedMatchId) {
      setTeamScores(createDefaultTeamScores());
      return;
    }

    const draft = draftsByMatchIdRef.current[selectedMatchId];
    if (draft?.teamScores) {
      setTeamScores(normalizePersistedTeamScores(draft.teamScores));
      return;
    }

    setTeamScores(createDefaultTeamScores());
  }, [draftReady, selectedMatchId, setTeamScores]);

  // Load what has already been submitted for this match. When there is
  // something, it replaces the defaults or this device's draft: the real,
  // published scores win over anything only this device has seen.
  const teamAId = selectedMatch?.id === selectedMatchId ? selectedMatch?.team_a?.id || "" : "";
  const teamBId = selectedMatch?.id === selectedMatchId ? selectedMatch?.team_b?.id || "" : "";
  useEffect(() => {
    if (!draftReady || !selectedMatchId || !teamAId || !teamBId) return undefined;
    let cancelled = false;
    getSubmittedSpiritScores(selectedMatchId)
      .then((byTeam) => {
        if (cancelled) return;
        setSubmitted({ matchId: selectedMatchId, byTeam, error: "" });
        if (byTeam.has(teamAId) || byTeam.has(teamBId)) {
          setTeamScores({
            teamA: byTeam.has(teamAId) ? scoresFromRow(byTeam.get(teamAId)) : createDefaultScores(),
            teamB: byTeam.has(teamBId) ? scoresFromRow(byTeam.get(teamBId)) : createDefaultScores(),
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setSubmitted({
          matchId: selectedMatchId,
          byTeam: null,
          error: err instanceof Error ? err.message : "Could not check for submitted scores.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [draftReady, selectedMatchId, teamAId, teamBId]);

  // MVPs, when the event records them: each team's card names the MVPs that
  // team RECEIVES, chosen by its opponent, like its spirit score. Read fresh
  // per match; not kept in this device's drafts.
  const matchEventId = selectedMatch?.id === selectedMatchId ? selectedMatch?.event_id || selectedEventId : "";
  const [mvp, setMvp] = useState({ matchId: "", categories: [], candidates: {}, selection: {}, error: "" });
  useEffect(() => {
    if (!selectedMatchId || !teamAId || !teamBId || !matchEventId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const categories = getMvpCategories(await getEventMvpConfig(matchEventId));
        if (!categories.length) {
          if (!cancelled) setMvp({ matchId: selectedMatchId, categories, candidates: {}, selection: {}, error: "" });
          return;
        }
        const [rosterA, rosterB, existing] = await Promise.all([
          getMvpCandidates(matchEventId, teamAId),
          getMvpCandidates(matchEventId, teamBId),
          getMatchMvps([selectedMatchId]),
        ]);
        if (cancelled) return;
        setMvp({
          matchId: selectedMatchId,
          categories,
          candidates: { teamA: rosterA, teamB: rosterB },
          selection: {
            teamA: mvpSelection(existing, selectedMatchId, teamAId),
            teamB: mvpSelection(existing, selectedMatchId, teamBId),
          },
          error: "",
        });
      } catch (err) {
        if (!cancelled) {
          setMvp({
            matchId: selectedMatchId,
            categories: [],
            candidates: {},
            selection: {},
            error: err instanceof Error ? err.message : "Could not load the MVPs.",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [matchEventId, selectedMatchId, teamAId, teamBId]);
  const mvpForMatch = mvp.matchId === selectedMatchId ? mvp : null;
  const mvpCategories = mvpForMatch?.categories || [];

  const submittedForMatch =
    submitted.matchId === selectedMatchId && submitted.byTeam ? submitted.byTeam : null;
  const submittedRows = submittedForMatch
    ? [teamAId, teamBId].map((id) => submittedForMatch.get(id)).filter(Boolean)
    : [];
  const latestSubmittedAt = submittedRows
    .map((row) => row.submitted_at)
    .filter(Boolean)
    .sort()
    .pop();

  useEffect(() => {
    if (!draftReady || !selectedMatchId) {
      return;
    }

    const normalizedScores = normalizePersistedTeamScores(teamScores);

    setDraftsByMatchId((current) => {
      const existing = current[selectedMatchId];
      const nextEventId =
        typeof selectedEventId === "string" && selectedEventId
          ? selectedEventId
          : existing?.eventId || "";

      if (
        existing &&
        existing.eventId === nextEventId &&
        areTeamScoresEqual(existing.teamScores, normalizedScores)
      ) {
        return current;
      }

      return {
        ...current,
        [selectedMatchId]: {
          eventId: nextEventId,
          teamScores: normalizedScores,
          updatedAt: Date.now(),
        },
      };
    });
  }, [draftReady, selectedEventId, selectedMatchId, teamScores]);

  useEffect(() => {
    if (!draftReady || !userId) {
      return;
    }

    saveSpiritScoresSession(userId, {
      selectedEventId,
      selectedMatchId,
      draftsByMatchId,
    });
  }, [draftReady, draftsByMatchId, selectedEventId, selectedMatchId, userId]);

  useEffect(() => {
    const nextParams = new URLSearchParams(searchParams);

    if (selectedEventId) {
      nextParams.set("eventId", selectedEventId);
    } else {
      nextParams.delete("eventId");
    }

    if (selectedMatchId) {
      nextParams.set("matchId", selectedMatchId);
    } else {
      nextParams.delete("matchId");
    }

    const currentKey = searchParams.toString();
    const nextKey = nextParams.toString();
    if (currentKey !== nextKey) {
      setSearchParams(nextParams, { replace: true });
    }
  }, [searchParams, selectedEventId, selectedMatchId, setSearchParams]);

  const allowedEventIds = useMemo(() => {
    if (!Array.isArray(roles) || roles.length === 0) {
      return new Set();
    }

    // Scoped by ROLE, matching the route gate. Spirit scoring is a captain's
    // duty and captains hold no match permissions, so a permission-scoped
    // dropdown (match_insert/match_update) returned an empty event list for
    // exactly the people the form is for — they would pass the route and then
    // find nothing to select. An admin_override holder stays unrestricted.
    const hasOverride = userHasAnyPermission(
      session?.user,
      ADMIN_OVERRIDE_PERMISSIONS,
      roles,
      roleCatalog,
    );
    if (hasOverride) {
      return null;
    }

    const hasGlobalSpiritAccess = roles.some((assignment) => {
      if (assignment?.scope === "event" || assignment?.eventId) {
        return false;
      }
      return userHasAnyRole(session?.user, SPIRIT_SCORES_ACCESS_ROLES, [assignment]);
    });

    if (hasGlobalSpiritAccess) {
      return null;
    }

    const scopedEventIds = new Set();
    roles.forEach((assignment) => {
      if (!assignment?.eventId) {
        return;
      }
      if (userHasAnyRole(session?.user, SPIRIT_SCORES_ACCESS_ROLES, [assignment])) {
        scopedEventIds.add(String(assignment.eventId));
      }
    });
    return scopedEventIds;
  }, [roleCatalog, roles, session?.user]);

  const availableEvents = useMemo(() => {
    if (allowedEventIds === null) {
      return events;
    }
    return events.filter((event) => allowedEventIds.has(String(event.id)));
  }, [allowedEventIds, events]);

  useEffect(() => {
    const eventIsAvailable =
      selectedEventId &&
      availableEvents.some((event) => String(event.id) === String(selectedEventId));

    if (!selectedEventId || !eventIsAvailable) {
      setMatches([]);
      return;
    }
    void loadMatchesForEvent(selectedEventId, prefilledMatchId || selectedMatchId);
  }, [availableEvents, loadMatchesForEvent, prefilledMatchId, selectedEventId, selectedMatchId]);

  useEffect(() => {
    if (!selectedEventId) return;
    if (!availableEvents.some((event) => String(event.id) === String(selectedEventId))) {
      setSelectedEventId("");
    }
  }, [availableEvents, selectedEventId, setSelectedEventId]);

  const teamLabels = useMemo(
    () => ({
      teamA: selectedMatch?.team_a?.name || "Team A",
      teamB: selectedMatch?.team_b?.name || "Team B",
    }),
    [selectedMatch],
  );

  const handleEventChange = (eventId) => {
    setSelectedEventId(eventId);
    setSelectedMatchId("");
    setSelectedMatch(null);
    setMatchError(null);
    setSubmitState({ message: null, variant: null });
  };

  const handleMatchChange = (matchId) => {
    setSelectedMatchId(matchId);
    setSubmitState({ message: null, variant: null });
    if (!matchId) {
      setSelectedMatch(null);
      setMatchError(null);
    }
  };

  // Sum of the five WFDF categories per team (0-20). `notes` is on the same
  // object, so sum the category keys rather than every value on it.
  // Shown as "–" until a category is filled in.
  const spiritTotals = useMemo(() => {
    const total = (card) =>
      filledCategoryCount(card)
        ? SPIRIT_CATEGORIES.reduce((sum, c) => sum + (Number.isFinite(card[c.key]) ? card[c.key] : 0), 0)
        : "–";
    return { teamA: total(teamScores.teamA), teamB: total(teamScores.teamB) };
  }, [teamScores]);

  const updateScore = (teamKey, field, value) => {
    setTeamScores((prev) => ({
      ...prev,
      [teamKey]: {
        ...prev[teamKey],
        [field]: Math.min(SPIRIT_MAX_SCORE, Math.max(0, Number(value) || 0)),
      },
    }));
  };

  const updateNotes = (teamKey, value) => {
    setTeamScores((prev) => ({
      ...prev,
      [teamKey]: {
        ...prev[teamKey],
        notes: value,
      },
    }));
  };

  return (
    <div className="py-3 text-[var(--sc-surface-light-ink)] sm:py-4">
      {/* One shell for the whole page. !py-0 and max-sm:!px-0 because
          .sc-shell's padding is unlayered CSS and beats plain utilities; from
          640px its side space stays, which also centres the page. */}
      <SectionShell as="main" className="space-y-3 !py-0 max-sm:!px-0">
        <header className={`${PAGE_SECTION} flex flex-wrap items-center justify-between gap-3`}>
          <h1 className="text-2xl font-semibold">Spirit scores</h1>
          <Link to="/scorekeeper" className="sc-button is-dark">
            Back to score keeper
          </Link>
        </header>

        <section className={`${PAGE_SECTION} space-y-2 text-sm`}>
          <h2 className="text-lg font-semibold">How to score</h2>
          {/* The one place the scale and the categories are explained; the team
              sections below show only the category names. Each team is scored
              by its opponent: a team's section holds the score it RECEIVES. */}
          <SpiritScaleLegend stacked className="text-[var(--sc-surface-light-ink)]/80" />
          <dl className="grid gap-x-4 gap-y-1 text-xs text-[var(--sc-surface-light-ink)]/80 sm:grid-cols-[auto_1fr]">
            {SPIRIT_CATEGORIES.map((category) => (
              <div key={category.key} className="contents">
                <dt className="font-semibold text-[var(--sc-surface-light-ink)]">{category.label}</dt>
                <dd className="mb-1 sm:mb-0">{category.description}</dd>
              </div>
            ))}
          </dl>
        </section>

        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!selectedEventId) {
              setSubmitState({ message: "Select an event before submitting.", variant: "error" });
              return;
            }
            if (!selectedMatchId) {
              setSubmitState({ message: "Select a match before submitting.", variant: "error" });
              return;
            }
            if (!selectedMatch?.team_a?.id || !selectedMatch?.team_b?.id) {
              setSubmitState({
                message: "The selected match is missing team assignments.",
                variant: "error",
              });
              return;
            }

            // A card is submitted only when every category is filled in; a
            // blank card is left out, and a half-filled one is refused.
            const filledTeams = ["teamA", "teamB"].filter(
              (teamKey) => filledCategoryCount(teamScores[teamKey]) === SPIRIT_CATEGORIES.length,
            );
            const partialTeam = ["teamA", "teamB"].find((teamKey) => {
              const count = filledCategoryCount(teamScores[teamKey]);
              return count > 0 && count < SPIRIT_CATEGORIES.length;
            });
            if (partialTeam) {
              setSubmitState({
                message: `Fill in every category for ${teamLabels[partialTeam]}, or leave all of them blank.`,
                variant: "error",
              });
              return;
            }
            const anyMvp = ["teamA", "teamB"].some((teamKey) =>
              Object.values(mvpForMatch?.selection?.[teamKey] || {}).some(Boolean),
            );
            if (!filledTeams.length && !anyMvp && !submittedRows.length) {
              setSubmitState({ message: "Fill in a spirit score before submitting.", variant: "error" });
              return;
            }

            if (submitted.matchId === selectedMatchId && submitted.error) {
              setSubmitState({
                message: "Could not check whether scores were already submitted. Reload and try again.",
                variant: "error",
              });
              return;
            }
            // A captain who has confirmed the result has locked the spirit score
            // they gave (captain portal). Only a tournament director changes it
            // after that, in the match editor. Checked only when scores already
            // exist; if the check cannot be made, the form behaves as before.
            if (submittedRows.length > 0) {
              const confirmation = await getMatchConfirmationState(selectedMatchId);
              if (confirmation?.teamAConfirmed || confirmation?.teamBConfirmed) {
                setSubmitState({
                  message:
                    "A captain has already confirmed this match, so its spirit scores are locked. " +
                    "A tournament director can change them in the match editor.",
                  variant: "error",
                });
                return;
              }
            }
            if (
              submittedRows.length > 0 &&
              !window.confirm(
                "Spirit scores have already been submitted for this match.\n\n" +
                  "Replace them with the scores on this form?",
              )
            ) {
              return;
            }

            setSubmitting(true);
            setSubmitState({ message: null, variant: null });

            try {
              const buildEntry = (teamKey, ratedTeamId) => ({
                ratedTeamId,
                rulesKnowledge: teamScores[teamKey].rulesKnowledge,
                fouls: teamScores[teamKey].fouls,
                fairness: teamScores[teamKey].fairness,
                positiveAttitude: teamScores[teamKey].positiveAttitude,
                communication: teamScores[teamKey].communication,
                notes: teamScores[teamKey].notes,
              });

              const teamIdByKey = { teamA: selectedMatch.team_a.id, teamB: selectedMatch.team_b.id };
              if (filledTeams.length) {
                await submitSpiritScores(
                  selectedMatchId,
                  filledTeams.map((teamKey) => buildEntry(teamKey, teamIdByKey[teamKey])),
                  { submittedBy: userId ?? undefined },
                );
              }

              // MVPs are saved after the spirit scores, and a failure here never
              // stops the match being completed: the operator stays on the form,
              // told the MVPs were not saved, and can submit again.
              let mvpFailure = "";
              if (mvpCategories.length) {
                // Every category is sent, so a cleared pick removes that award.
                const fullSelection = (teamKey) =>
                  Object.fromEntries(
                    mvpCategories.map(({ key }) => [key, mvpForMatch.selection[teamKey]?.[key] || ""]),
                  );
                try {
                  await saveOfficialMatchMvps(selectedMatchId, selectedMatch.team_a.id, fullSelection("teamA"), {
                    submittedBy: userId,
                  });
                  await saveOfficialMatchMvps(selectedMatchId, selectedMatch.team_b.id, fullSelection("teamB"), {
                    submittedBy: userId,
                  });
                } catch (mvpError) {
                  mvpFailure = mvpError instanceof Error ? mvpError.message : "unknown error";
                }
              }

              await updateMatchStatus(selectedMatchId, "completed");

              if (mvpFailure) {
                setSubmitState({
                  message: `Spirit scores were saved, but the MVPs were not: ${mvpFailure}`,
                  variant: "error",
                });
                return;
              }

              setDraftsByMatchId((current) => {
                if (!current[selectedMatchId]) {
                  return current;
                }
                const nextDrafts = { ...current };
                delete nextDrafts[selectedMatchId];
                return nextDrafts;
              });
              setTeamScores(createDefaultTeamScores());
              setSubmitState({
                message: "Spirit scores submitted",
                variant: "success",
              });
              // Submitting is the end of the task, so every successful submit
              // hands off to the score keeper menu rather than leaving the
              // operator on a form they are finished with. `completed=spirit`
              // selects the banner variant confirming both the match and the
              // spirit scores, so nobody has to wonder whether it registered.
              navigate(`${MODULAR_SCOREKEEPER_MENU_PATH}?completed=spirit`);
              return;
            } catch (err) {
              setSubmitState({
                message: err instanceof Error ? err.message : "Failed to submit spirit scores.",
                variant: "error",
              });
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <section className={`${PAGE_SECTION} space-y-3`}>
            <div className="space-y-0.5">
              <h2 className="text-lg font-semibold">Select the match</h2>
              <p className="text-xs text-[var(--sc-surface-light-ink)]/80 sm:text-sm">
                Choose an event, then the fixture. Redirects from the scorekeeper prefill the match context, and in-progress scoring stays saved on this device for your account.
              </p>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Event" className="is-light">
                {eventsLoading ? (
                  <div className="rounded-xl border border-[var(--sc-surface-light-border)] bg-white/80 px-3 py-2 text-xs text-[var(--sc-surface-light-ink)]">
                    Loading events...
                  </div>
                ) : eventsError ? (
                  <div className="sc-alert is-error">{eventsError}</div>
                ) : (
                  <Select
                    className="is-light"
                    value={selectedEventId}
                    onChange={(event) => handleEventChange(event.target.value)}
                    disabled={rolesLoading || roleCatalogLoading || availableEvents.length === 0}
                  >
                    <option value="">
                      {rolesLoading || roleCatalogLoading
                        ? "Loading access..."
                        : availableEvents.length === 0
                          ? "No available events"
                          : "Select an event..."}
                    </option>
                    {availableEvents.map((item) => (
                      <option key={item.id} value={item.id}>
                        {formatEventLabel(item)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>

              <Field label="Match" className="is-light">
                {matchListLoading ? (
                  <div className="rounded-xl border border-[var(--sc-surface-light-border)] bg-white/80 px-3 py-2 text-xs text-[var(--sc-surface-light-ink)]">
                    Loading matches...
                  </div>
                ) : matchError && !selectedMatch ? (
                  <div className="sc-alert is-error">{matchError}</div>
                ) : (
                  <Select
                    className="is-light"
                    value={selectedMatchId}
                    onChange={(event) => handleMatchChange(event.target.value)}
                    disabled={!selectedEventId && !prefilledMatchId}
                  >
                    <option value="">
                      {!selectedEventId
                        ? "Select an event first..."
                        : matches.length
                          ? "Select a match..."
                          : "No live or finished matches in this event"}
                    </option>
                    {matches.map((match) => (
                      <option key={match.id} value={match.id}>
                        {formatMatchLabel(match)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            {/* Part of the section, not a box inside it: a rule sets it off. */}
            {selectedMatch ? (
              <div className="border-t border-light-edge/15 pt-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[var(--sc-surface-light-ink)]/60">
                      Loaded match
                    </p>
                    <h3 className="text-lg font-semibold text-[var(--sc-surface-light-ink)]">
                      {teamLabels.teamA} {formatScoreLabel(selectedMatch)} {teamLabels.teamB}
                    </h3>
                  </div>
                  <div className="rounded-full border border-light-edge/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/70">
                    {selectedMatch.status || "Scheduled"}
                  </div>
                </div>

                {matchError ? <div className="mt-3 sc-alert is-error">{matchError}</div> : null}
                {matchDetailLoading ? (
                  <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-[var(--sc-surface-light-ink)]/60">
                    Refreshing match details...
                  </p>
                ) : null}
              </div>
            ) : selectedMatchId && matchDetailLoading ? (
              <p className="border-t border-light-edge/15 pt-3 text-sm text-[var(--sc-surface-light-ink)]/75">
                Loading selected match details...
              </p>
            ) : !rolesLoading && !roleCatalogLoading && availableEvents.length === 0 && !eventsError ? (
              <p className="border-t border-light-edge/15 pt-3 text-sm text-[var(--sc-surface-light-ink)]/75">
                No events are linked to your spirit score access assignments.
              </p>
            ) : null}
          </section>

          {submittedRows.length > 0 ? (
            <div className="rounded-2xl border border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-900 max-sm:rounded-none max-sm:border-x-0">
              <p className="font-semibold">
                Already submitted{latestSubmittedAt ? ` (${formatSubmittedAt(latestSubmittedAt)})` : ""}
              </p>
              <p className="mt-0.5">
                The form shows the submitted scores. Submitting again replaces them.
                {submittedRows.length < 2 ? " Only one team has been scored so far." : ""}
              </p>
            </div>
          ) : submitted.matchId === selectedMatchId && submitted.error ? (
            <div className="sc-alert is-error">{submitted.error}</div>
          ) : null}
          {mvpForMatch?.error ? <div className="sc-alert is-error">{mvpForMatch.error}</div> : null}


          <div className="grid gap-3 md:grid-cols-2">
            {["teamA", "teamB"].map((teamKey) => (
              <section key={teamKey} className={`${PAGE_SECTION} space-y-3`}>
                <div>
                  <h2 className="text-lg font-semibold">
                    Spirit score for {teamKey === "teamA" ? teamLabels.teamA : teamLabels.teamB}:
                    {/* The WFDF total is what gets reported, so it belongs in the
                        heading. The selected block already shows each category's
                        own score. */}
                    <span className="ml-2 font-bold">{spiritTotals[teamKey]}</span>
                  </h2>
                  <p className="text-xs text-[var(--sc-surface-light-ink)]/75">
                    Given by {teamKey === "teamA" ? teamLabels.teamB : teamLabels.teamA}
                  </p>
                </div>
                {/* Each row uses the section's full width: label above the blocks
                    while the section is narrow, beside them once it is 30rem wide
                    (a container query, so it follows the section, not the screen:
                    the two team sections share the width from 768px). */}
                <div className="@container space-y-2">
                  {SPIRIT_CATEGORIES.map((category) => (
                    <div
                      key={`${teamKey}-${category.key}`}
                      className="grid gap-1 @[30rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @[30rem]:items-center @[30rem]:gap-3"
                    >
                      <span className="text-sm font-semibold text-[var(--sc-surface-light-ink)]">
                        {category.label}
                      </span>
                      <SpiritScoreBlocks
                        tone="light"
                        label={category.label}
                        value={teamScores[teamKey][category.key]}
                        onChange={(value) => updateScore(teamKey, category.key, value)}
                      />
                    </div>
                  ))}
                </div>
                {/* Notes need little room, so the MVPs sit beside them. */}
                <div className={mvpCategories.length ? "grid grid-cols-2 items-start gap-3" : ""}>
                  <Field label="Notes" htmlFor={`${teamKey}-notes`} className="is-light">
                    <Textarea
                      className="is-light !min-h-[60px]"
                      id={`${teamKey}-notes`}
                      rows={2}
                      value={teamScores[teamKey].notes}
                      onChange={(event) => updateNotes(teamKey, event.target.value)}
                    />
                  </Field>
                  {mvpCategories.length ? (
                    <MvpAwards
                      light
                      teamName={teamKey === "teamA" ? teamLabels.teamA : teamLabels.teamB}
                      categories={mvpCategories}
                      candidates={mvpForMatch.candidates[teamKey]}
                      value={mvpForMatch.selection[teamKey]}
                      onChange={(next) =>
                        setMvp((current) => ({ ...current, selection: { ...current.selection, [teamKey]: next } }))
                      }
                    />
                  ) : null}
                </div>
              </section>
            ))}
          </div>

          <section className={`${PAGE_SECTION} space-y-3`}>
            {submitState.message ? (
              <div className={`sc-alert ${submitState.variant === "success" ? "is-success" : "is-error"}`}>{submitState.message}</div>
            ) : null}
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={submitting} className="sc-button is-dark disabled:cursor-not-allowed">
                {submitting ? "Submitting..." : "Submit spirit scores"}
              </button>
              <Link to="/scorekeeper" className="sc-button is-dark">
                Cancel
              </Link>
            </div>
          </section>
        </form>
      </SectionShell>
    </div>
  );
}

function compareMatchesByStartTime(matchA, matchB) {
  const timeA = matchA?.start_time ? new Date(matchA.start_time).getTime() : Number.POSITIVE_INFINITY;
  const timeB = matchB?.start_time ? new Date(matchB.start_time).getTime() : Number.POSITIVE_INFINITY;
  if (timeA !== timeB) {
    return timeA - timeB;
  }
  return `${matchA?.id || ""}`.localeCompare(`${matchB?.id || ""}`);
}

function normalizePersistedTeamScores(value) {
  const fallback = createDefaultTeamScores();
  if (!value || typeof value !== "object") {
    return fallback;
  }

  return {
    teamA: normalizePersistedScoreCard(value.teamA),
    teamB: normalizePersistedScoreCard(value.teamB),
  };
}

function normalizePersistedDrafts(value) {
  const drafts = {};
  const entries = value?.draftsByMatchId;

  if (entries && typeof entries === "object") {
    Object.entries(entries).forEach(([matchId, draft]) => {
      if (!matchId || !draft || typeof draft !== "object") {
        return;
      }

      drafts[matchId] = {
        eventId: typeof draft.eventId === "string" ? draft.eventId : "",
        teamScores: normalizePersistedTeamScores(draft.teamScores),
        updatedAt: Number.isFinite(draft.updatedAt) ? draft.updatedAt : null,
      };
    });
  }

  if (
    !Object.keys(drafts).length &&
    typeof value?.selectedMatchId === "string" &&
    value.selectedMatchId &&
    value?.teamScores
  ) {
    drafts[value.selectedMatchId] = {
      eventId: typeof value.selectedEventId === "string" ? value.selectedEventId : "",
      teamScores: normalizePersistedTeamScores(value.teamScores),
      updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : null,
    };
  }

  return drafts;
}

function areTeamScoresEqual(left, right) {
  const normalizedLeft = normalizePersistedTeamScores(left);
  const normalizedRight = normalizePersistedTeamScores(right);

  return ["teamA", "teamB"].every((teamKey) =>
    ["rulesKnowledge", "fouls", "fairness", "positiveAttitude", "communication", "notes"].every(
      (field) => normalizedLeft[teamKey][field] === normalizedRight[teamKey][field],
    ),
  );
}

function normalizePersistedScoreCard(value) {
  const fallback = createDefaultScores();
  if (!value || typeof value !== "object") {
    return fallback;
  }

  return {
    rulesKnowledge: normalizeSpiritCategoryValue(value.rulesKnowledge),
    fouls: normalizeSpiritCategoryValue(value.fouls),
    fairness: normalizeSpiritCategoryValue(value.fairness),
    positiveAttitude: normalizeSpiritCategoryValue(value.positiveAttitude),
    communication: normalizeSpiritCategoryValue(value.communication),
    notes: typeof value.notes === "string" ? value.notes : "",
  };
}

function normalizeSpiritCategoryValue(value) {
  // Blank stays blank (Number(null) would read as 0).
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return Math.min(4, Math.max(0, Math.round(numeric)));
}

function formatEventLabel(event) {
  if (!event) return "Event";
  const dateLabel = event.start_date
    ? new Date(event.start_date).toLocaleDateString([], {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;
  return dateLabel ? `${event.name} (${dateLabel})` : event.name;
}

function formatMatchLabel(match) {
  const teamA = match.team_a?.short_name || match.team_a?.name || "Team A";
  const teamB = match.team_b?.short_name || match.team_b?.name || "Team B";
  return `${formatKickoff(match.start_time)} – ${teamA} ${formatScoreLabel(match)} ${teamB}`;
}

function formatKickoff(timestamp) {
  if (!timestamp) return "Time TBD";
  return new Date(timestamp).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatScoreLabel(match) {
  const scoreA = Number.isFinite(match?.score_a) ? match.score_a : 0;
  const scoreB = Number.isFinite(match?.score_b) ? match.score_b : 0;
  return `${scoreA} – ${scoreB}`;
}
