import { useEffect, useMemo, useState } from "react";
import { Card, Chip, Field, Input } from "../../components/ui/primitives";
import {
  addEventUserRoleAssignment,
  addTeamUserRoleAssignment,
  getAccessControlUserById,
  getRoleCatalog,
  removeEventUserRoleAssignment,
  removeTeamUserRoleAssignment,
  searchAccessControlUsers,
} from "../../services/userService";
import { getTeamsLinkedToEvent } from "../../services/teamService";
import { isAdminPrivilegeRole, isTeamScopedRole, isUserRole } from "../../utils/roleScope";
import { displayProfileName } from "../../utils/profilePrivacy";

const LIGHT_INPUT_CLASS =
  "rounded-lg border border-[var(--sc-surface-light-border)] bg-white px-3 py-1.5 text-sm text-[var(--sc-surface-light-ink)] focus:border-[var(--sc-border-strong)] focus:outline-none";
const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_PAGE_SIZE = 8;

function grantKey(grant) {
  return `${grant.roleId}::${grant.teamId || ""}`;
}

/**
 * Tournament director: search a person by name, open their roles in this
 * event (event roles and team roles), add or remove roles, then save.
 * Replaced the "+ Add users" builder and the "Manage individual access" link
 * on Linked users (2026-12-23).
 */
