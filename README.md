# ShowroomFlash

Web application for car dealers. React, Vite, TypeScript, Tailwind CSS and Shadcn UI.

## Start

Use the Node version of `.nvmrc` and the pnpm version of `package.json` (`packageManager`).

```bash
pnpm install --frozen-lockfile
pnpm dev
```

The integration and end-to-end tests run on a local Supabase stack, which needs Docker. The
end-to-end tests use the production build, in the Chromium of Playwright:

```bash
pnpm exec playwright install --only-shell chromium
pnpm db:start
pnpm test:integration
pnpm test:e2e
pnpm db:stop
```

Commands, code rules and repository map: [AGENTS.md](AGENTS.md).

Preview, production and their setup: [docs/environments.md](docs/environments.md).
