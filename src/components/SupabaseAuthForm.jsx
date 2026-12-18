import { useId, useState } from "react";
import { supabase } from "../services/supabaseClient";
import { Field, Input, Panel } from "./ui/primitives";

// Replaces @supabase/auth-ui-react, which is deprecated and pinned to React 18.
// Covers what the old <Auth> element provided here: email/password sign-in,
// sign-up, Google OAuth, and password reset. Session state is not tracked
// locally -- AuthProvider's onAuthStateChange listener picks it up and
// LoginPage redirects once a session exists.

const MODES = {
  signIn: {
    submitLabel: "Sign in",
    pendingLabel: "Signing in...",
    alt: "Don't have an account? Sign up",
    altMode: "signUp",
  },
  signUp: {
    submitLabel: "Create account",
    pendingLabel: "Creating account...",
    alt: "Already have an account? Sign in",
    altMode: "signIn",
  },
  reset: {
    submitLabel: "Send reset link",
    pendingLabel: "Sending...",
    alt: "Back to sign in",
    altMode: "signIn",
  },
};

// Which method signed this device in last. Stored on the device only, so it
// says nothing about any account to anyone else. It puts the likely method
// first, so most people never meet the "wrong method" failure at all.
const LAST_METHOD_KEY = "stallcount:last-sign-in-method";

function readLastMethod() {
  try {
    const value = window.localStorage.getItem(LAST_METHOD_KEY);
    return value === "google" || value === "password" ? value : null;
  } catch {
    return null;
  }
}

function rememberMethod(method) {
  try {
    window.localStorage.setItem(LAST_METHOD_KEY, method);
  } catch {
    // Storage blocked: the page just opens in its default order.
  }
}

