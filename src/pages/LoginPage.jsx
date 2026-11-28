import { useEffect } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import SupabaseAuthForm from "../components/SupabaseAuthForm";
import { Card, Chip, SectionShell, SectionHeader } from "../components/ui/primitives";
import { locationToPath, rememberLoginReturn, takeLoginReturn, toSafeReturnPath } from "../utils/loginReturn";

export default function LoginPage() {
  const { session, loading } = useAuth();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  // The page that sent the visitor here (ProtectedRoute's state.from, or
  // ?next=), so signing in returns them to it rather than to Home.
  const returnTo = locationToPath(location.state?.from) || toSafeReturnPath(searchParams.get("next"));
  // Remembered for Google sign-in, which comes back to the site root.
  useEffect(() => {
    if (!session) rememberLoginReturn(returnTo);
  }, [returnTo, session]);
  const envRedirectTo = import.meta.env.VITE_SUPABASE_REDIRECT_URL?.trim();
  const authRedirectTo = (() => {
    if (typeof window === "undefined") return envRedirectTo;
    const { origin, hostname } = window.location;
    const isLocalhost =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "0.0.0.0" ||
      hostname.endsWith(".local");
    if (isLocalhost) return `${origin}/`;
    return envRedirectTo || `${origin}/`;
  })();

  if (!loading && session) {
    // Signed in here (email): go back now, and drop the remembered copy.
    const remembered = takeLoginReturn();
    return <Navigate to={returnTo || remembered || "/"} replace />;
  }

  return (
    <div className="min-h-screen bg-light-page text-[var(--sc-surface-light-ink)]">
      <SectionShell className="flex min-h-screen items-center justify-center py-12">
        <div className="w-full max-w-xl">
          <Card variant="light" className="space-y-6 p-8 shadow-xl shadow-[rgba(15,31,25,0.08)]">
            <SectionHeader
              title="Sign in to continue"
              description="Use your verified StallCount or Google credentials."
              eyebrowVariant="tag"
            />
            <SupabaseAuthForm redirectTo={authRedirectTo} />
            <Chip variant="ghost" className="text-xs text-[var(--sc-surface-light-ink)] opacity-80">
              By signing in you accept StallCount policies.
            </Chip>
          </Card>
        </div>
      </SectionShell>
    </div>
  );
}