export default function ManageRolesDialog({ eventId, eventName, onClose, onSaved }) {
  const [roles, setRoles] = useState([]);
  const [teams, setTeams] = useState([]);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const [user, setUser] = useState(null);
  const [userLoading, setUserLoading] = useState(false);
  const [removedKeys, setRemovedKeys] = useState(() => new Set());
  const [added, setAdded] = useState([]); // [{ roleId, roleName, teamId, teamName, isTeamScoped }]
  const [pendingRoleId, setPendingRoleId] = useState("");
  const [pendingTeamId, setPendingTeamId] = useState("");

  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { tone, text }

  useEffect(() => {
    let cancelled = false;
    Promise.all([getRoleCatalog(), getTeamsLinkedToEvent(eventId)])
      .then(([roleRows, teamRows]) => {
        if (cancelled) return;
        setRoles(Array.isArray(roleRows) ? roleRows : []);
        setTeams([...(teamRows ?? [])].sort((a, b) => String(a.name).localeCompare(String(b.name))));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  useEffect(() => {
    if (!query.trim()) return undefined;
    let cancelled = false;
    const handle = setTimeout(async () => {
      setSearching(true);
      try {
        const { users } = await searchAccessControlUsers({ search: query, page: 1, pageSize: SEARCH_PAGE_SIZE });
        if (!cancelled) setResults(Array.isArray(users) ? users : []);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query]);

  const selectableRoles = useMemo(
    () => roles.filter((role) => !isAdminPrivilegeRole(role) && !isUserRole(role)),
    [roles],
  );

  // This person's roles in this event, as they stand in the database.
  const currentGrants = useMemo(() => {
    if (!user) return [];
    const eventGrants = (user.eventRoles || [])
      .filter((grant) => grant.eventId === eventId)
      .map((grant) => ({ ...grant, teamId: null, isTeamScoped: false }));
    const teamGrants = (user.teamRoles || [])
      .filter((grant) => grant.eventId === eventId)
      .map((grant) => ({ ...grant, isTeamScoped: true }));
    return [...eventGrants, ...teamGrants];
  }, [eventId, user]);

  const pendingRole = selectableRoles.find((role) => String(role.id) === String(pendingRoleId));
  const pendingTeamScoped = isTeamScopedRole(pendingRole);
  const takenKeys = new Set([...currentGrants, ...added].map(grantKey));
  const changeCount = removedKeys.size + added.length;

  async function openUser(userId) {
    setUserLoading(true);
    setMessage(null);
    setRemovedKeys(new Set());
    setAdded([]);
    setPendingRoleId("");
    setPendingTeamId("");
    try {
      setUser(await getAccessControlUserById(userId));
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : "Unable to load this person." });
    } finally {
      setUserLoading(false);
    }
  }

  function addPendingRole() {
    if (!pendingRole || (pendingTeamScoped && !pendingTeamId)) return;
    const team = pendingTeamScoped ? teams.find((entry) => String(entry.id) === String(pendingTeamId)) : null;
    const grant = {
      roleId: pendingRole.id,
      roleName: pendingRole.name,
      isTeamScoped: pendingTeamScoped,
      teamId: team ? team.id : null,
      teamName: team?.name || null,
    };
    const key = grantKey(grant);
    // Re-adding a role marked for removal just keeps it.
    if (removedKeys.has(key)) {
      setRemovedKeys((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    } else if (!takenKeys.has(key)) {
      setAdded((previous) => [...previous, grant]);
    }
    setPendingRoleId("");
    setPendingTeamId("");
  }

  function toggleRemove(grant) {
    const key = grantKey(grant);
    setRemovedKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSave() {
    if (!user || !changeCount) return;
    setSaving(true);
    setMessage(null);
    const failures = [];
    for (const grant of currentGrants.filter((entry) => removedKeys.has(grantKey(entry)))) {
      try {
        if (grant.isTeamScoped) {
          await removeTeamUserRoleAssignment(grant.assignmentId, user.id, grant.roleId, grant.teamId, eventId);
        } else {
          await removeEventUserRoleAssignment(grant.assignmentId, user.id, grant.roleId, eventId);
        }
      } catch (err) {
        failures.push(`Removing ${grant.roleName}: ${err instanceof Error ? err.message : "failed"}`);
      }
    }
    for (const grant of added) {
      try {
        if (grant.isTeamScoped) {
          await addTeamUserRoleAssignment(user.id, grant.roleId, grant.teamId, eventId);
        } else {
          await addEventUserRoleAssignment(user.id, grant.roleId, eventId);
        }
      } catch (err) {
        failures.push(`Adding ${grant.roleName}: ${err instanceof Error ? err.message : "failed"}`);
      }
    }
    await openUser(user.id);
    setSaving(false);
    setMessage(failures.length ? { tone: "error", text: failures.join(" ") } : { tone: "success", text: "Roles saved." });
    onSaved?.();
  }

  const grantRows = [...currentGrants, ...added.map((grant) => ({ ...grant, isNew: true }))];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 px-3 py-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="td-manage-roles-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <Card variant="light" className="relative max-h-[94vh] w-full max-w-2xl space-y-4 overflow-auto p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="td-manage-roles-title" className="text-xl font-semibold">
              Manage roles
            </h2>
            {eventName ? <p className="text-sm opacity-75">{eventName}</p> : null}
          </div>
          <button type="button" className="sc-button" onClick={onClose} disabled={saving}>
            Close
          </button>
        </div>

        <Field label="Search by name or email">
          <Input
            type="search"
            className={LIGHT_INPUT_CLASS}
            value={query}
            placeholder="Start typing a name..."
            onChange={(event) => {
              setQuery(event.target.value);
              if (!event.target.value.trim()) setResults([]);
            }}
          />
        </Field>

        {query.trim() ? (
          <div className="overflow-hidden rounded-xl border border-[var(--sc-surface-light-border)] bg-white">
            {searching ? (
              <p className="p-3 text-xs opacity-70">Searching...</p>
            ) : results.length === 0 ? (
              <p className="p-3 text-xs opacity-70">No matches.</p>
            ) : (
              results.map((result) => (
                <button
                  key={result.id}
                  type="button"
                  className="flex w-full items-center justify-between gap-2 border-b border-[var(--sc-surface-light-border)] px-3 py-2 text-left text-sm last:border-b-0 hover:bg-[var(--sc-surface-light-tint)]"
                  onClick={() => {
                    setQuery("");
                    setResults([]);
                    openUser(result.id);
                  }}
                >
                  <span className="min-w-0 truncate">
                    <span className="font-semibold">{result.fullName || "Unnamed"}</span>{" "}
                    <span className="opacity-65">{result.email || ""}</span>
                  </span>
                  <span className="text-xs font-semibold">Open</span>
                </button>
              ))
            )}
          </div>
        ) : null}

        {userLoading ? <p className="text-sm opacity-75">Loading profile...</p> : null}

        {user && !userLoading ? (
          <section className="space-y-3 border-t border-[var(--sc-surface-light-border)] pt-4">
            <div>
              <p className="text-lg font-semibold">{displayProfileName(user.fullName) || "Unnamed user"}</p>
              {user.email ? <p className="text-sm opacity-70">{user.email}</p> : null}
            </div>

            <div className="space-y-1">
              <p className="text-sm font-semibold">Roles in this event</p>
              {grantRows.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {grantRows.map((grant) => {
                    const removed = removedKeys.has(grantKey(grant));
                    const label = `${grant.roleName}${grant.teamName ? ` – ${grant.teamName}` : ""}`;
                    return (
                      <Chip
                        key={grantKey(grant)}
                        variant="tag"
                        className={`inline-flex items-center gap-1.5 text-xs ${removed ? "line-through opacity-50" : ""}`}
                      >
                        {label}
                        {grant.isNew ? " (new)" : ""}
                        <button
                          type="button"
                          className="inline-flex items-center border-0! bg-transparent p-0 text-[var(--sc-button-danger-bg)] shadow-none hover:text-[var(--sc-button-danger-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                          aria-label={removed ? `Keep ${label}` : `Remove ${label}`}
                          title={removed ? "Keep role" : "Remove role"}
                          onClick={() =>
                            grant.isNew
                              ? setAdded((previous) => previous.filter((entry) => grantKey(entry) !== grantKey(grant)))
                              : toggleRemove(grant)
                          }
                          disabled={saving}
                        >
                          {removed ? <UndoIcon /> : <TrashIcon />}
                        </button>
                      </Chip>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm opacity-70">No roles in this event.</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                className={LIGHT_INPUT_CLASS}
                value={pendingRoleId}
                onChange={(event) => {
                  setPendingRoleId(event.target.value);
                  setPendingTeamId("");
                }}
                disabled={saving}
                aria-label="Role to add"
              >
                <option value="">Add role...</option>
                <optgroup label="Event roles">
                  {selectableRoles
                    .filter((role) => !isTeamScopedRole(role))
                    .map((role) => (
                      <option key={role.id} value={String(role.id)}>
                        {role.name}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="Team roles">
                  {selectableRoles.filter(isTeamScopedRole).map((role) => (
                    <option key={role.id} value={String(role.id)}>
                      {role.name}
                    </option>
                  ))}
                </optgroup>
              </select>
              {pendingTeamScoped ? (
                <select
                  className={LIGHT_INPUT_CLASS}
                  value={pendingTeamId}
                  onChange={(event) => setPendingTeamId(event.target.value)}
                  disabled={saving}
                  aria-label="Team"
                >
                  <option value="">Select a team (required)</option>
                  {teams
                    .filter((team) => !takenKeys.has(grantKey({ roleId: pendingRole.id, teamId: team.id })))
                    .map((team) => (
                      <option key={team.id} value={String(team.id)}>
                        {team.name}
                      </option>
                    ))}
                </select>
              ) : null}
              <button
                type="button"
                className="sc-button text-xs"
                onClick={addPendingRole}
                disabled={saving || !pendingRole || (pendingTeamScoped && !pendingTeamId)}
              >
                Add role
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-[var(--sc-surface-light-border)] pt-3">
              <button type="button" className="sc-button is-primary" onClick={handleSave} disabled={saving || !changeCount}>
                {saving ? "Saving..." : changeCount ? `Save (${changeCount} change${changeCount === 1 ? "" : "s"})` : "Save"}
              </button>
            </div>
          </section>
        ) : null}

        {message ? (
          <div className={`sc-alert ${message.tone === "error" ? "is-error" : "is-success"}`}>{message.text}</div>
        ) : null}
      </Card>
    </div>
  );
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

function UndoIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}