export default function SupabaseAuthForm({ redirectTo }) {
  const [lastMethod] = useState(readLastMethod);
  // True after a failed sign-in or a sign-up for an email already registered:
  // the account may have been made with Google, so offer it under the error.
  const [offerGoogle, setOfferGoogle] = useState(false);
  const [mode, setMode] = useState("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const emailId = useId();
  const passwordId = useId();

  const config = MODES[mode];

  function switchMode(nextMode) {
    setMode(nextMode);
    setOfferGoogle(false);
    setError(null);
    setNotice(null);
    setPassword("");
  }

  async function handleSubmit(submitEvent) {
    submitEvent.preventDefault();
    if (pending) return;

    setPending(true);
    setError(null);
    setNotice(null);
    setOfferGoogle(false);

    try {
      if (mode === "reset") {
        // The reset email links to /auth/confirm (see the email template), which
        // asks for the new password. Without that page the link only signed
        // the person in, so the password was never actually changed.
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/auth/confirm`,
        });
        if (resetError) throw resetError;
        setNotice("Check your inbox for a password reset link.");
      } else if (mode === "signUp") {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: redirectTo },
        });
        if (signUpError) throw signUpError;
        // An email that is already registered (for example through Google)
        // comes back as a user with no identities and no email is sent, so
        // nothing would happen on screen unless we say so.
        if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          setError("An account with this email already exists.");
          setOfferGoogle(true);
          return;
        }
        // With email confirmation enabled Supabase returns a user but no
        // session; nothing will happen on screen unless we say so.
        if (!data?.session) {
          setNotice("Account created. Check your inbox to confirm your email.");
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError) {
          // Supabase gives the same answer for a wrong password, an unknown
          // email and a Google-only account, so offer Google for all three.
          setOfferGoogle(true);
          throw signInError;
        }
        rememberMethod("password");
        // No other success branch: AuthProvider observes the new session.
      }
    } catch (submitError) {
      setError(submitError?.message || "Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  async function handleGoogle() {
    if (pending) return;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      rememberMethod("google");
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo },
      });
      if (oauthError) throw oauthError;
      // On success the browser navigates away to Google.
    } catch (oauthError) {
      setError(oauthError?.message || "Could not start Google sign-in.");
      setPending(false);
    }
  }

  // Email and password first on a device that last used it; otherwise Google.
  const passwordFirst = lastMethod === "password";

  return (
    <div className="flex flex-col gap-4">
      <button
        type="button"
        onClick={handleGoogle}
        disabled={pending}
        className={`sc-button is-google w-full justify-center disabled:cursor-not-allowed ${passwordFirst ? "order-3" : ""}`}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
          <path
            fill="#4285F4"
            d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84c-.21 1.13-.84 2.08-1.8 2.72v2.26h2.9c1.7-1.57 2.7-3.87 2.7-6.62z"
          />
          <path
            fill="#34A853"
            d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.84.86-3.06.86-2.35 0-4.34-1.59-5.05-3.72H.96v2.33A9 9 0 0 0 9 18z"
          />
          <path
            fill="#FBBC05"
            d="M3.95 10.7A5.4 5.4 0 0 1 3.67 9c0-.59.1-1.17.28-1.7V4.97H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.03l2.99-2.33z"
          />
          <path
            fill="#EA4335"
            d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.97l2.99 2.33C4.66 5.17 6.65 3.58 9 3.58z"
          />
        </svg>
        Continue with Google
      </button>
      {lastMethod === "google" && mode === "signIn" ? (
        <p className={`-mt-2 text-center text-xs text-ink-muted ${passwordFirst ? "order-3" : ""}`}>
          You signed in with Google last time.
        </p>
      ) : null}

      <div
        className={`flex items-center gap-3 text-xs uppercase tracking-wide text-ink-muted ${passwordFirst ? "order-2" : ""}`}
      >
        <span className="h-px flex-1 bg-[var(--sc-border)]" />
        or
        <span className="h-px flex-1 bg-[var(--sc-border)]" />
      </div>

      <form className={`flex flex-col gap-4 ${passwordFirst ? "order-1" : ""}`} onSubmit={handleSubmit}>
        <Field label="Email" htmlFor={emailId}>
          <Input
            id={emailId}
            type="email"
            value={email}
            autoComplete="email"
            required
            onChange={(changeEvent) => setEmail(changeEvent.target.value)}
          />
        </Field>

        {mode !== "reset" ? (
          <Field
            label="Password"
            htmlFor={passwordId}
            action={
              mode === "signIn" ? (
                <button
                  type="button"
                  className="underline"
                  onClick={() => switchMode("reset")}
                >
                  Forgot password?
                </button>
              ) : null
            }
          >
            <Input
              id={passwordId}
              type="password"
              value={password}
              autoComplete={mode === "signUp" ? "new-password" : "current-password"}
              required
              minLength={mode === "signUp" ? 8 : undefined}
              onChange={(changeEvent) => setPassword(changeEvent.target.value)}
            />
          </Field>
        ) : null}

        {error ? (
          <Panel variant="light" className="p-3 text-sm text-[var(--sc-live-ink)]" role="alert">
            {error}
            {offerGoogle ? (
              <span className="mt-2 block">
                Signed up with Google?{" "}
                <button type="button" className="underline" onClick={handleGoogle} disabled={pending}>
                  Continue with Google
                </button>
                {mode === "signUp" ? " or use Forgot password on the sign-in page." : "."}
              </span>
            ) : null}
          </Panel>
        ) : null}

        {notice ? (
          <Panel variant="light" className="p-3 text-sm" role="status">
            {notice}
          </Panel>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="sc-button is-dark w-full justify-center disabled:cursor-not-allowed"
        >
          {pending ? config.pendingLabel : config.submitLabel}
        </button>
      </form>

      <button
        type="button"
        className={`text-sm underline text-ink-muted ${passwordFirst ? "order-4" : ""}`}
        onClick={() => switchMode(config.altMode)}
      >
        {config.alt}
      </button>
    </div>
  );
}
