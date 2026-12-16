import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { Client } from 'pg'
import ts from 'typescript'

/** SECURITY DEFINER functions that a client role may execute. Justify each entry. */
export const ALLOWED_DEFINER_FUNCTIONS = [
  // Part of Supabase (database webhooks). It is a trigger function: nobody can call it directly.
  'supabase_functions.http_request()',
  // Part of Supabase (pg_net, for the scheduled cleanup of raw-uploads). Its extension trigger grants them
  // to the client roles, and `postgres` cannot revoke them. The API does not expose the schema `net`, and
  // no function of an exposed schema calls them.
  'net.http_get(text, jsonb, jsonb, integer)',
  'net.http_post(text, jsonb, jsonb, jsonb, integer)',
]

/** The schemas that the API exposes, from `supabase/config.jsonc`. */
function readExposedSchemas(): string[] {
  const path = fileURLToPath(new URL('../../../supabase/config.jsonc', import.meta.url))
  // The TypeScript parser accepts the comments and trailing commas of this file.
  const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
    config?: { api?: { schemas?: string[] } }
  }
  const schemas = config?.api?.schemas
  if (!schemas?.length) throw new Error('supabase/config.jsonc does not list api.schemas')
  return schemas
}

/** One message per database object that could let a client read or change data without RLS. */
export async function findUnsafeObjects(
  db: Client,
  allowedFunctions: string[] = ALLOWED_DEFINER_FUNCTIONS,
): Promise<string[]> {
  const { rows } = await db.query<{ problem: string }>(
    `
    select format('table %I.%I: RLS is not enabled', nspname, relname) as problem
    from pg_class join pg_namespace on pg_namespace.oid = relnamespace
    where nspname = any($1) and relkind in ('r', 'p', 'f') and not relrowsecurity

    union all
    -- A materialized view cannot have security_invoker, so it is always reported.
    select format('view %I.%I: security_invoker is not enabled', nspname, relname)
    from pg_class join pg_namespace on pg_namespace.oid = relnamespace
    where nspname = any($1) and relkind in ('v', 'm') and not exists (
      select from pg_options_to_table(reloptions)
      where option_name = 'security_invoker' and option_value::boolean
    )

    union all
    select format('function %s: SECURITY DEFINER and executable by a client', name)
    from pg_proc
    join pg_namespace on pg_namespace.oid = pronamespace
    cross join lateral (
      select format('%I.%I(%s)', nspname, proname, oidvectortypes(proargtypes)) as name
    ) as signature
    where prosecdef and name <> all($2) and (
      has_function_privilege('anon', pg_proc.oid, 'execute')
      or has_function_privilege('authenticated', pg_proc.oid, 'execute')
    )

    order by problem
    `,
    [readExposedSchemas(), allowedFunctions],
  )
  return rows.map((row) => row.problem)
}
