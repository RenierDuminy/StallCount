import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { Card, Panel, SectionHeader, SectionShell } from "../components/ui/primitives";
import {
  ADMIN_ACCESS_ACCESS_ROLES,
  ADMIN_OVERRIDE_PERMISSIONS,
  CAPTAIN_ACCESS_PERMISSIONS,
  EVENT_ACCESS_PERMISSIONS,
  MATCH_CORRECTIONS_ACCESS_ROLES,
  MEDIA_ACCESS_PERMISSIONS,
  SCOREKEEPER_ACCESS_PERMISSIONS,
  SCOREKEEPER_ACCESS_ROLES,
  SPIRIT_SCORES_ACCESS_ROLES,
  SYS_ADMIN_ACCESS_PERMISSIONS,
  TOURNAMENT_DIRECTOR_ACCESS_ROLES,
  userHasAnyPermission,
  userHasAnyRole,
} from "../utils/accessControl";

// Each tile carries the same gate as its route in AppRoutes.jsx (roles and/or
// permissions, ANDed, with admin_override passing everything), so a tile is
// shown only when its page will open. Keep the two in step.
const PLAYOFF_STRUCTURE_ROUTE_ROLES = ["admin", "administrator", "sys_admin", "tournament_director"];

const ADMIN_MODULE_PRIORITY = [
  "Scorekeeper",
  "Spirit scores",
  "Captain",
  "Event access control",
  "Media",
  "Broadcast overlays",
  "Event setup",
  "Tournament director",
  "Match corrections",
  "Playoff structure",
];
const ADMIN_MODULE_DIVIDER_AFTER = new Set(["Spirit scores", "Playoff structure"]);

const ADMIN_MODULES = [
  {
    label: "Scorekeeper",
    description:
      "Open the live scoring console. Pick Competitive or Casual tracking in match setup.",
    to: "/scorekeeper",
    accent: "border border-live-border bg-live-bg text-live-ink",
    colorVar: "--sc-live",
    gate: { roles: SCOREKEEPER_ACCESS_ROLES, permissions: SCOREKEEPER_ACCESS_PERMISSIONS },
  },
  {
    label: "Scrimmage",
    description:
      "Scrimmage console with the same live scoring workflow for test matches.",
    to: "/admin/scrimmage",
    accent: "border border-live-border bg-live-bg text-live-ink",
    colorVar: "--sc-live",
  },
  {
    label: "Captain",
    description:
      "Give spirit scores, confirm match results, and manage your team roster.",
    to: "/captain",
    accent: "border border-warning-border bg-warning-bg text-warning-ink",
    colorVar: "--sc-warning",
    gate: { permissions: CAPTAIN_ACCESS_PERMISSIONS },
  },
  {
    label: "Sys admin",
    description:
      "Browse and edit any Supabase table directly, with cascade-aware deletes and build diagnostics.",
    to: "/admin/system",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { permissions: SYS_ADMIN_ACCESS_PERMISSIONS },
  },
  {
    label: "Access control",
    description:
      "Scan every account, view their IDs, and change access tiers without leaving the admin hub.",
    to: "/admin/access",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { roles: ADMIN_ACCESS_ACCESS_ROLES },
  },
  {
    label: "Event access control",
    description:
      "Review event-linked access and role assignments tied to specific competitions.",
    to: "/admin/event-access",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { permissions: EVENT_ACCESS_PERMISSIONS },
  },
  {
    label: "Signup management",
    description:
      "Export the current event roster as a CSV, grouped by team, for use outside StallCount.",
    to: "/admin/signup-management",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { roles: TOURNAMENT_DIRECTOR_ACCESS_ROLES },
  },
  {
    label: "Tournament director",
    description:
      "Desktop command centre to view, create, and alter tournament data across every table.",
    to: "/admin/tournament-director",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { roles: TOURNAMENT_DIRECTOR_ACCESS_ROLES },
  },
  {
    label: "Match corrections",
    description:
      "Audit a match's point-by-point log, find discrepancies, and fix scores, scorers, and assists.",
    to: "/admin/match-corrections",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { roles: MATCH_CORRECTIONS_ACCESS_ROLES },
  },
  {
    label: "Playoff structure",
    description:
      "Inspect bracket definitions and resolve bracket nodes into scheduled matches from pool or bracket sources.",
    to: "/admin/playoff-structure",
    accent: "border border-warning-border bg-warning-bg text-warning-ink",
    colorVar: "--sc-warning",
    gate: { roles: PLAYOFF_STRUCTURE_ROUTE_ROLES },
  },
  {
    label: "Media",
    description:
      "Attach stream links to matches and manage team branding colours for streaming overlays.",
    to: "/admin/media",
    accent: "border border-media-border bg-media-bg text-media-ink",
    colorVar: "--sc-media",
    gate: { permissions: MEDIA_ACCESS_PERMISSIONS },
  },
  {
    label: "Broadcast overlays",
    description:
      "Run the live-stream scoreboard: pick a match, copy the OBS overlay URL, and trigger on-screen banners.",
    to: "/admin/overlays",
    accent: "border border-media-border bg-media-bg text-media-ink",
    colorVar: "--sc-media",
    gate: { permissions: MEDIA_ACCESS_PERMISSIONS },
  },
  {
    label: "Event setup",
    description:
      "Step-by-step flow to create events, their divisions, pools, and seeded matches before publishing.",
    to: "/admin/event-setup",
    accent: "border border-warning-border bg-warning-bg text-warning-ink",
    colorVar: "--sc-warning",
    gate: { roles: TOURNAMENT_DIRECTOR_ACCESS_ROLES },
  },
  {
    label: "Custom scripts",
    description:
      "View, edit, and run bundled admin JS scripts with local browser overrides.",
    to: "/admin/custom-scripts",
    accent: "border border-admin-border bg-admin-bg text-admin-ink",
    colorVar: "--sc-admin",
    gate: { permissions: SYS_ADMIN_ACCESS_PERMISSIONS },
  },
  {
    label: "Spirit scores",
    description: "Capture and review spirit scores for completed matches.",
    to: "/spirit-scores",
    accent: "border border-border bg-surface-muted text-ink",
    colorVar: "--sc-accent",
    // Match officials only; captains give spirit in the captain portal.
    gate: { roles: SPIRIT_SCORES_ACCESS_ROLES },
  },
];

