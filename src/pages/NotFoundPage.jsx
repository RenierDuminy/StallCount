// Any address no route matches. Before 2026-11-28 there was no catch-all, so a
// mistyped or stale link rendered an empty page with no header.
import { Link } from "react-router-dom";
import { Card, SectionShell } from "../components/ui/primitives";
import { usePageMeta, withSiteName } from "../utils/pageMeta";

export default function NotFoundPage() {
  usePageMeta({ title: withSiteName("Page not found") });
  return (
    <SectionShell as="main" className="py-6">
      <Card className="mx-auto max-w-xl space-y-3 p-5 text-center">
        <h1 className="text-xl font-semibold text-ink">Page not found</h1>
        <p className="text-sm text-ink-muted">
          This address does not lead anywhere. The link may be mistyped, or the page may have moved.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/" className="sc-button">
            Home
          </Link>
          <Link to="/events" className="sc-button is-ghost">
            Browse events
          </Link>
        </div>
      </Card>
    </SectionShell>
  );
}
