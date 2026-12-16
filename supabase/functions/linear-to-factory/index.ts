// Supabase Edge Function: the Linear webhook calls it, and it starts the workflow Factory. See relay.ts.
// supabase/config.toml: [functions.linear-to-factory] verify_jwt = false (Linear sends no Supabase key; the
// signature of Linear is checked instead).
import { type Env, relay } from "./relay.ts";

const env = (name: string) => Deno.env.get(name) ?? "";

Deno.serve((request) =>
  relay(request, {
    LINEAR_WEBHOOK_SECRET: env("LINEAR_WEBHOOK_SECRET"),
    GITHUB_TOKEN: env("GITHUB_TOKEN"),
    GITHUB_REPO: env("GITHUB_REPO"),
    GITHUB_REF: env("GITHUB_REF"),
    LINEAR_API_KEY: env("LINEAR_API_KEY"),
  } satisfies Env)
);
