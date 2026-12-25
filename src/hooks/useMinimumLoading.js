import { useEffect, useRef, useState } from "react";

// Timing of the page loading animation (PageLoading). The show delay is set in
// pageLoading.css (.sc-load), so keep LOADER_SHOW_DELAY_MS in step with it.
export const LOADER_SHOW_DELAY_MS = 750;
const MIN_VISIBLE_MS = 500; // includes the fade-out
const FADE_OUT_MS = 200; // .sc-load.is-leaving in pageLoading.css

// Keeps a page's loading state on long enough that the loader never flickers:
// a load that ends within the show delay hides it at once (it was never seen);
// once it has appeared, it stays for at least MIN_VISIBLE_MS, ending with a
// short fade-out. So a page is held back at most 0.5 s past its data.
//
//   const loader = useMinimumLoading(loading);
//   loader.active ? <PageLoading leaving={loader.leaving} /> : <Content />
export function useMinimumLoading(loading) {
  // idle: not on screen · shown: past the show delay · leaving: fading out
  const [phase, setPhase] = useState("idle");
  const shownAtRef = useRef(0);

  // The moment the loader becomes visible (the CSS delay, started at mount).
  useEffect(() => {
    if (!loading) return undefined;
    const timer = setTimeout(() => {
      shownAtRef.current = Date.now();
      setPhase("shown");
    }, LOADER_SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading]);

  // Loading over while visible: hold for the rest of the minimum, then fade.
  useEffect(() => {
    if (loading || phase !== "shown") return undefined;
    const shownFor = Date.now() - shownAtRef.current;
    const timer = setTimeout(() => setPhase("leaving"), Math.max(0, MIN_VISIBLE_MS - FADE_OUT_MS - shownFor));
    return () => clearTimeout(timer);
  }, [loading, phase]);

  useEffect(() => {
    if (loading || phase !== "leaving") return undefined;
    const timer = setTimeout(() => setPhase("idle"), FADE_OUT_MS);
    return () => clearTimeout(timer);
  }, [loading, phase]);

  return { active: loading || phase !== "idle", leaving: !loading && phase === "leaving" };
}
