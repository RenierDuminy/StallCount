import { Suspense } from "react";
import PageLoading from "./PageLoading";
import { Outlet, Link } from "react-router-dom";
import SiteHeader from "./SiteHeader";
import BackToTop from "./BackToTop";
import AdminErrorBanner from "./AdminErrorBanner";
import { PdfBadge } from "./GuideLink";
import { SilentErrorBoundary } from "./ErrorBoundary";

const routeFallback = <PageLoading className="min-h-[40vh] justify-center" />;

export default function AppLayout() {
  return (
    <div className="sc-page flex min-h-screen flex-col">
      {/* A component whose job is announcing errors must never cause one. */}
      <SilentErrorBoundary name="AdminErrorBanner">
        <AdminErrorBanner />
      </SilentErrorBoundary>
      <SiteHeader />
      <main className="relative flex-1">
        <Suspense fallback={routeFallback}>
          <Outlet />
        </Suspense>
      </main>
      <footer className="border-t border-[var(--sc-border)]/60 bg-[var(--sc-bg-accent)] py-4 text-center text-xs font-semibold uppercase tracking-wide text-[var(--sc-ink-muted)]">
        <a href="/guides/public-guide.pdf" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 align-middle underline underline-offset-2 hover:text-accent">
          <PdfBadge className="h-5!" />
          How to use StallCount
        </a>
        <span aria-hidden="true"> · </span>
        StallCount is a product of RCFD (Pty) Ltd. For more information contact{" "}
        <a href="mailto:rcfdltd@gmail.com" className="underline underline-offset-2 hover:text-accent">rcfdltd@gmail.com</a>
      </footer>
      <BackToTop />
    </div>
  );
}
