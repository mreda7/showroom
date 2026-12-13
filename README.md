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

Commands, code rules and repository map: [AGENTS.md](AGENTS.md).
