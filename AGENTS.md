# ShowroomFlash

Web application for car dealers, with a French user interface. Stack: React, Vite, TypeScript,
Tailwind CSS and Shadcn UI; Supabase (auth, PostgreSQL, storage, Edge Functions) and Vercel come
with later tickets.

Agentic workflow: [agentic-engineering-standards](https://github.com/mreda7/agentic-engineering-standards)
(skills `spec`, `implement`, `implement-story`, `review`, `ci`, `coderabbit`, `discovery`,
`plan-prd`).
Machine settings: `agentic.config.json`.

## Map

| Path                 | What                                                                      |
| -------------------- | ------------------------------------------------------------------------- |
| `src/`               | The application. `@/` is an alias of this directory.                      |
| `src/components/ui/` | Shadcn output. Add one with `pnpm dlx shadcn@latest add`, then format it. |
| `src/test/`          | Test setup. Unit tests live next to the code (`*.test.tsx`).              |
| `.github/workflows/` | `ci.yml` (checks, secret scan) and `agentic-pr-checks.yml` (copied).      |

## Commands

```bash
install: pnpm install --frozen-lockfile
typecheck: pnpm typecheck
lint: pnpm lint
test: pnpm test
e2e: none
format-check: pnpm format:check
```

Also: `pnpm dev` (local server), `pnpm build` (writes `dist/`), `pnpm format` (fixes the format).

## Rules

- (blocking) No secret in the repository or in the client. A `VITE_*` variable is public; server
  keys live only in Edge Function, CI or hosting secrets.
- (blocking) No personal data in logs or error reports.
- (blocking) Every new table ships with row level security (RLS), explicit grants and an isolation
  test.
- (blocking) No product document, price or business target in this public repository.
- TypeScript is `strict`; no `any`.
- Code and comments are in English. User-facing text is in French.
- Screens meet WCAG 2.2 AA.
- Import from `src/` with the `@/` alias.
- GitHub Actions are pinned to a full commit SHA, with the version as a comment. Workflows have
  `contents: read`, never use `pull_request_target`, and pass event text (title, body, branch name)
  through `env`, never directly in a `run` script.

## Planning identifiers

`M{milestone}-US{story}-T{task}`, used as the commit scope: `feat(M1-US1-T1): add the page`.

## Locked tests

- `e2e/acceptance/**` (none yet)

## Extra blocking cases

None.

## UI

Shadcn UI components, styled by the Tailwind theme of `src/index.css`. No dedicated skill or agent
builds screens.
