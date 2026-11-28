import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getEventsList } from "../services/leagueService";
import { Card, SectionHeader, SectionShell } from "../components/ui/primitives";
import usePersistentState from "../hooks/usePersistentState";
import TournamentOverviewPanel from "./tournamentDirector/TournamentOverviewPanel";
import LinkedUsersPanel from "./tournamentDirector/LinkedUsersPanel";
import MatchCorrectionsPanel from "./tournamentDirector/MatchCorrectionsPanel";

// The Data studio (raw table browser and "Create a match") was removed on
// 2026-11-28; System admin covers raw table access. A remembered "data" tab
// resets to the overview.
const WORKSPACE_OPTIONS = new Set(["overview", "users", "corrections"]);
const TD_WORKSPACE_KEY = "stallcount:tournament-director:workspace:v1";

export default function TournamentDirectorPage() {
  const [workspace, setWorkspace] = usePersistentState(TD_WORKSPACE_KEY, "overview");
  const [eventsList, setEventsList] = useState([]);
  const [referenceDataLoaded, setReferenceDataLoaded] = useState(false);

  useEffect(() => {
    if (!WORKSPACE_OPTIONS.has(workspace)) {
      setWorkspace("overview");
    }
  }, [setWorkspace, workspace]);

  useEffect(() => {
    const loadEvents = async () => {
      try {
        const eventRows = await getEventsList(200);
        setEventsList(eventRows ?? []);
      } catch (err) {
        console.error("[TD] Failed to load events", err);
      } finally {
        setReferenceDataLoaded(true);
      }
    };
    loadEvents();
  }, []);

  return (
    <div className="td-page min-h-screen bg-light-page text-[var(--sc-surface-light-ink)]">
      <SectionShell as="header" className="py-4">
        <Card variant="light" className="space-y-3 p-4 shadow-xl shadow-[rgba(8,25,21,0.08)]">
          <SectionHeader
            title="Tournament director"
            action={
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setWorkspace("overview")}
                  className={`sc-button ${workspace === "overview" ? "bg-light-primary text-white" : ""}`}
                >
                  Tournament overview
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspace("users")}
                  className={`sc-button ${workspace === "users" ? "bg-light-primary text-white" : ""}`}
                >
                  Linked users
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspace("corrections")}
                  className={`sc-button ${workspace === "corrections" ? "bg-light-primary text-white" : ""}`}
                >
                  Match corrections
                </button>
                <Link to="/admin" className="sc-button">
                  Back to admin hub
                </Link>
              </div>
            }
          />
        </Card>
      </SectionShell>

      <SectionShell as="main" className="pb-8">
        {/* The panels apply their own access filter via useAccessScope, so they
            receive the raw event list and only need to know when it has loaded. */}
        {workspace === "overview" ? (
          <TournamentOverviewPanel eventsList={eventsList} eventsReady={referenceDataLoaded} />
        ) : workspace === "users" ? (
          <LinkedUsersPanel eventsList={eventsList} eventsReady={referenceDataLoaded} />
        ) : (
          <MatchCorrectionsPanel eventsList={eventsList} eventsReady={referenceDataLoaded} />
        )}
      </SectionShell>
    </div>
  );
}
