/**
 * A link to a user guide PDF in public/guides (copied from docs/manual, where
 * the LaTeX sources live; rebuild there and copy again to update).
 */
const GUIDES = {
  captain: { href: "/guides/captain-guide.pdf", label: "Captain guide" },
  tournamentDirector: { href: "/guides/tournament-director-guide.pdf", label: "Tournament director guide" },
  public: { href: "/guides/public-guide.pdf", label: "How to use StallCount" },
  manual: { href: "/guides/stallcount-manual.pdf", label: "Full StallCount manual" },
};

/**
 * A PDF file icon: a red page with a folded corner and "PDF" written on it.
 * Sized by height; className may override it (e.g. "h-5!").
 */
export function PdfBadge({ className = "" }) {
  return (
    <svg viewBox="0 0 20 24" className={`h-6 w-auto shrink-0 ${className}`} aria-hidden="true">
      <path d="M2 0h11l7 7v15a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2Z" fill="var(--sc-pdf-red)" />
      <path d="M13 0v5a2 2 0 0 0 2 2h5Z" fill="var(--sc-pdf-fold)" />
      <text x="10" y="18.5" textAnchor="middle" fontSize="6.5" fontWeight="800" fontFamily="system-ui, sans-serif" fill="white" letterSpacing="0.2">PDF</text>
    </svg>
  );
}

// The global unlayered `a { color }` rule beats Tailwind utilities, hence "!".
const TONES = {
  dark: "text-ink! hover:text-accent!",
  light: "text-light-ink! hover:text-light-primary!",
};

/** tone: "dark" on the dark pages, "light" on light ones (e.g. the TD page). */
export default function GuideLink({ guide, tone = "dark", className = "" }) {
  const { href, label } = GUIDES[guide];
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={`inline-flex items-center gap-2 text-sm font-semibold underline-offset-2 hover:underline ${TONES[tone] || TONES.dark} ${className}`}
    >
      <PdfBadge />
      {label}
    </a>
  );
}
