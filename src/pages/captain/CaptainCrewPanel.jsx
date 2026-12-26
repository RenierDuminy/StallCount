import { useCallback, useEffect, useState } from "react";
import PageLoading from "../../components/PageLoading";
import { SectionHeader, Field, Input } from "../../components/ui/primitives";
import {
  addTeamCrew,
  describeCaptainError,
  findCrewAccount,
  getTeamCrew,
  removeTeamCrew,
} from "../../services/captainService";
import { displayProfileName } from "../../utils/profilePrivacy";

const ROLE_LABELS = { captain: "Captain", scorekeeper: "Scorekeeper" };

const LOOKUP_MESSAGES = {
  ambiguous: "More than one account has this name. Paste their email instead.",
  not_found: "No account found. Check the spelling, or ask them to sign in to StallCount once first.",
};

function RemoveButton({ label, onClick, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--sc-button-danger-bg)] text-white transition hover:opacity-85 disabled:opacity-40"
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M3 3l6 6M9 3l-6 6" />
      </svg>
    </button>
  );
}

/**
 * Team crew tab: a captain adds extra captains and scorekeepers for their team
 * (docs/captain-crew.sql). Accounts are never listed or searched: the captain
 * pastes a full name or email and the database answers found / not found.
 * Scorekeepers can score any match in the event, like every scorekeeper.
 */
export default function CaptainCrewPanel({ selectedEventId, selectedTeamId, canManageTeam }) {
  const [crew, setCrew] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [checking, setChecking] = useState(false);
  const [lookup, setLookup] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const ready = Boolean(selectedEventId && selectedTeamId) && canManageTeam();

  const loadCrew = useCallback(async () => {
    if (!selectedEventId || !selectedTeamId) return;
    setLoading(true);
    setLoadError("");
    try {
      setCrew(await getTeamCrew(selectedEventId, selectedTeamId));
    } catch (error) {
      setLoadError(describeCaptainError(error, "load your team's captains and scorekeepers"));
    } finally {
      setLoading(false);
    }
  }, [selectedEventId, selectedTeamId]);

  useEffect(() => {
    setCrew([]);
    setLookup(null);
    setMessage(null);
    if (ready) loadCrew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEventId, selectedTeamId]);

  const handleCheck = async (event) => {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    setChecking(true);
    setLookup(null);
    setMessage(null);
    try {
      setLookup(await findCrewAccount(selectedEventId, selectedTeamId, text));
    } catch (error) {
      setMessage({ tone: "error", text: describeCaptainError(error, "check that account") });
    } finally {
      setChecking(false);
    }
  };

  const hasRole = (userId, role) => crew.some((member) => member.userId === userId && member.role === role);

  const handleAdd = async (role) => {
    if (!lookup?.userId) return;
    setBusy(true);
    setMessage(null);
    try {
      await addTeamCrew(selectedEventId, selectedTeamId, lookup.userId, role);
      setMessage({
        tone: "success",
        text: `${displayProfileName({ fullName: lookup.fullName })} added as ${ROLE_LABELS[role].toLowerCase()}.`,
      });
      setLookup(null);
      setQuery("");
      await loadCrew();
    } catch (error) {
      setMessage({ tone: "error", text: describeCaptainError(error, "add them") });
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (member) => {
    const name = displayProfileName({ fullName: member.fullName });
    if (!window.confirm(`Remove ${name} as ${ROLE_LABELS[member.role].toLowerCase()}?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      await removeTeamCrew(selectedEventId, selectedTeamId, member.userId, member.role);
      setMessage({ tone: "success", text: `${name} removed.` });
      await loadCrew();
    } catch (error) {
      setMessage({ tone: "error", text: describeCaptainError(error, "remove them") });
    } finally {
      setBusy(false);
    }
  };

  if (!selectedEventId || !selectedTeamId) {
    return <PageLoading prompt="Choose an event and team first." />;
  }
  if (!canManageTeam()) {
    return <p className="text-sm text-ink-muted">You don't have captain access for this team.</p>;
  }

  const captains = crew.filter((member) => member.role === "captain");
  const scorekeepers = crew.filter((member) => member.role === "scorekeeper");

  const renderList = (members, role, empty) => (
    <div className="space-y-1.5">
      <h3 className="text-sm font-semibold text-ink">{role === "captain" ? "Captains" : "Scorekeepers"}</h3>
      {members.length ? (
        <ul className="divide-y divide-divider border-y border-divider">
          {members.map((member) => (
            <li key={`${member.role}-${member.userId}`} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 truncate">
                {displayProfileName({ fullName: member.fullName }, "Unnamed user")}
                {member.isSelf ? <span className="ml-2 text-ink-muted">(you)</span> : null}
              </span>
              {member.isSelf && role === "captain" ? null : (
                <RemoveButton
                  label={`Remove ${displayProfileName({ fullName: member.fullName }, "this person")}`}
                  onClick={() => handleRemove(member)}
                  disabled={busy}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-muted">{empty}</p>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <SectionHeader
          title="Add a captain or scorekeeper"
          description="Paste their full name, exactly as on their StallCount account, or their email. They need to have signed in once."
        />
        <form onSubmit={handleCheck} className="flex flex-wrap items-end gap-2">
          <Field label="Full name or email" className="min-w-0 flex-1 basis-64">
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLookup(null);
              }}
              placeholder="John Doe or john.doe@example.com"
              autoComplete="off"
            />
          </Field>
          <button type="submit" className="sc-button" disabled={checking || !query.trim()}>
            {checking ? "Checking..." : "Check"}
          </button>
        </form>

        {lookup?.status === "found" ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-[var(--sc-accent)]">
              ✓ Found: {displayProfileName({ fullName: lookup.fullName }, "Unnamed user")}
            </span>
            {["captain", "scorekeeper"].map((role) => (
              <button
                key={role}
                type="button"
                className="sc-button"
                disabled={busy || hasRole(lookup.userId, role)}
                onClick={() => handleAdd(role)}
              >
                {hasRole(lookup.userId, role) ? `Already ${ROLE_LABELS[role].toLowerCase()}` : `Add as ${ROLE_LABELS[role].toLowerCase()}`}
              </button>
            ))}
          </div>
        ) : lookup ? (
          <p className="text-sm font-semibold text-[var(--sc-warning-ink)]">✕ {LOOKUP_MESSAGES[lookup.status] || LOOKUP_MESSAGES.not_found}</p>
        ) : null}

        <p className="text-xs text-ink-muted">
          Scorekeepers can score any match in this event, not only your team's.
        </p>

        {message ? (
          <p className={message.tone === "error" ? "text-sm text-[var(--sc-warning-ink)]" : "text-sm text-ink"}>
            {message.text}
          </p>
        ) : null}
      </section>

      <section className="space-y-4 border-t border-border pt-4">
        {loadError ? <p className="text-sm text-[var(--sc-warning-ink)]">{loadError}</p> : null}
        {loading && !crew.length ? <p className="text-sm text-ink-muted">Loading...</p> : null}
        <div className="grid gap-6 sm:grid-cols-2">
          {renderList(captains, "captain", "No captains yet.")}
          {renderList(scorekeepers, "scorekeeper", "No scorekeepers added by your team.")}
        </div>
      </section>
    </div>
  );
}
