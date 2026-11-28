import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Card,
  Panel,
  SectionHeader,
  SectionShell,
  Chip,
  Field,
  Input,
  Select,
} from "../components/ui/primitives";
import {
  addEventUserRoleAssignment,
  addTeamUserRoleAssignment,
  getAccessControlEvents,
  getAccessControlUserById,
  getRoleCatalog,
  removeEventUserRoleAssignment,
  removeTeamUserRoleAssignment,
  searchAccessControlUsers,
} from "../services/userService";
import { getTeamsLinkedToEvent } from "../services/teamService";
import {
  isAdminPrivilegeRole,
  isTeamScopedRole,
  isUserRole,
  normalizePermissionKey,
} from "../utils/roleScope";
import usePersistentState from "../hooks/usePersistentState";
import { displayProfileName } from "../utils/profilePrivacy";
import BulkRosterImportPanel from "./eventAccess/BulkRosterImportPanel";

const PAGE_SIZE = 20;

// Matches a role held anywhere the row shows one: a global access level, or an
// event/team role (already trimmed to the selected event by the caller). The
// table lists people by their roles for the event, so checking global roles
// alone filtered out nearly everyone. "none" means no global access level.
function userMatchesRoleFilter(user, roleFilter) {
  if (roleFilter === "all") return true;
  const assignments = Array.isArray(user.roles) ? user.roles : [];
  if (roleFilter === "none") return assignments.length === 0;
  const held = [
    ...assignments,
    ...(Array.isArray(user.eventRoles) ? user.eventRoles : []),
    ...(Array.isArray(user.teamRoles) ? user.teamRoles : []),
  ];
  return held.some((entry) => entry.roleId !== null && String(entry.roleId) === roleFilter);
}


const EVENT_ACCESS_SEARCH_KEY = "stallcount:event-access:search:v1";
// Characters a user search needs before any profile is fetched or shown.
const MIN_USER_SEARCH_LENGTH = 3;
const ROLE_MANAGER_ANCHOR_ID = "event-access-role-manager";
const EVENT_ACCESS_ROLE_FILTER_KEY = "stallcount:event-access:role-filter:v1";
const EVENT_ACCESS_PAGE_KEY = "stallcount:event-access:page:v1";
const EVENT_ACCESS_MANAGER_QUERY_KEY = "stallcount:event-access:manager-query:v1";
const EVENT_ACCESS_SELECTED_USER_KEY = "stallcount:event-access:selected-user:v1";
const EVENT_ACCESS_SELECTED_EVENT_KEY = "stallcount:event-access:selected-event:v1";
const EVENT_ACCESS_PENDING_ROLE_KEY = "stallcount:event-access:pending-role:v1";
const EVENT_ACCESS_SELECTED_TEAM_KEY = "stallcount:event-access:selected-team:v1";

function formatPermissionLabel(permission) {
  if (!permission) return "Permission";
  if (permission.description) return permission.description;
  return String(permission.key || "permission").replace(/_/g, " ");
}

function formatEventRoleLabel(entry) {
  if (!entry) return "Event role";
  const eventLabel = entry.eventName || entry.eventId || "Event";
  const roleLabel = entry.roleName || entry.roleId || "Role";
  return `${roleLabel} - ${eventLabel}`;
}

function formatTeamRoleLabel(entry) {
  if (!entry) return "Team role";
  const teamLabel = entry.teamName || entry.teamId || "Team";
  const roleLabel = entry.roleName || entry.roleId || "Role";
  return `${roleLabel} - ${teamLabel}`;
}

function formatEventOptionLabel(event) {
  if (!event) return "Event";
  const name = event.name || event.id || "Event";
  const range = [event.startDate, event.endDate].filter(Boolean).join(" - ");
  return range ? `${name} (${range})` : name;
}