export default function AdminPage() {
  const { session, roles, roleCatalog } = useAuth();
  const visibleModules = useMemo(() => {
    const priorityLookup = new Map(
      ADMIN_MODULE_PRIORITY.map((label, index) => [label.toLowerCase(), index]),
    );
    const user = session?.user ?? null;
    const assignments = Array.isArray(roles) ? roles : [];
    const hasAdminOverride = userHasAnyPermission(user, ADMIN_OVERRIDE_PERMISSIONS, assignments, roleCatalog);

    // The same test ProtectedRoute applies: roles AND permissions, each only
    // when the route names some, with admin_override passing everything.
    const canOpen = (gate) => {
      if (!gate) return true;
      if (hasAdminOverride) return true;
      const rolesOk = gate.roles?.length ? userHasAnyRole(user, gate.roles, assignments) : true;
      const permissionsOk = gate.permissions?.length
        ? userHasAnyPermission(user, gate.permissions, assignments, roleCatalog)
        : true;
      return rolesOk && permissionsOk;
    };

    return ADMIN_MODULES.filter((module) => canOpen(module.gate)).sort((left, right) => {
      const leftPriority = priorityLookup.get(left.label.toLowerCase());
      const rightPriority = priorityLookup.get(right.label.toLowerCase());

      if (leftPriority !== undefined && rightPriority !== undefined) {
        return leftPriority - rightPriority;
      }

      if (leftPriority !== undefined) {
        return -1;
      }

      if (rightPriority !== undefined) {
        return 1;
      }

      return left.label.localeCompare(right.label);
    });
  }, [session, roles, roleCatalog]);

  return (
    <div className="pb-16 text-ink">
      <SectionShell as="header" className="py-6">
        <Card className="space-y-4 p-6 sm:p-8">
          <SectionHeader
            title="Admin tools"
            description="Choose your workspace to access the specialised controls you need."
          />
        </Card>
      </SectionShell>

      <SectionShell as="main" className="space-y-6 py-6">
        <div className="grid gap-6 md:grid-cols-3">
          {visibleModules.map((module) => (
            <div key={module.label} className="contents">
              <Panel
                variant="tinted"
                className="flex h-full flex-col justify-between p-6 transition hover:-translate-y-0.5"
              >
                <header className="space-y-2">
                  <div className="inline-block">
                    <h3 className="text-lg font-semibold text-white">{module.label}</h3>
                    <hr
                      aria-hidden="true"
                      className="h-0.5 w-full rounded-full border-0"
                      style={{ backgroundColor: `var(${module.colorVar})` }}
                    />
                  </div>
                  <p className="text-sm text-ink-muted">{module.description}</p>
                </header>
                <Link to={module.to} className="mt-6 sc-button">
                  Open {module.label}
                </Link>
              </Panel>
              {ADMIN_MODULE_DIVIDER_AFTER.has(module.label) ? (
                <div
                  aria-hidden="true"
                  className="md:col-span-3 h-px w-full bg-slate-200"
                />
              ) : null}
            </div>
          ))}
        </div>
      </SectionShell>
    </div>
  );
}
