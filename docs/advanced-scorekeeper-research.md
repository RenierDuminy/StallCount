# Advanced scorekeeper: comparison of existing services

Research for `TODO.md` §33 (pass-by-pass tracking with field position), 26 December 2026.
The aim it is judged against: **one trained person, doing nothing else, records the whole
match live, on a phone or more comfortably on a tablet.**

How far to trust each entry:

- **Code**: read in the service's own source code or data documentation.
- **Guide**: the maker's own help pages describe it. Not tried out.
- **Listing**: store page or marketing text only.
- **Extract**: search results only; the site could not be read.

None of the apps has been used hands-on yet.

## 1. In short

1. **The closest matches to our aim are Swilly, U-Stat's position design, UltiAnalytics'
   field mode and Statto.** All four put one person on one team's passes with a position.
2. **All four record names for one team only.** UltiAnalytics also records the opponent's
   path, as positions without names. U-Stat can name both teams' passes, but without
   positions. No service was found that promises one person naming every
   pass of both teams, with positions, live.
3. **Two taps per pass is the standard**: one for the player, one for the spot. The thrower
   is never asked, because it is always the last receiver.
4. **The order matters.** Spot first, then player (U-Stat's design, UltiAnalytics, UltiStackr)
   captures the moment and place while they happen. Player first, then spot is Swilly's way.
5. **Swilly advises against phones** for this job. A phone is possible for us, but it is the
   hard case and must drive the design.

## 2. Services with pass-by-pass and position

| | Swilly | U-Stat (design) | UltiAnalytics field mode | Statto | UltiStackr Spatial | Data Disc | UFA league app |
|---|---|---|---|---|---|---|---|
| State | live, 2026 | designed, not built | in the code; app last updated 2018 | live since 2016 | beta | live, 2026 | in use |
| Named passes for | one team | one team | one team | one team | one team | one team, as far as seen | one team per recording |
| Opponent's passes | not seen | deliberately not | position only, no names | not seen | "opponent completions" | not seen | no |
| Tap order | player, then zone | spot, then player | spot, then player + catch / drop / goal | tap on the pitch | spot, event, result, player | not seen | not public |
| Taps per pass | 2 | 2 | 2 | not stated | about 4 | not stated | not public |
| Precision | 21 zones (7 x 3) | exact spot | exact spot | exact spot | field spot | field spot | x, y of throw and catch |
| Goal | catch in end zone, automatic | tap in end zone, then scorer | goal button, allowed only near the end zone | not stated | a result to pick | not stated | own event |
| Out of bounds | throwaway, then landing spot (can skip) | one tap on a strip round the field | one tap outside the field | not stated | a result to pick | not stated | landing spot |
| Changing ends | "Flip field" by hand | worked out by itself | "Reorient" if the operator changes side | not stated | starting end set | not stated | not public |
| Device | tablet, landscape | phone first | phone and tablet | iPhone, iPad | web | web | iPad, paid statistician |
| Works offline | yes, whole game | yes | yes | data kept on device | not stated | yes | not known |
| Price | free; $49 a team a year for positions | free | free | Ultiworld subscription for new users | beta | not stated | internal |
| Basis | guide | code + design note | code | listing + a rival's comparison | guide | listing | API docs + job advert |

## 3. Services with passes but no position

| Service | How | Worth noting | Basis |
|---|---|---|---|
| U-Stat today | tap the receiver; swipe up = goal, down = drop or throwaway; buttons do the same | only the seven on the field are shown, plus "Unknown"; one team, both teams, or scrimmage; voice by jersey number | code |
| Statimate | three levels; every pass, then throw and catch types; optional field taps; voice | tells teams to film and log afterwards; log beside a YouTube video | guide |
| Ultimate Tracker | Simple mode = possession changes, Expert = every pass | undo the last event or the whole point | listing |
| PenUltimate | one thumb; tap a player, then an action | "Tap the right player" repairs the last entry instead of adding one | code (on-screen text) |
| VoxStat | the operator talks, software writes the events | eyes stay on the field; paid; accuracy not verified | listing |
| FlowState, StackUp, DiscStats, UltiGoaltiStats | one-tap logging | DiscStats has positions in its paid tier; FlowState advertises a field map | listing |
| tjsprang/frisbee-stats | pulls, pickups, completions, turnovers, undo | web and Supabase, like us; UltiAnalytics' formulas | readme |
| Connor-Guy/UltiStats | tap holder, tap catcher | same stack as ours (React 19, Supabase); no offline yet | readme |

## 4. Services without passes

| Service | What it does | Basis |
|---|---|---|
| India Ultimate Hub | both teams' lines of 7, then score, drop, throwaway, block; also a lighter scores and blocks mode | code |
| UFT | points, assists, blocks, substitutions; score, ratio and possession derived; full offline recovery | listing |
| UltiScore | tournaments, live score, scorer and assist, breaks, spirit | extract |
| Ultiorganizer app (community) | WFDF timing and scoresheet: assist, then scorer | readme |
| Seven On, StallParty | line calling, playing time, ratio | listing |
| Monkey Statistics | lines, pulls, calls, turnovers, strategy per point | readme |
| Ultima, Scorely, The Ultmt App, Ultimate Broadcast | tournament, score or broadcast tools | listing |
| Leaguevine | early real-time phone stats; site dates from 2010 | listing |
| Push Pass | UK video, events and coaching; no tracker found | extract |

**From video instead of live:** UFStats analyses uploaded footage overnight and asks the user to
confirm uncertain events. ccheever/frisbee-tracker is an open-source experiment. Neither replaces
a live operator, but video is a good way to check ours.

## 5. What gets recorded

| Data | Swilly | U-Stat | UltiAnalytics | UltiStackr | UFA | Hub | StallCount today |
|---|---|---|---|---|---|---|---|
| Line per point | yes | yes | yes | yes | yes | yes | **no** |
| Substitution reason | injury / wrong player | injury / correction | injury / other | quick sub | injury line | no | **no** |
| Every pass | yes | yes | yes | yes | yes | no | **no** |
| Drop apart from throwaway | yes | yes | yes | yes | yes | yes | **no** |
| Stall | yes | yes | yes | yes | yes | no | **no** |
| Forced turnover without a block | yes | yes ("pressure") | no | yes | no | no | **no** |
| Shared fault (50–50) | no | yes | no | no | no | no | **no** |
| Block type | 6 types | no | no | catch block | no | no | **no** |
| Pull | hang time, distance, out | in / out / roller / dropped, hang time | in / out, hang time, spots | hang time, distance, result | spot, hang time, out | no | **no** |
| Throw type | worked out from zones | huck, reset by hand | no | dump / pass / huck | huck worked out (40+ yards) | no | **no** |
| Timeouts, stoppages, caps, clock | partly | yes | partly | yes | yes | halves only | **yes** |

StallCount already leads on the last row, on live following, offline scoring and tournament
links. What it lacks is everything above it.

## 6. Can one person keep up?

- A study of 14 professional matches (2017) counted about **262 completed passes per team per
  match** and 5.5 per possession. Both teams: about 520 passes, so **over 1,000 taps** at two
  per pass, before turnovers, pulls and lines. Our matches may be shorter; count one.
- U-Stat's author puts passes at about one every 5 s, with bursts every 1–2 s. **The average is
  manageable; the bursts are the problem.** Design for the bursts.
- Football gives the best comparison. Opta is reported to use trained staff, one per team plus a
  checker, for 1,600 to 2,000 events a match, so 800 to 1,000 each. One person on both ultimate
  teams handles a similar or smaller number. Opta's trained operators also agree closely with
  each other (kappa 0.92 and 0.94 in a published study).
- **Conclusion (our estimate, not proven):** both teams by one trained person is plausible, but
  no service was found doing it with positions (U-Stat has a both-teams mode without them). It needs faster entry than theirs and a way to catch up after
  a burst. Statto's maker calls it too frantic; that was said about ordinary volunteers.
- The Wind Chill (UFA) job advert describes a **paid statistician, 2–3 hours a match, on an
  iPad**: the same role as ours, for one team.

## 7. Ways to enter a pass

| Method | Taps | For | Against |
|---|---|---|---|
| A. Spot, then player | 2 | time and place caught at once; the name may lag | the player buttons must not hide the field |
| B. Player, then spot | 2 | feels natural; Swilly uses it | in a burst the spot is late and guessed |
| C. Drag the player to the spot | 1 movement | one action | slow over distance; the finger hides the field |
| D. **Spots first, names catch up** | 2, not tied together | bursts can be tapped as spots only, then named in order | the operator must remember the names |
| E. Spot by tap, name by voice | 1 + speech | eyes stay on the field | wind, noise, similar names; numbers work better; speech recognition may need a connection |

**D is A with a queue**, and none of the services read here describes one. It is the most
promising answer to bursts, so prototype A and D together, then C, then E as an extra.

## 8. Phone and tablet

WFDF field: 100 x 37 m, with 18 m end zones. A fingertip covers about 44 px on screen. Drawn to
scale along the length of the screen:

| Screen | Field length | One fingertip covers |
|---|---|---|
| Phone upright | about 500 px | about 9 m |
| Phone sideways | about 800 px | about 5.5 m |
| Tablet sideways | about 1,180 px | about 4 m |

- **Phone sideways is the sensible phone layout**, but the field then takes about 300 of the
  roughly 360 px of height, so buttons must sit over it or beside a slightly shortened field.
- Show only the seven players of the team with the disc (the defenders after "Block"), swapping
  by itself at a turnover: seven large buttons, never fourteen.
- **Store the exact spot, but report it as approximate**: zones on a phone, distances with care.
- Buttons keep fixed places for the whole point. A trained operator learns positions, not names.
- Our own `events.rules` may need a field size: indoor, beach and small fields differ.

## 9. What to take, and from whom

| Idea | From |
|---|---|
| Holder known, so a pass is one player and one spot | all of them |
| Catch in the end zone = goal; tap outside the field = throwaway | U-Stat design, Swilly, UltiAnalytics |
| Near the goal line, allow both catch and goal, and move the spot to match the choice | UltiAnalytics |
| Attacking direction worked out from points and halftime | U-Stat design |
| The event's time is the first tap, not the last | U-Stat design |
| "Unknown" player and a missing spot are both valid | U-Stat, Statimate's advice: a blank beats a guess |
| Drag the last two markers to correct them | UltiAnalytics |
| Repair the last entry instead of undoing it | PenUltimate, U-Stat |
| "Wrong player" and "Injury" as separate substitutions | Swilly |
| Last line carried over; saved lines; "who is here today" | Swilly, UltiStackr, U-Stat |
| High-contrast sunlight view | Swilly |
| Score, touches and percentages always worked out, never stored | U-Stat, UltiAnalytics, ours already |

**Avoid:** flipping the field by hand (easily forgotten, and it spoils all later positions), four
taps per pass, pop-ups that cover the field or need closing, confirmation questions during play,
buttons that move.

**Licences:** U-Stat and UltiAnalytics are MIT, so code may be reused with credit. The Hub is
AGPL: ideas only. Check any other repository before copying from it. U-Stat is React Native, so
its rules and event model carry over to us better than its screens.

## 10. Training the operator

- One fixed vocabulary with a picture for each call: drop or throwaway, block or forced turnover.
- **Practice mode**: a recorded match with a checked answer sheet. The operator logs it and sees
  passes missed, wrong names and distance from the right spot.
- A pass mark before working a real match, for example 95% of passes and all scores. (Our
  suggestion; no standard was found.)
- Shortcuts may be hidden, because a trained person will learn them. Ordinary users never see
  this screen.

## 11. Still to find out

- Use Swilly, U-Stat, Statto and Data Disc's demo on the same recorded match and note where each
  falls behind. This is the largest gap in this comparison.
- Count passes, turnovers and the gaps between passes in one of our own recorded matches.
- UltiScore, Statto's own step-by-step entry and the UFA app could not be read.

## Sources

- Swilly: swilly.team, swilly.team/help/logging-a-game, /edit-and-undo, /quick-start, /tablet-and-offline
- U-Stat: local copy `Documents/Frisbee/U-Stat-main` (`docs/features/advanced-tracking/`,
  `docs/future-features/advanced-location-tracking.md`, `lib/advancedTracking/types.ts`), u-stat.app
- UltiAnalytics: github.com/ultianalytics/UltimateIPhone (`Event.h`, `GamePositionalViewController.m`,
  `GameRecordingFieldView.m`), ultianalytics.com/calcs.html
- Statto: statto.app, App Store; terms from statimate.app/statimate-vs-statto (a competitor)
- UltiStackr: docs.ultistackr.com/game-day/game-logging, /lineup-management, /game-reports
- Data Disc: shownspace-data-disc.onrender.com
- UFA: docs.ufastats.com; watchufa.com/windchill/jobs/stats
- Statimate: statimate.app/faq, /how-to-keep-stats-in-ultimate-frisbee, /ultimate-frisbee-stats-app
- Hub: github.com/india-ultimate/hub
- Others: penultimateapp.com, vox-stat.com, thestackup.app, flowstateultimate.com/stats, ufstats.tech,
  sevenon.app, stall.party, ultima-app.com, ultimate-broadcast.org, leaguevine.com, Google Play
  (`com.ultimatetracker.app`, `com.uftapp.app`), App Store (DiscStats, UltiGoaltiStats)
- Code: github.com/tjsprang/frisbee-stats, Connor-Guy/UltiStats, alachambre/ultimate-frisbee-stats,
  ktolonen/ultiorganizer-app, ccheever/frisbee-tracker
- Pass counts: Lam et al. 2021, doi 10.3389/fpsyg.2021.664511 (abstract)
- Football: Liu et al. 2013, doi 10.1080/24748668.2013.11868690 (abstract); Opta staffing from press articles
- Index of services: someflow.substack.com/p/the-frisbee-internet
