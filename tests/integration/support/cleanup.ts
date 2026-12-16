import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { inject } from 'vitest'

/** The local-only secret of `supabase/config.jsonc`. */
export function readLocalSecret(): string {
  const path = fileURLToPath(new URL('../../../supabase/config.jsonc', import.meta.url))
  const { config } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')) as {
    config?: { edge_runtime?: { secrets?: Record<string, string> } }
  }
  const secret = config?.edge_runtime?.secrets?.RAW_UPLOADS_CLEANUP_SECRET
  if (!secret) throw new Error('supabase/config.jsonc has no local RAW_UPLOADS_CLEANUP_SECRET')
  return secret
}

export interface CleanupAnswer {
  status: number
  body: unknown
}

/** Calls raw-uploads-cleanup as the scheduled job does: no Supabase key, only the headers given. */
export async function runCleanup(headers: Record<string, string> = {}): Promise<CleanupAnswer> {
  const { apiUrl } = inject('stack')
  const response = await fetch(`${apiUrl}/functions/v1/raw-uploads-cleanup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: '{}',
  })
  return { status: response.status, body: await response.json() }
}

export const withSecret = () => ({ 'X-Cleanup-Secret': readLocalSecret() })
