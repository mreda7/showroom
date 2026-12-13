interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string
  readonly VITE_SENTRY_DSN?: string
  readonly VITE_APP_ENV?: string
}

/** Commit of the deployed build, or an empty string. Defined in `vite.config.ts`. */
declare const __APP_RELEASE__: string
