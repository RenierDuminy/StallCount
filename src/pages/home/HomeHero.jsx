import { Link } from "react-router-dom";

/**
 * The top of the home page: a status line (an event live now, or the next one
 * coming up), then either the introduction with its two actions for a visitor,
 * or a short greeting for someone signed in. While the session is still being
 * checked the heading area keeps its height, so nothing jumps when it fills in.
 */
export function HomeHero({ authLoading, isLoggedIn, firstName, badge, onFindEvent }) {
  return (
    <section className="home-hero" aria-labelledby="home-title">
      {badge ? (
        <div className="home-hero__badge-row">
          <Link to={badge.to} className={`home-hero__badge${badge.live ? " is-live" : ""}`}>
            {badge.live ? <span className="home-live-dot" aria-hidden="true" /> : null}
            <span className="home-hero__badge-text">{badge.text}</span>
          </Link>
        </div>
      ) : null}

      {authLoading ? (
        <h1 id="home-title" className="home-hero__title is-pending">
          <span className="sr-only">StallCount – ultimate frisbee scores and fixtures</span>
        </h1>
      ) : isLoggedIn ? (
        <>
          <h1 id="home-title" className="home-hero__greeting">
            {firstName ? (
              <>
                Hey <span className="home-hero__accent">{firstName}</span>!
              </>
            ) : (
              "Welcome back!"
            )}
          </h1>
          <p className="home-hero__lead">Fixtures, live scores and results from across South African ultimate.</p>
        </>
      ) : (
        <>
          <h1 id="home-title" className="home-hero__title">
            Welcome to <br className="home-hero__break" />
            <span className="home-hero__accent">South African ultimate</span>
          </h1>
          <p className="home-hero__lead">Leagues, tournaments, fixtures, live scores and stats.</p>
          <div className="home-hero__actions">
            <a href="#home-events" className="sc-button" onClick={onFindEvent}>
              Find an event
            </a>
            <Link to="/login" className="sc-button is-ghost">
              Log in to follow a team
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
