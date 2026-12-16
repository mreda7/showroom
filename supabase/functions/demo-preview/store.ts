// The four demo operations of demo.ts, on Supabase with the service role. Shared by the function and its
// tests, so that the tests use the real store.
import type { SupabaseClient } from '@supabase/supabase-js'

import { type DemoStore, Refused, REFUSAL_CODES, type RefusalCode } from './demo.ts'

const BUCKET = 'demo'
/** The visitor shows the preview at once: the link expires after one minute. */
const SIGNED_URL_SECONDS = 60

const fileOf = (id: string) => `${id}.jpg`

export function createDemoStore(admin: SupabaseClient): DemoStore {
  return {
    async reserve(ipHmac, cap, campaign) {
      // Without a campaign, the call of the first version of the function.
      const { data, error } = await admin.rpc('reserve_demo_attempt', {
        ip_hmac: ipHmac,
        daily_cap: cap,
        ...(campaign ? { campaign } : {}),
      })
      if (error && (REFUSAL_CODES as readonly string[]).includes(error.message)) {
        throw new Refused(error.message as RefusalCode)
      }
      if (error) throw error
      if (typeof data !== 'string') throw new Error('No attempt was reserved')
      return data
    },
    async finish(id, succeeded) {
      const { data, error } = await admin.rpc('finish_demo_attempt', { attempt: id, succeeded })
      if (error) throw error
      return data === true
    },
    async upload(id, bytes) {
      const { error } = await admin.storage
        .from(BUCKET)
        .upload(fileOf(id), bytes, { contentType: 'image/jpeg' })
      if (error) throw error
    },
    async sign(id) {
      const { data, error } = await admin.storage
        .from(BUCKET)
        .createSignedUrl(fileOf(id), SIGNED_URL_SECONDS)
      if (error) throw error
      return data.signedUrl
    },
  }
}
