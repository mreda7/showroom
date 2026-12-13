/**
 * Public host name of each hosted Supabase project, such as `<project ref>.supabase.co`. The CSP of
 * `vercel.json` lists the same hosts. While one is empty, its deployed builds fail.
 */
export const SUPABASE_HOSTS = {
  preview: 'nhzwwgtfbfxnegpfdzwi.supabase.co',
  production: 'vcehxesfjnozidjcgjfi.supabase.co',
}

/** Where Sentry receives the reports of the organizations stored in the EU. */
export const SENTRY_INGEST = 'https://*.ingest.de.sentry.io'

type Environment = keyof typeof SUPABASE_HOSTS

const isDeployed = (name: unknown): name is Environment =>
  typeof name === 'string' && Object.hasOwn(SUPABASE_HOSTS, name)

const parse = (value: unknown) => (typeof value === 'string' ? URL.parse(value) : null)

/**
 * One message per variable that does not belong to the environment of the build. A message never
 * holds the value. `vercelEnvironment` is the `VERCEL_ENV` variable, absent outside Vercel.
 */
export function findEnvironmentProblems(
  env: Record<string, unknown>,
  vercelEnvironment?: string,
  hosts: Record<Environment, string> = SUPABASE_HOSTS,
): string[] {
  const environment = env.VITE_APP_ENV
  const problems: string[] = []
  if (isDeployed(vercelEnvironment) && environment !== vercelEnvironment) {
    problems.push(`VITE_APP_ENV is not ${vercelEnvironment}, the Vercel environment of this build`)
  }
  if (!isDeployed(environment)) return problems

  if (!hosts[environment]) {
    problems.push(`The ${environment} project is not declared in tooling/environments.ts`)
  } else if (parse(env.VITE_SUPABASE_URL)?.origin !== `https://${hosts[environment]}`) {
    problems.push(`VITE_SUPABASE_URL is not the ${environment} project of tooling/environments.ts`)
  }
  const errorService = parse(env.VITE_SENTRY_DSN)
  if (
    errorService?.protocol !== 'https:' ||
    !errorService.host.endsWith(SENTRY_INGEST.replace('https://*', ''))
  ) {
    problems.push('VITE_SENTRY_DSN is not an address of the EU region of Sentry')
  }
  return problems
}
