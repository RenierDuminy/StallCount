// DEV ONLY: previews the home page's "Live now" section with several matches
// live at once. Open the dev server's home page with ?simulateLive=<event slug>
// (e.g. ?simulateLive=mixed-nationals-2026). It reads the event's first round
// of matches (every match sharing the earliest start time), pretends they are
// live with made-up scores and logged start times, and writes nothing.
// HomePage only calls it when import.meta.env.DEV is true.
import { useEffect, useState } from "react";
import { supabase } from "../../services/supabaseClient";
import { getMatchesByEvent } from "../../services/matchService";

export const SIMULATE_LIVE_PARAM = "simulateLive";

export function readSimulateLiveSlug() {
  if (!import.meta.env.DEV || typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(SIMULATE_LIVE_PARAM) || null;
}

function randomInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export async function buildSimulatedLiveMatches(slug) {
  const { data: event, error } = await supabase
    .from("events")
    .select("id, name")
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw error;
  if (!event) throw new Error(`No event with slug "${slug}".`);

  const matches = await getMatchesByEvent(event.id, null);
  const dated = matches.filter((match) => match?.start_time && match.team_a && match.team_b);
  if (!dated.length) return [];
  const firstStart = Math.min(...dated.map((match) => new Date(match.start_time).getTime()));
  // &live=<n> sets only the first n matches of the round live; the rest of the
  // event stays as scheduled, so the cards beside the lead card can be seen.
  const liveCount = Number(new URLSearchParams(window.location.search).get("live")) || Infinity;
  const firstRound = dated
    .filter((match) => new Date(match.start_time).getTime() === firstStart)
    .slice(0, liveCount);
  const liveIds = new Set(firstRound.map((match) => match.id));
  const later = dated.filter((match) => !liveIds.has(match.id) && match.status === "scheduled");

  // Logged start: 20 to 55 minutes ago, different on each field, so the
  // ranking has something to sort. Scores grow with how long ago that was.
  const now = Date.now();
  // One match, picked at random, gets a stream link, to show that a streamed
  // match leads the section.
  const streamedIndex = randomInt(0, firstRound.length - 1);
  const live = firstRound.map((match, index) => {
    const loggedStart = now - randomInt(20, 55) * 60 * 1000;
    const minutesPlayed = (now - loggedStart) / 60000;
    const points = Math.max(1, Math.round(minutesPlayed / 4.5) + randomInt(-2, 2));
    const scoreA = randomInt(0, points);
    return {
      ...match,
      status: "live",
      score_a: scoreA,
      score_b: points - scoreA,
      match_started_at: new Date(loggedStart).toISOString(),
      ...(index === streamedIndex
        ? { media_url: "https://www.youtube.com/", media_provider: "youtube", has_media: true }
        : {}),
    };
  });
  return [...live, ...later];
}

// &cycle=1: every 2 seconds the count of live first-round matches goes up by
// one (in order) to all of them, then down by one (a random match leaves) to
// none, and repeats. Only for watching the layout react.
export function useSimulationCycle(matches) {
  const enabled =
    import.meta.env.DEV &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("cycle") === "1";
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => setTick((value) => value + 1), 2000);
    return () => clearInterval(timer);
  }, [enabled]);

  if (!enabled || !matches) return matches;
  const roundIds = matches.filter((match) => match.status === "live").map((match) => match.id);
  const total = roundIds.length;
  if (!total) return matches;

  const step = tick % (2 * total);
  let liveIds;
  if (step <= total) {
    liveIds = roundIds.slice(0, step);
  } else {
    // Leave in a random order, fixed for each way down (seeded by the cycle).
    let seed = Math.floor(tick / (2 * total)) + 1;
    const random = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    const order = [...roundIds].sort(() => random() - 0.5);
    liveIds = order.slice(step - total);
  }

  const live = new Set(liveIds);
  return matches.map((match) =>
    roundIds.includes(match.id) && !live.has(match.id)
      ? { ...match, status: "scheduled", score_a: null, score_b: null, match_started_at: null }
      : match,
  );
}
