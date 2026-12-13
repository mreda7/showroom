# ShowroomFlash

Web application for car dealers. React, Vite, TypeScript, Tailwind CSS and Shadcn UI.

## Start

Use the Node version of `.nvmrc` and the pnpm version of `package.json` (`packageManager`).

```bash
pnpm install --frozen-lockfile
pnpm dev
```

The integration tests run on a local Supabase stack, which needs Docker:

```bash
pnpm db:start
pnpm test:integration
pnpm db:stop
```

The end-to-end tests run on the production build, in the Chromium of Playwright:

```bash
pnpm exec playwright install --only-shell chromium
pnpm test:e2e
```

Commands, code rules and repository map: [AGENTS.md](AGENTS.md).

Preview, production and their setup: [docs/environments.md](docs/environments.md).
