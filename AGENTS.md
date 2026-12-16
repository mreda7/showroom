# ShowroomFlash

Web application for car dealers, with a French user interface. Stack: React, Vite, TypeScript,
Tailwind CSS and Shadcn UI; Supabase (auth, PostgreSQL, storage); Vercel and Sentry. Preview and
production are separate: [docs/environments.md](docs/environments.md). Edge Functions live in
`supabase/functions/`; `linear-to-factory` is the relay of the software factory, and `garage-logo`
stores the logo of a garage in the private bucket `garage-logos` (read it through a signed URL).

Agentic workflow: [agentic-engineering-standards](https://github.com/mreda7/agentic-engineering-standards)
(skills `spec`, `discovery`, `plan-prd`; the software factory runs the tickets in GitHub Actions).
Machine settings: `agentic.config.json`.

## Map

| Path                  | What                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------- |
| `src/`                | The application. `@/` is an alias of this directory.                                   |
| `src/routes.tsx`      | Every route: it needs a session, unless `handle: PUBLIC`. Pages are in `src/pages/`.   |
| `src/index.css`       | Design tokens: colors, fonts, radii. The only file with raw colors in `src/`.          |
| `src/components/ui/`  | Shadcn output. Add one with `pnpm dlx shadcn@latest add`, then format it.              |
| `src/legal/`          | Texts of the legal pages, hidden while `publisher.ts` is empty. Update with data uses. |
| `src/test/`           | Test setup. Unit tests live next to the code (`*.test.tsx`).                           |
| `src/lib/supabase.ts` | Browser Supabase client.                                                               |
| `src/lib/account.ts`  | Calls to the auth server (Google: `google.ts`). Never reveals if an account exists.    |
| `src/lib/monitoring/` | Error reports and traces. `envelope.ts` lists every field that may leave the browser.  |
| `supabase/`           | Local stack config, `migrations/`, email `templates/`, Edge `functions/`.              |
| `tests/integration/`  | Row level security (RLS) harness in `support/`, and the guard on every table.          |
| `e2e/`                | Playwright tests, on the production build. `acceptance/` is locked.                    |
| `tooling/`            | Build checks: allow-list of the `VITE_*` variables, and hosts of each environment.     |
| `vercel.json`         | Build, fallback to `index.html`, and security headers (CSP) of the deployed app.       |
| `.github/workflows/`  | `ci.yml`, `database.yml`; copied: `agentic-pr-checks.yml` and the `factory*.yml`.      |
| `.github/actions/`    | `factory-setup` installs the project; `factory-ci` holds the checks of `ci.yml`.       |

## Commands

```bash
install: pnpm install --frozen-lockfile
typecheck: pnpm typecheck
lint: pnpm lint
test: pnpm test
integration: pnpm test:integration
e2e: pnpm test:e2e
format-check: pnpm format:check
```

Also: `pnpm dev` (local server), `pnpm build` (writes `dist/`), `pnpm format` (fixes the format).
`pnpm db:start`, `pnpm db:stop` and `pnpm db:reset` (applies every migration from zero) drive the
local Supabase stack. They need Docker. The integration and end-to-end tests need this stack, so
`pnpm db:start` first; `pnpm test` does not.
The end-to-end tests also need a browser: `pnpm exec playwright install --only-shell chromium`, once
per Playwright version. They build the application for the local stack and serve it on port 4173.

## Rules

- (blocking) No secret in the repository or in the client. A `VITE_*` variable is public; server
  keys live only in Edge Function, CI or hosting secrets.
- A fake secret in a test (a key, a token, a UUID that the secret scan reports) carries a
  `gitleaks:allow` comment on its line. Never add it to `.gitleaksignore`: its fingerprints name a
  commit, which a squash merge replaces.
- (blocking) No personal data in logs or error reports.
- (blocking) Every new table ships with row level security (RLS), explicit grants and an isolation
  test.
- (blocking) No product document, price or business target in this public repository.
- A change under `supabase/` must run `pnpm test:integration`.
- Only `database.yml` migrates a hosted database and deploys the Edge Functions. Vercel and the
  database deploy independently: a migration must work with the version of the application that is
  already deployed.
- A new external host goes in the CSP of `vercel.json`, or the browser blocks it.
- TypeScript is `strict`; no `any`.
- Code and comments are in English. User-facing text is in French.
- Screens meet WCAG 2.2 AA.
- Import from `src/` with the `@/` alias.
- GitHub Actions are pinned to a full commit SHA, with the version as a comment. Workflows have
  `contents: read`, never use `pull_request_target`, and pass event text (title, body, branch name)
  through `env`, never directly in a `run` script. Only the factory writes: in `factory-story.yml`,
  review comments and statuses as `github-actions[bot]`, pushes and pull requests through the GitHub App;
  `factory.yml`, the launcher, starts the pipelines through the GitHub App.

## Planning identifiers

`M{milestone}-US{story}-T{task}`, used as the commit scope: `feat(M1-US1-T1): add the page`.

## Locked tests

- `e2e/acceptance/**`

## Extra blocking cases

None.

## UI

Shadcn UI components, styled by the Tailwind theme of `src/index.css`. Dark theme only. A page starts
with the `Page` component. No dedicated skill or agent builds screens.