export default function EventAccessPage() {
  const [roles, setRoles] = useState([]);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = usePersistentState(EVENT_ACCESS_SEARCH_KEY, "");
  const [roleFilter, setRoleFilter] = usePersistentState(EVENT_ACCESS_ROLE_FILTER_KEY, "all");
  const [page, setPage] = usePersistentState(EVENT_ACCESS_PAGE_KEY, 1);
  const [roleManagerQuery, setRoleManagerQuery] = usePersistentState(EVENT_ACCESS_MANAGER_QUERY_KEY, "");
  const [selectedUserId, setSelectedUserId] = usePersistentState(EVENT_ACCESS_SELECTED_USER_KEY, "");
  const [selectedEventId, setSelectedEventId] = usePersistentState(EVENT_ACCESS_SELECTED_EVENT_KEY, "");
  const [roleManagerBusy, setRoleManagerBusy] = useState(false);
  const [removingUserId, setRemovingUserId] = useState("");
  const [roleManagerError, setRoleManagerError] = useState("");
  const [pendingRoleId, setPendingRoleId] = usePersistentState(EVENT_ACCESS_PENDING_ROLE_KEY, "");
  const [selectedTeamId, setSelectedTeamId] = usePersistentState(EVENT_ACCESS_SELECTED_TEAM_KEY, "");
  const [eventTeams, setEventTeams] = useState([]);
  const [eventTeamsLoading, setEventTeamsLoading] = useState(false);

  // Directory table: one server-paged slice at a time.
  const [directoryUsers, setDirectoryUsers] = useState([]);
  const [directoryTotal, setDirectoryTotal] = useState(0);
  const [directoryLoading, setDirectoryLoading] = useState(false);

  // Role manager: its own search slice + the fully-detailed selected user.
  const [managerMatches, setManagerMatches] = useState([]);
  const [selectedUser, setSelectedUser] = useState(null);

  useEffect(() => {
    loadData();
  }, []);

  // Catalog data (roles + events) loads once; user rows are fetched on demand.
  async function loadData() {
    setLoading(true);
    setError("");
    try {
      const [roleRows, eventRows] = await Promise.all([
        getRoleCatalog(),
        getAccessControlEvents(),
      ]);
      setRoles(roleRows);
      setEvents(eventRows);
      setRoleManagerError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load access control data.");
    } finally {
      setLoading(false);
    }
  }

  // Debounced server-side fetch for the directory table.
  //
  // POPIA data minimisation: personal data is only pulled once an event is
  // actually selected. With no event chosen there is no lawful reason to read
  // the whole user directory, so we hold off entirely and clear anything a
  // previous selection loaded.
  useEffect(() => {
    if (!selectedEventId) {
      setDirectoryUsers([]);
      setDirectoryTotal(0);
      setDirectoryLoading(false);
      return undefined;
    }
    let cancelled = false;
    setDirectoryLoading(true);
    const handle = setTimeout(async () => {
      try {
        const { users, total } = await searchAccessControlUsers({
          search,
          page,
          pageSize: PAGE_SIZE,
        });
        if (cancelled) return;
        setDirectoryUsers(users);
        setDirectoryTotal(total);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Unable to load users.");
      } finally {
        if (!cancelled) setDirectoryLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [search, page, selectedEventId]);

  // Debounced server-side fetch for the role-manager user dropdown.
  //
  // POPIA: nothing is fetched until the operator has typed at least
  // MIN_USER_SEARCH_LENGTH characters, so the dropdown never lists the user
  // directory (names and email addresses) to someone just browsing.
  const managerQueryReady = roleManagerQuery.trim().length >= MIN_USER_SEARCH_LENGTH;
  useEffect(() => {
    if (!selectedEventId || !managerQueryReady) {
      setManagerMatches([]);
      return undefined;
    }
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        const { users } = await searchAccessControlUsers({
          search: roleManagerQuery,
          page: 1,
          pageSize: PAGE_SIZE,
        });
        if (!cancelled) setManagerMatches(users);
      } catch {
        if (!cancelled) setManagerMatches([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [roleManagerQuery, selectedEventId, managerQueryReady]);

  // Load full detail for the selected user (roles update after add/remove).
  useEffect(() => {
    if (!selectedUserId) {
      setSelectedUser(null);
      return undefined;
    }
    let cancelled = false;
    getAccessControlUserById(selectedUserId)
      .then((user) => {
        if (cancelled) return;
        setSelectedUser(user);
        if (!user) setSelectedUserId("");
      })
      .catch(() => {
        if (!cancelled) setSelectedUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUserId, setSelectedUserId]);

  useEffect(() => {
    if (selectedEventId && !events.some((event) => event.id === selectedEventId)) {
      setSelectedEventId("");
    }
  }, [events, selectedEventId, setSelectedEventId]);

  useEffect(() => {
    if (
      pendingRoleId &&
      !roles.some((role) => String(role.id) === String(pendingRoleId))
    ) {
      setPendingRoleId("");
    }
  }, [pendingRoleId, roles, setPendingRoleId]);

  // Teams for the selected event, used when granting a team-scoped role.
  useEffect(() => {
    if (!selectedEventId) {
      setEventTeams([]);
      setEventTeamsLoading(false);
      return undefined;
    }

    let cancelled = false;
    setEventTeamsLoading(true);

    getTeamsLinkedToEvent(selectedEventId)
      .then((data) => {
        if (cancelled) return;
        setEventTeams(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (cancelled) return;
        setEventTeams([]);
      })
      .finally(() => {
        if (!cancelled) setEventTeamsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedEventId]);

  // Drop a persisted team that is not in the selected event.
  useEffect(() => {
    if (eventTeamsLoading) return;
    if (selectedTeamId && !eventTeams.some((team) => String(team.id) === String(selectedTeamId))) {
      setSelectedTeamId("");
    }
  }, [eventTeams, eventTeamsLoading, selectedTeamId, setSelectedTeamId]);

  // Refresh the current directory page (e.g. after a role change). Mirrors the
  // load effect's POPIA guard: no event selected, no personal data pulled.
  async function refreshDirectory() {
    if (!selectedEventId) {
      setDirectoryUsers([]);
      setDirectoryTotal(0);
      return;
    }
    try {
      const { users, total } = await searchAccessControlUsers({
        search,
        page,
        pageSize: PAGE_SIZE,
      });
      setDirectoryUsers(users);
      setDirectoryTotal(total);
    } catch {
      // Non-fatal: the table keeps its last good page.
    }
  }

  async function handleAddRole(userId) {
    if (!userId) return;
    if (!selectedEventId) {
      setRoleManagerError("Select an event to manage roles.");
      return;
    }
    if (!pendingRoleId) {
      setRoleManagerError("Select a role to add.");
      return;
    }
    const selectedRole = roles.find((role) => String(role.id) === String(pendingRoleId));
    if (!selectedRole) {
      setRoleManagerError("Selected role is invalid.");
      return;
    }
    if (isAdminPrivilegeRole(selectedRole)) {
      setRoleManagerError("Admin privileges cannot be assigned from Event access control.");
      return;
    }

    setRoleManagerError("");
    setRoleManagerBusy(true);
    try {
      const assignment = await addEventUserRoleAssignment(userId, pendingRoleId, selectedEventId);
      setSelectedUser((prev) => {
        if (!prev || prev.id !== userId) return prev;
        const eventRoles = Array.isArray(prev.eventRoles) ? prev.eventRoles : [];
        return { ...prev, eventRoles: [...eventRoles, assignment] };
      });
      setPendingRoleId("");
      refreshDirectory();
    } catch (err) {
      setRoleManagerError(err instanceof Error ? err.message : "Unable to add role.");
    } finally {
      setRoleManagerBusy(false);
    }
  }

  async function handleAddTeamRole(userId) {
    if (!userId) return;
    if (!selectedEventId) {
      setRoleManagerError("Select an event to manage roles.");
      return;
    }
    if (!pendingRoleId) {
      setRoleManagerError("Select a role to add.");
      return;
    }
    if (!selectedTeamId) {
      setRoleManagerError("Select a team to add this role for.");
      return;
    }
    const selectedRole = roles.find((role) => String(role.id) === String(pendingRoleId));
    if (!selectedRole) {
      setRoleManagerError("Selected role is invalid.");
      return;
    }
    // Same escalation firewall as the event path: this page must never be able
    // to grant admin privileges.
    if (isAdminPrivilegeRole(selectedRole)) {
      setRoleManagerError("Admin privileges cannot be assigned from Event access control.");
      return;
    }

    setRoleManagerError("");
    setRoleManagerBusy(true);
    try {
      const assignment = await addTeamUserRoleAssignment(
        userId,
        pendingRoleId,
        selectedTeamId,
        selectedEventId,
      );
      setSelectedUser((prev) => {
        if (!prev || prev.id !== userId) return prev;
        const teamRoles = Array.isArray(prev.teamRoles) ? prev.teamRoles : [];
        return { ...prev, teamRoles: [...teamRoles, assignment] };
      });
      // Keep the role selected so another team can be granted straight away;
      // the just-granted team drops out of the team list on its own.
      setSelectedTeamId("");
      refreshDirectory();
    } catch (err) {
      setRoleManagerError(err instanceof Error ? err.message : "Unable to add team role.");
    } finally {
      setRoleManagerBusy(false);
    }
  }

  async function handleRemoveTeamRole(userId, assignment) {
    if (!userId) return;
    setRoleManagerError("");
    setRoleManagerBusy(true);
    try {
      await removeTeamUserRoleAssignment(
        assignment.assignmentId,
        userId,
        assignment.roleId,
        assignment.teamId,
        assignment.eventId,
      );
      setSelectedUser((prev) => {
        if (!prev || prev.id !== userId) return prev;
        const teamRoles = Array.isArray(prev.teamRoles) ? prev.teamRoles : [];
        const nextTeamRoles = teamRoles.filter((role) => {
          if (assignment.assignmentId) {
            return role.assignmentId !== assignment.assignmentId;
          }
          if (assignment.teamId) {
            return (
              role.roleId !== assignment.roleId ||
              role.teamId !== assignment.teamId ||
              role.eventId !== assignment.eventId
            );
          }
          return role.roleId !== assignment.roleId;
        });
        return { ...prev, teamRoles: nextTeamRoles };
      });
      refreshDirectory();
    } catch (err) {
      setRoleManagerError(err instanceof Error ? err.message : "Unable to remove team role.");
    } finally {
      setRoleManagerBusy(false);
    }
  }

  async function handleRemoveRole(userId, assignment) {
    if (!userId) return;
    if (!selectedEventId) {
      setRoleManagerError("Select an event to manage roles.");
      return;
    }
    setRoleManagerError("");
    setRoleManagerBusy(true);
    try {
      await removeEventUserRoleAssignment(
        assignment.assignmentId,
        userId,
        assignment.roleId,
        selectedEventId,
      );
      setSelectedUser((prev) => {
        if (!prev || prev.id !== userId) return prev;
        const eventRoles = Array.isArray(prev.eventRoles) ? prev.eventRoles : [];
        const nextEventRoles = eventRoles.filter((role) => {
          if (assignment.assignmentId) {
            return role.assignmentId !== assignment.assignmentId;
          }
          if (assignment.eventId) {
            return role.roleId !== assignment.roleId || role.eventId !== assignment.eventId;
          }
          return role.roleId !== assignment.roleId;
        });
        return { ...prev, eventRoles: nextEventRoles };
      });
      refreshDirectory();
    } catch (err) {
      setRoleManagerError(err instanceof Error ? err.message : "Unable to remove role.");
    } finally {
      setRoleManagerBusy(false);
    }
  }

  // Table "Select": load the person into the role manager above and bring it
  // into view, so their roles can be changed there.
  function handleSelectFromTable(user) {
    if (!user?.id) return;
    setSelectedUserId(user.id);
    setRoleManagerError("");
    setPendingRoleId("");
    if (typeof document !== "undefined") {
      document
        .getElementById(ROLE_MANAGER_ANCHOR_ID)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // Table "Remove": take away every role this person holds for the selected
  // event (event-wide and team roles). Global access levels and the account
  // itself are untouched. RLS refuses a delete silently (success, zero rows),
  // so the person is re-read afterwards to report anything that stayed.
  async function handleRemoveFromEvent(user) {
    if (!user?.id || !selectedEventId) return;
    const eventRoles = Array.isArray(user.eventRoles) ? user.eventRoles : [];
    const teamRoles = Array.isArray(user.teamRoles) ? user.teamRoles : [];
    const total = eventRoles.length + teamRoles.length;
    if (!total) return;
    const confirmed = window.confirm(
      `Remove ${displayProfileName(user)} from ${selectedEventName || "this event"}?

` +
        `This removes their ${total} role${total === 1 ? "" : "s"} for this event. ` +
        "Their account and roles at other events are kept.",
    );
    if (!confirmed) return;

    setRemovingUserId(user.id);
    setError("");
    try {
      // A refused removal throws; keep going so the others are still removed,
      // and let the re-read below report what stayed.
      for (const entry of eventRoles) {
        try {
          await removeEventUserRoleAssignment(entry.assignmentId, user.id, entry.roleId, selectedEventId);
        } catch {
          // Counted by the re-read.
        }
      }
      for (const entry of teamRoles) {
        try {
          await removeTeamUserRoleAssignment(
            entry.assignmentId,
            user.id,
            entry.roleId,
            entry.teamId,
            entry.eventId,
          );
        } catch {
          // Counted by the re-read.
        }
      }
      const after = await getAccessControlUserById(user.id);
      const remaining = after
        ? [...(after.eventRoles || []), ...(after.teamRoles || [])].filter(
            (entry) => entry.eventId === selectedEventId,
          ).length
        : 0;
      if (remaining > 0) {
        setError(
          `${remaining} role${remaining === 1 ? "" : "s"} could not be removed. ` +
            "You may not have permission to remove them.",
        );
      }
      if (selectedUserId === user.id) setSelectedUser(after);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove this person from the event.");
    } finally {
      setRemovingUserId("");
      refreshDirectory();
    }
  }

  const rolesWithPermissions = useMemo(
    () =>
      roles
        .map((role) => ({
          ...role,
          permissions: Array.isArray(role.permissions) ? role.permissions : [],
        }))
        .filter((role) => !isAdminPrivilegeRole(role) && !isUserRole(role)),
    [roles],
  );

  // Roles overlap but aren't strictly nested. To save space, list roles from
  // fewest to most permissions and show each role only the permissions not
  // already shown above; the rest collapse into a muted "+N shared" count.
  const rolePermissionRows = useMemo(() => {
    const seen = new Set();
    return [...rolesWithPermissions]
      .sort((a, b) => a.permissions.length - b.permissions.length)
      .map((role) => {
        const unique = [];
        let sharedCount = 0;
        role.permissions.forEach((permission) => {
          const key = normalizePermissionKey(
            permission?.key || permission?.name || permission?.value || permission,
          );
          if (seen.has(key)) {
            sharedCount += 1;
          } else {
            seen.add(key);
            unique.push(permission);
          }
        });
        return { role, unique, sharedCount };
      });
  }, [rolesWithPermissions]);

  // Search resets to the first page; role filter narrows the loaded page only.
  useEffect(() => {
    setPage(1);
  }, [search, setPage]);

  // Role filter is applied to the loaded page (PostgREST cross-join filtering
  // is impractical here); paging counts remain search-scoped.
  //
  // Rows are also narrowed to the selected event: each user's event/team roles
  // are trimmed to that event, and anyone left holding none is dropped, so the
  // table answers "who has access to THIS event" rather than listing every
  // profile in the directory.
  const pagedUsers = useMemo(() => {
    if (!selectedEventId) {
      return directoryUsers.filter((user) => userMatchesRoleFilter(user, roleFilter));
    }

    // Trim to the event first, then filter, so the role filter sees the same
    // event roles the table shows.
    return directoryUsers
      .map((user) => {
        const eventRoles = (Array.isArray(user.eventRoles) ? user.eventRoles : []).filter(
          (entry) => entry.eventId === selectedEventId,
        );
        const teamRoles = (Array.isArray(user.teamRoles) ? user.teamRoles : []).filter(
          (entry) => entry.eventId === selectedEventId,
        );
        return { ...user, eventRoles, teamRoles };
      })
      .filter((user) => user.eventRoles.length > 0 || user.teamRoles.length > 0)
      .filter((user) => userMatchesRoleFilter(user, roleFilter));
  }, [directoryUsers, roleFilter, selectedEventId]);

  // Ensure the selected user always appears as an option in the dropdown.
  const matchingUsers = useMemo(() => {
    if (!selectedEventId) return selectedUser ? [selectedUser] : [];
    if (selectedUser && !managerMatches.some((user) => user.id === selectedUser.id)) {
      return [selectedUser, ...managerMatches].slice(0, PAGE_SIZE);
    }
    return managerMatches;
  }, [managerMatches, selectedEventId, selectedUser]);

  const selectedAssignments = Array.isArray(selectedUser?.roles) ? selectedUser.roles : [];
  const selectedEventRoles = useMemo(
    () => (Array.isArray(selectedUser?.eventRoles) ? selectedUser.eventRoles : []),
    [selectedUser],
  );

  const eventOptions = useMemo(
    () =>
      events
        .filter((event) => event?.id)
        .map((event) => ({
          id: event.id,
          name: event.name || "Event",
          startDate: event.startDate,
          endDate: event.endDate,
        })),
    [events],
  );

  const selectedEventName = useMemo(
    () => eventOptions.find((event) => event.id === selectedEventId)?.name || "",
    [eventOptions, selectedEventId],
  );

  const selectedEventRolesForEvent = useMemo(
    () =>
      selectedEventId
        ? selectedEventRoles.filter((entry) => entry.eventId === selectedEventId)
        : [],
    [selectedEventId, selectedEventRoles],
  );

  const availableRoles = useMemo(() => {
    const assignedRoleIds = new Set(
      selectedEventRolesForEvent
        .map((assignment) => assignment.roleId)
        .filter((value) => value !== null && value !== undefined)
        .map((value) => String(value)),
    );
    return roles.filter(
      (role) =>
        !assignedRoleIds.has(String(role.id)) &&
        !isAdminPrivilegeRole(role) &&
        !isTeamScopedRole(role),
    );
  }, [roles, selectedEventRolesForEvent]);

  const selectedTeamRoles = useMemo(
    () => (Array.isArray(selectedUser?.teamRoles) ? selectedUser.teamRoles : []),
    [selectedUser],
  );

  // All team grants for the event (every team), shown as chips.
  const selectedTeamRolesForEvent = useMemo(
    () =>
      selectedEventId
        ? selectedTeamRoles.filter((entry) => entry.eventId === selectedEventId)
        : [],
    [selectedEventId, selectedTeamRoles],
  );

  // Team roles are never filtered out: one person can hold the same role for
  // several teams in an event, so "Captain" must stay selectable after the
  // first grant. Teams already holding the chosen role are removed instead.
  const availableTeamRoles = useMemo(
    () => roles.filter((role) => !isAdminPrivilegeRole(role) && isTeamScopedRole(role)),
    [roles],
  );

  const pendingRoleIsTeamScoped = useMemo(() => {
    if (!pendingRoleId) return false;
    const role = roles.find((entry) => String(entry.id) === String(pendingRoleId));
    return isTeamScopedRole(role);
  }, [pendingRoleId, roles]);

  // Teams still grantable for the chosen role: drop the ones this user already
  // holds that role for, so the same grant can't collide with the unique index.
  const availableTeams = useMemo(() => {
    if (!pendingRoleIsTeamScoped) return eventTeams;
    const takenTeamIds = new Set(
      selectedTeamRolesForEvent
        .filter((entry) => String(entry.roleId) === String(pendingRoleId))
        .map((entry) => String(entry.teamId)),
    );
    return eventTeams.filter((team) => !takenTeamIds.has(String(team.id)));
  }, [eventTeams, pendingRoleId, pendingRoleIsTeamScoped, selectedTeamRolesForEvent]);

  const totalResults = directoryTotal;
  const pageCount = Math.max(1, Math.ceil(totalResults / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  // The event narrowing (like the role filter) applies to the loaded page only,
  // so the server-side total would overstate what the table actually shows.
  const visibleCountLabel = selectedEventId
    ? `${pagedUsers.length} linked to this event (page ${currentPage} of ${pageCount})`
    : "No event selected";

  useEffect(() => {
    if (page !== currentPage) {
      setPage(currentPage);
    }
  }, [page, currentPage, setPage]);

  const isEmpty = !directoryLoading && pagedUsers.length === 0;

  return (
    <div className="min-h-screen bg-surface text-ink">
      <SectionShell as="header" className="py-6">
        <Card className="space-y-4 p-6 sm:p-8">
          <SectionHeader
            title="Event access control"
            action={
              <div className="flex flex-wrap gap-3">
                <Link to="/admin" className="sc-button">
                  Admin hub
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    loadData();
                    refreshDirectory();
                  }}
                  className="sc-button"
                  disabled={loading}
                >
                  {loading ? "Refreshing..." : "Refresh data"}
                </button>
              </div>
            }
          />
        </Card>
      </SectionShell>

      <SectionShell as="main" className="space-y-5 pb-16">
          <Panel id={ROLE_MANAGER_ANCHOR_ID} className="scroll-mt-24 space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold text-ink">Role manager</p>
              {selectedUser ? (
                <button
                  type="button"
                  className="sc-button is-ghost text-xs"
                  onClick={() => {
                    setSelectedUserId("");
                    setRoleManagerQuery("");
                    setRoleManagerError("");
                    setPendingRoleId("");
                  }}
                >
                  Clear selection
                </button>
              ) : null}
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Event">
                <Select
                  value={selectedEventId}
                  onChange={(event) => {
                    setSelectedEventId(event.target.value);
                    setRoleManagerError("");
                    setPendingRoleId("");
                  }}
                  disabled={eventOptions.length === 0}
                >
                  <option value="">
                    {eventOptions.length === 0 ? "No linked events" : "Select an event"}
                  </option>
                  {eventOptions.map((event) => (
                    <option key={event.id} value={event.id}>
                      {formatEventOptionLabel(event)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Search user">
                <Input
                  type="search"
                  value={roleManagerQuery}
                  placeholder="Type at least 3 characters"
                  onChange={(event) => setRoleManagerQuery(event.target.value)}
                  disabled={!selectedEventId}
                />
              </Field>
              <Field label="Select user">
                <Select
                  value={selectedUserId}
                  onChange={(event) => {
                    setSelectedUserId(event.target.value);
                    setRoleManagerError("");
                    setPendingRoleId("");
                  }}
                  disabled={!selectedEventId || matchingUsers.length === 0}
                >
                  <option value="">
                    {!selectedEventId
                      ? "Select an event first"
                      : matchingUsers.length === 0
                        ? managerQueryReady
                          ? "No matches"
                          : "Type 3+ characters to search"
                        : "Choose a user"}
                  </option>
                  {matchingUsers.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.fullName || "Unnamed"} - {user.email || user.id}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {selectedUser ? (
              <div className="space-y-3 border-t border-border/60 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-ink">Global roles</p>
                  {roleManagerBusy ? (
                    <Chip variant="ghost" className="text-xs text-ink-muted">
                      Saving...
                    </Chip>
                  ) : null}
                </div>
                {selectedAssignments.length === 0 ? (
                  <span className="text-xs text-ink-muted">No role assigned</span>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedAssignments.map((assignment) => (
                      <Chip
                        key={assignment.assignmentId || assignment.roleId}
                        variant="tag"
                        className="text-xs"
                      >
                        {assignment.roleName || "Role"}
                      </Chip>
                    ))}
                  </div>
                )}
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Event roles (selected event)
                  </p>
                  {!selectedEventId ? (
                    <span className="text-xs text-ink-muted">Select an event to view roles.</span>
                  ) : selectedEventRolesForEvent.length === 0 ? (
                    <span className="text-xs text-ink-muted">No event roles assigned for this event.</span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedEventRolesForEvent.map((entry) => (
                        <div
                          key={entry.assignmentId || `${entry.eventId}-${entry.roleId}`}
                          className="flex items-center gap-1"
                        >
                          <Chip variant="ghost" className="text-xs">
                            {formatEventRoleLabel(entry)}
                          </Chip>
                          <button
                            type="button"
                            className="text-xs uppercase tracking-wide text-rose-200 hover:text-rose-100 disabled:cursor-not-allowed disabled:opacity-60"
                            onClick={() => handleRemoveRole(selectedUser.id, entry)}
                            disabled={roleManagerBusy || !selectedEventId}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Team roles (selected event)
                  </p>
                  {!selectedEventId ? (
                    <span className="text-xs text-ink-muted">Select an event to view team roles.</span>
                  ) : selectedTeamRolesForEvent.length === 0 ? (
                    <span className="text-xs text-ink-muted">No team roles assigned for this event.</span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedTeamRolesForEvent.map((entry) => (
                        <div
                          key={entry.assignmentId || `${entry.teamId}-${entry.roleId}`}
                          className="flex items-center gap-1"
                        >
                          <Chip variant="ghost" className="text-xs">
                            {formatTeamRoleLabel(entry)}
                          </Chip>
                          <button
                            type="button"
                            className="text-xs uppercase tracking-wide text-rose-200 hover:text-rose-100 disabled:cursor-not-allowed disabled:opacity-60"
                            onClick={() => handleRemoveTeamRole(selectedUser.id, entry)}
                            disabled={roleManagerBusy}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {/* Role first; team only appears once a team-scoped role is picked. */}
                  <Select
                    value={pendingRoleId}
                    onChange={(event) => {
                      setPendingRoleId(event.target.value);
                      setSelectedTeamId("");
                      setRoleManagerError("");
                    }}
                    disabled={
                      roleManagerBusy ||
                      availableRoles.length + availableTeamRoles.length === 0 ||
                      !selectedEventId
                    }
                  >
                    <option value="">
                      {availableRoles.length + availableTeamRoles.length === 0
                        ? "All roles assigned"
                        : "Add role..."}
                    </option>
                    {availableRoles.length > 0 ? (
                      <optgroup label="Event roles">
                        {availableRoles.map((role) => (
                          <option key={role.id} value={String(role.id)}>
                            {role.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {availableTeamRoles.length > 0 ? (
                      <optgroup label="Team roles">
                        {availableTeamRoles.map((role) => (
                          <option key={role.id} value={String(role.id)}>
                            {role.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </Select>
                  {pendingRoleIsTeamScoped ? (
                    <Select
                      value={selectedTeamId}
                      onChange={(event) => {
                        setSelectedTeamId(event.target.value);
                        setRoleManagerError("");
                      }}
                      disabled={!selectedEventId || roleManagerBusy || eventTeamsLoading}
                    >
                      <option value="">
                        {eventTeamsLoading
                          ? "Loading teams..."
                          : eventTeams.length === 0
                            ? "No teams in this event"
                            : availableTeams.length === 0
                              ? "All teams already assigned"
                              : "Select a team (required)"}
                      </option>
                      {availableTeams.map((team) => (
                        <option key={team.id} value={String(team.id)}>
                          {team.name}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                  <button
                    type="button"
                    className="sc-button is-ghost text-xs"
                    onClick={() =>
                      pendingRoleIsTeamScoped
                        ? handleAddTeamRole(selectedUser.id)
                        : handleAddRole(selectedUser.id)
                    }
                    disabled={
                      roleManagerBusy ||
                      !pendingRoleId ||
                      !selectedEventId ||
                      (pendingRoleIsTeamScoped && !selectedTeamId)
                    }
                  >
                    {pendingRoleIsTeamScoped ? "Add team role" : "Add role"}
                  </button>
                  {roleManagerError ? (
                    <span className="text-xs text-rose-200">{roleManagerError}</span>
                  ) : null}
                </div>
                {pendingRoleIsTeamScoped && !selectedTeamId ? (
                  <p className="text-xs text-amber-200">
                    {availableTeams.length === 0
                      ? "This user already holds that role for every team in this event."
                      : "This role is granted per team - select a team to continue."}
                  </p>
                ) : null}
                <p className="text-xs text-ink-muted">
                  Admin-capable roles are excluded here. Use Admin access control for global admin assignment.
                </p>
              </div>
            ) : null}
          </Panel>
          <Panel className="space-y-3 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-ink">Role permissions</p>
              <p className="text-xs text-ink-muted">
                Each row adds only what it grants beyond the rows above.
              </p>
            </div>
            {rolePermissionRows.length === 0 ? (
              <p className="text-xs text-ink-muted">No role catalogue loaded yet.</p>
            ) : (
              <div className="divide-y divide-border/60">
                {rolePermissionRows.map(({ role, unique, sharedCount }) => (
                  <div
                    key={role.id}
                    className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-start sm:gap-4"
                  >
                    <p className="text-sm font-semibold text-ink sm:w-40 sm:shrink-0">{role.name}</p>
                    {role.permissions.length === 0 ? (
                      <span className="text-xs text-ink-muted">No permissions assigned</span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1">
                        {sharedCount > 0 ? (
                          <span className="text-xs text-ink-muted">+{sharedCount} shared</span>
                        ) : null}
                        {unique.length === 0 ? (
                          <span className="text-xs text-ink-muted">No new permissions</span>
                        ) : (
                          unique.map((permission) => (
                            <Chip
                              key={
                                permission.key ||
                                permission.name ||
                                permission.value ||
                                formatPermissionLabel(permission)
                              }
                              variant="tag"
                              className="text-xs"
                            >
                              {formatPermissionLabel(permission)}
                            </Chip>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Panel>
          <Panel className="space-y-4 p-5">
          <SectionHeader
            eyebrowVariant="tag"
            title="People and event access"
          />
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Search">
              <Input
                type="search"
                value={search}
                placeholder={selectedEventId ? "Search profiles" : "Select an event first"}
                onChange={(event) => setSearch(event.target.value)}
                disabled={!selectedEventId}
              />
            </Field>
            <Field label="Filter by role">
              <Select
                value={roleFilter}
                onChange={(event) => setRoleFilter(event.target.value)}
                disabled={!selectedEventId}
              >
                <option value="all">All roles</option>
                <option value="none">No role assigned</option>
                {roles.map((role) => (
                  <option key={role.id} value={String(role.id)}>
                    {role.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex flex-col justify-end gap-0.5 pb-1 text-xs">
              <span className="text-ink">{visibleCountLabel}</span>
              <span className="text-ink-muted">
                {selectedEventId ? selectedEventName : `Page ${currentPage} of ${pageCount}`}
              </span>
            </div>
          </div>
          {error ? (
            <Panel className="border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</Panel>
          ) : null}
          <div className="overflow-hidden rounded-xl border border-border/60">
            {directoryLoading ? (
              <div className="p-6 text-sm text-ink-muted">Loading access records...</div>
            ) : isEmpty ? (
              <div className="p-6 text-sm text-ink-muted">
                {selectedEventId
                  ? "No users on this page hold a role for the selected event."
                  : "Select an event to load the people linked to it."}
              </div>
            ) : (
              <div className="max-h-[65vh] overflow-auto">
                <table className="w-full table-fixed divide-y divide-border text-xs sm:text-xs">
                  <thead className="bg-surface sticky top-0 z-10">
                    <tr>
                      <th className="w-[28%] px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-ink-muted sm:px-3 sm:py-2">
                        Name
                      </th>
                      <th className="w-[18%] px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-ink-muted sm:px-3 sm:py-2">
                        Access levels
                      </th>
                      <th className="w-[36%] px-2 py-1.5 text-left font-semibold uppercase tracking-wide text-ink-muted sm:px-3 sm:py-2">
                        Event roles
                      </th>
                      <th className="w-[18%] px-2 py-1.5 text-right font-semibold uppercase tracking-wide text-ink-muted sm:px-3 sm:py-2">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {pagedUsers.map((user) => {
                      const assignments = Array.isArray(user.roles) ? user.roles : [];
                      const eventRoles = Array.isArray(user.eventRoles) ? user.eventRoles : [];
                      const teamRoles = Array.isArray(user.teamRoles) ? user.teamRoles : [];
                      return (
                        <tr key={user.id} className="hover:bg-surface-muted">
                          <td className="break-words px-2 py-1.5 align-top text-sm font-semibold text-ink sm:px-3 sm:py-2 sm:text-sm">
                            {displayProfileName(user)}
                          </td>
                          <td className="px-2 py-1.5 align-top sm:px-3 sm:py-2">
                            {assignments.length === 0 ? (
                              <span className="text-xs text-ink-muted">No role assigned</span>
                            ) : (
                              <div className="flex flex-wrap gap-0.5 sm:gap-1">
                                {assignments.map((assignment) => (
                                  <Chip
                                    key={assignment.assignmentId || assignment.roleId}
                                    variant="tag"
                                    className="text-xs"
                                  >
                                    {assignment.roleName || "Role"}
                                  </Chip>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-1.5 align-top sm:px-3 sm:py-2">
                            {eventRoles.length === 0 && teamRoles.length === 0 ? (
                              <span className="text-xs text-ink-muted">No event roles</span>
                            ) : (
                              <div className="flex flex-wrap gap-0.5 sm:gap-1">
                                {eventRoles.map((entry) => (
                                  <Chip
                                    key={entry.assignmentId || `${entry.eventId}-${entry.roleId}`}
                                    variant="ghost"
                                    className="text-xs"
                                  >
                                    {selectedEventId
                                      ? entry.roleName || entry.roleId || "Role"
                                      : formatEventRoleLabel(entry)}
                                  </Chip>
                                ))}
                                {teamRoles.map((entry) => (
                                  <Chip
                                    key={`team-${entry.assignmentId || `${entry.teamId}-${entry.roleId}`}`}
                                    variant="ghost"
                                    className="text-xs"
                                    title={entry.eventName || ""}
                                  >
                                    {formatTeamRoleLabel(entry)}
                                  </Chip>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-1.5 align-top sm:px-3 sm:py-2">
                            <div className="flex flex-col items-end gap-1 sm:flex-row sm:justify-end">
                              <button
                                type="button"
                                className="sc-button is-ghost px-2 py-1 text-xs"
                                onClick={() => handleSelectFromTable(user)}
                                disabled={selectedUserId === user.id}
                              >
                                {selectedUserId === user.id ? "Selected" : "Select"}
                              </button>
                              {selectedEventId ? (
                                <button
                                  type="button"
                                  className="sc-button is-danger px-2 py-1 text-xs"
                                  onClick={() => handleRemoveFromEvent(user)}
                                  disabled={Boolean(removingUserId)}
                                >
                                  {removingUserId === user.id ? "Removing..." : "Remove"}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {totalResults > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-ink-muted">{visibleCountLabel}</span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="sc-button is-ghost text-xs"
                  onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                  disabled={currentPage <= 1}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="sc-button is-ghost text-xs"
                  onClick={() => setPage((prev) => Math.min(pageCount, prev + 1))}
                  disabled={currentPage >= pageCount}
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
          </Panel>
          <BulkRosterImportPanel eventId={selectedEventId} teams={eventTeams} teamsLoading={eventTeamsLoading} />
      </SectionShell>
    </div>
  );
}
