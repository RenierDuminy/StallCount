// Where to send someone after they sign in: the page that sent them to
// /login (ProtectedRoute passes it as `state.from`), or `?next=`.
//
// Email sign-in stays on /login, which navigates there itself. Google sign-in
// leaves the site and comes back to the redirect address (the site root, which
// is on Supabase's allowed list), so the page is also remembered here for a
// short while and LoginReturnRedirect (AppRoutes.jsx) picks it up once the
// session arrives. Only same-site paths are accepted, never a full URL, so a
// crafted link cannot send anyone off-site.

const STORAGE_KEY = "stallcount:login-return";
const MAX_AGE_MS = 30 * 60 * 1000;

/** A same-site path worth returning to, or null. */
export function toSafeReturnPath(value) {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return null;
  if (path === "/" || path.startsWith("/login") || path.startsWith("/auth/")) return null;
  return path;
}

/** The path a `location` object (from React Router) points at. */
export function locationToPath(location) {
  if (!location || typeof location !== "object") return null;
  return toSafeReturnPath(`${location.pathname || ""}${location.search || ""}${location.hash || ""}`);
}

export function rememberLoginReturn(path) {
  const safe = toSafeReturnPath(path);
  try {
    if (safe) {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ path: safe, at: Date.now() }));
    } else {
      window.sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage blocked (private mode): Google sign-in then lands on Home.
  }
}

/** The remembered path, removed as it is read; null when none or too old. */
export function takeLoginReturn() {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(STORAGE_KEY);
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - Number(parsed.at || 0) > MAX_AGE_MS) return null;
    return toSafeReturnPath(parsed.path);
  } catch {
    return null;
  }
}
