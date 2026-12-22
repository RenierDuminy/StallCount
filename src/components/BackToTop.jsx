import { useEffect, useState } from "react";

// A page counts as long once it is taller than this many screens.
const LONG_PAGE_SCREENS = 2;
// Scrolled further than this (px) before the button appears.
const SHOW_AFTER_PX = 300;

function measure() {
  const viewport = window.innerHeight || 1;
  const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
  return {
    isLong: height > viewport * LONG_PAGE_SCREENS,
    scrolled: window.scrollY > SHOW_AFTER_PX,
  };
}

/**
 * A "back to top" button in the bottom right corner, for any page taller than
 * two screens. It appears once the page has been scrolled a little, and is
 * re-measured as the page grows (lazy sections load in after the first paint).
 * Mounted by AppLayout only, so the scorekeeper consoles, which sit outside
 * the layout, never get it.
 */
export default function BackToTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const { isLong, scrolled } = measure();
      setVisible(isLong && scrolled);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(document.body);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, []);

  if (!visible) return null;

  function handleClick() {
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, left: 0, behavior: reduceMotion ? "auto" : "smooth" });
  }

  return (
    <button type="button" className="sc-back-to-top" onClick={handleClick} aria-label="Back to top" title="Back to top">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}
