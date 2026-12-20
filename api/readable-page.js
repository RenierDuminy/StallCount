import { createClient } from "@supabase/supabase-js";
import { buildReadablePage, renderNotFoundPage } from "./_lib/readablePages.js";

// GET /api/readable-page?type=event|match|team&slug=…|id=…[&section=…]: the
// plain HTML version of a public page, for visitors that do not run
// JavaScript (AI crawlers and browse tools, link previews). vercel.json
// rewrites /events/<slug>[/<section>], /matches/<id> and /teams/<id> here ONLY
// when the User-Agent is one of those; browsers and search engines get the
// app. The pages are built in api/_lib/readablePages.js. Replaces api/og.js
// (title and description only, for previews), 2026-12-20.

const env = globalThis.process?.env || {};
const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;

let client = null;
function getClient() {
  if (!client) {
    client = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { "x-access-level": "user" } },
    });
  }
  return client;
}

export function createReadablePageHandler({ getDb = getClient } = {}) {
  return async function handler(request, response) {
    const query = request.query || {};
    const params = {
      type: String(query.type || ""),
      id: String(query.id || ""),
      slug: String(query.slug || "").toLowerCase(),
      section: String(query.section || "").toLowerCase(),
    };

    let page;
    try {
      if (!supabaseUrl || !anonKey) throw new Error("Supabase is not configured");
      page = await buildReadablePage(getDb(), params);
    } catch (error) {
      // A plain page beats an error; the next request tries again.
      console.error("[readable-page] build failed:", error);
      page = { html: renderNotFoundPage("/"), status: 503, maxAge: 0 };
    }

    response.status(page.status);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    // Found pages may be indexed (by AI search tools; Google never gets them,
    // it is not in the user-agent list). Missing pages may not.
    if (page.status !== 200) response.setHeader("X-Robots-Tag", "noindex");
    // The same address serves the app to browsers: never let a cache hand
    // this page to anyone else.
    response.setHeader("Vary", "User-Agent");
    response.setHeader(
      "Cache-Control",
      page.maxAge > 0 ? `public, s-maxage=${page.maxAge}, stale-while-revalidate=${page.maxAge * 4}` : "no-store",
    );
    response.send(page.html);
  };
}

export default createReadablePageHandler();
