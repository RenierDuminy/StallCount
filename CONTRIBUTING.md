# Contributing to StallCount

StallCount is a free, open-source community project for running and following ultimate frisbee leagues and tournaments. Ideas, bug reports and code are all welcome.

## How work flows

1. **Start a discussion.** Feature requests, bug reports and questions live in [GitHub Discussions](https://github.com/RenierDuminy/StallCount/discussions), not issues. Pick the matching category:
   - **Feature Requests**: an idea for something new or a change to how something works
   - **Bug Reports**: something that is broken
   - **Q&A**: how to use or set up StallCount
   - **Show and tell**: events, overlays or integrations you built with StallCount
   - **General**: anything else
   - **Announcements**: releases and news (maintainers only)
2. **Agree on the approach.** Others vote and comment. A maintainer marks the idea as accepted before larger work starts, so nobody builds something that will not be merged.
3. **Open a pull request** that links the discussion (the pull request template asks for it). Small fixes such as typos may skip step 1.

## Running it locally

```bash
npm install
npm run dev
```

Before the last step, copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. [docs/APP_EXPLANATION.txt](docs/APP_EXPLANATION.txt) explains how the code fits together. Before opening a pull request, run `npm run lint` and `npm run build`, and try your change in the running app; there are no automated tests.

## Ground rules

- **The scorekeeper console comes first.** Everything else is built on what it records, so changes to `src/pages/scorekeeper/` or the services it calls must be proven in the running app, not inferred from a passing build.
- Keep pull requests focused: change only what the discussion agreed.
- User-facing text uses UK English (colour, cancelled, initialised).
- Colours come from the tokens in `src/theme.css`, never hex values in a component (the linter checks this).
- When a change alters what people see or do, say so in the pull request, so that the guides in `public/guides/` can be updated.
- Made-up people in examples are obviously made up (John Doe, Jane Doe, `example.com`).
- Never commit secrets, real players' personal details or `.sql` files.

## Licence

Code contributions are under the repository's Apache 2.0 licence. Data from the public API is CC BY 4.0.
