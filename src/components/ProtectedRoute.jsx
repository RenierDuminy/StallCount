import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import PageLoading from "./PageLoading";
import {
  ADMIN_OVERRIDE_PERMISSIONS,
  normalisePermissionList,
  normaliseRoleList,
  userHasAnyPermission,
  userHasAnyRole,
} from "../utils/accessControl";

export default function ProtectedRoute({
  children,
  allowedRoles,
  allowedPermissions,
  requireNonViewer = false,
}) {
  const { session, loading, roles, rolesLoading, roleCatalog, roleCatalogLoading } = useAuth();
  // Passed to /login so signing in returns here (src/utils/loginReturn.js).
  const location = useLocation();

  const shouldCheckRoles = Array.isArray(allowedRoles) ? allowedRoles.length > 0 : Boolean(allowedRoles);
  const shouldCheckPermissions = Array.isArray(allowedPermissions)
    ? allowedPermissions.length > 0
    : Boolean(allowedPermissions);
  const shouldCheckNonViewer = Boolean(requireNonViewer);
  const shouldCheckAdminOverride = shouldCheckRoles || shouldCheckPermissions || shouldCheckNonViewer;
  const requiredRoles = shouldCheckRoles ? normaliseRoleList(allowedRoles) : [];
  const requiredPermissions = shouldCheckPermissions
    ? normalisePermissionList(allowedPermissions)
    : [];

  const formatAccessLabel = (value) =>
    String(value)
      .replace(/_/g, " ")
      .replace(/\b\w/g, (char) => char.toUpperCase());
  const accessRequirements = [
    requiredRoles.length > 0
      ? `Roles: ${requiredRoles.map(formatAccessLabel).join(", ")}`
      : null,
    requiredPermissions.length > 0
      ? `Permissions: ${requiredPermissions.map(formatAccessLabel).join(", ")}`
      : null,
    shouldCheckNonViewer ? "Role: Non-viewer (any elevated role)" : null,
  ].filter(Boolean);

  if (loading) return <PageLoading className="min-h-[40vh] justify-center" />;
  if (!session) return <Navigate to="/login" replace state={{ from: location }} />;

  if (shouldCheckRoles || shouldCheckPermissions || shouldCheckNonViewer) {
    if (!Array.isArray(roles) || rolesLoading || (shouldCheckAdminOverride && roleCatalogLoading)) {
      return <PageLoading label="Checking access..." className="min-h-[40vh] justify-center" />;
    }

    const hasAdminOverride = userHasAnyPermission(
      session.user,
      ADMIN_OVERRIDE_PERMISSIONS,
      roles,
      roleCatalog,
    );
    if (hasAdminOverride) {
      return children;
    }

    const hasNonViewerRole = roles.some((role) => {
      const normalizedRoleNames = normaliseRoleList(
        role?.roleName || role?.role?.name || role?.name || "",
      );
      if (normalizedRoleNames.length > 0) {
        return normalizedRoleNames.some((name) => name !== "user");
      }
      return false;
    });
    const hasAllowedRole = shouldCheckRoles
      ? userHasAnyRole(session.user, allowedRoles, roles)
      : true;
    const hasAllowedPermission = shouldCheckPermissions
      ? userHasAnyPermission(session.user, allowedPermissions, roles, roleCatalog)
      : true;

    if (
      !hasAllowedRole ||
      !hasAllowedPermission ||
      (shouldCheckNonViewer && !hasNonViewerRole)
    ) {
      return (
        <div className="mx-auto max-w-2xl px-6 py-16 text-center text-ink">
          <p className="text-2xl font-semibold text-ink">Access restricted</p>
          <p className="mt-3 text-sm text-ink-muted">
            You need elevated admin permissions to view this area. Contact operations if you require access.
          </p>
          {accessRequirements.length > 0 ? (
            <div className="mt-4 text-xs text-ink-muted">
              <p className="font-semibold text-ink">Required access levels</p>
              <ul className="mt-2 space-y-1">
                {accessRequirements.map((requirement) => (
                  <li key={requirement}>{requirement}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      );
    }
  }

  return children;
}
