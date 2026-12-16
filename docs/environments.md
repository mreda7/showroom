# Environments

|             | Local                | Preview                                                                    | Production                                                     |
| ----------- | -------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Application | `pnpm dev`           | Vercel, one address for each story branch (`story/**`)                     | Vercel, from `main`                                            |
| Database    | Local Supabase stack | The preview Supabase project, shared by all                                | The production Supabase project                                |
| Migrations  | `pnpm db:reset`      | `database.yml`, on a pull request to `main`, once a human approves the run | `database.yml`, after the merge, once a human approves the run |
| Emails      | Local mailbox        | Supabase's default service                                                 | Supabase's default service                                     |
| Data        | Fictitious           | Fictitious only                                                            | Real                                                           |

This repository is public. This file holds names and steps, never a key, a password or a token.

## Setup

### 1. Supabase

Create two projects in an EU region, one for preview and one for production. Then, in each one:

1. Note the project ref: 20 letters, in **Project Settings → General**.
2. In **Authentication → URL Configuration**, set the addresses:

|               | Preview project                                          | Production project                      |
| ------------- | -------------------------------------------------------- | --------------------------------------- |
| Site URL      | The Vercel address of a branch that stays                | The exact production address            |
| Redirect URLs | `https://<vercel project>-*-<vercel team>.vercel.app/**` | Exact HTTPS addresses, without wildcard |

The emails lead to `/confirmation` and `/nouveau-mot-de-passe`, and Google to the form where the user
started. In production, the exact list is `https://<production address>` followed by `/confirmation`,
`/nouveau-mot-de-passe`, `/connexion`, `/inscription`, `/connexion?**` and `/inscription?**`.

The last two bring the user back from Google with the campaign of the address (`utm_source`,
`utm_medium`, `utm_campaign`): an exact address does not match a query string. `**` matches any
characters ([redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), checked on 2026-12-16,
to check again with each change of this list; the dashboard change is tracked in BON-308). The application then sends the
campaign with `auth.updateUser({ data: { utm } })`, which merges it with the existing metadata
([updateUser](https://supabase.com/docs/reference/javascript/auth-updateuser); checked on the local
stack on 2026-12-16 by `tests/integration/garage-profiles.test.ts`).

Production never lists `localhost`, nor a `vercel.app` address other than its own. An address that is
not listed is replaced by the site URL.

3. In **Authentication**, apply the settings of `supabase/config.jsonc`. The names below are the ones
   of the dashboard, which may change:

| Setting                         | Value | Why                                                                              |
| ------------------------------- | ----- | -------------------------------------------------------------------------------- |
| Email provider, Confirm email   | On    | No session before the address is verified                                        |
| Phone provider, Confirm phone   | On    | Otherwise the server tells a visitor that an address already has an account      |
| Phone provider                  | Off   | Not used. Set **Confirm phone** first: it may be hidden once the provider is off |
| Anonymous sign-ins              | Off   | Not used                                                                         |
| Manual linking                  | Off   | Not used                                                                         |
| Email provider, password length | 10    | The same minimum as the form                                                     |
| Secure password change          | On    | A session older than a day cannot change the password                            |

4. In **Authentication → Emails**, copy both templates: the subject from `supabase/config.jsonc`
   (`auth.email.template`) and the body from the file. Copy them again after each change. **Deploy the
   application first**: the links open its pages.

   | Template           | Subject        | Body                                   | Page                    |
   | ------------------ | -------------- | -------------------------------------- | ----------------------- |
   | **Confirm signup** | `confirmation` | `supabase/templates/confirmation.html` | `/confirmation`         |
   | **Reset password** | `recovery`     | `supabase/templates/recovery.html`     | `/nouveau-mot-de-passe` |

5. Check it: sign up twice with the address of a member of the team that already has a confirmed
   account. Both times, the application shows "Vérifiez vos emails", and the answer of `/auth/v1/signup`
   in **Network** is a 200.

The default email service sends 2 messages an hour, and only to members of the Supabase team.

### 2. Host names in this repository

They are public: every browser that opens the application sees them.

1. Write both hosts (`<project ref>.supabase.co`) in `SUPABASE_HOSTS`, in `tooling/environments.ts`.
2. Add `https://<host>` for both to `connect-src` in `vercel.json`, preview first, after `'self'`.
3. Run `pnpm test`: it compares the two files.

A deployed build fails while its host is missing, or when its variables belong to the other
environment.

### 3. Sentry

Create a project in the EU region. In its security settings, turn on **Prevent Storing of IP
Addresses**. Copy its DSN: the host ends with `.ingest.de.sentry.io`, or the build fails.

### 4. Vercel

Link one project to this repository, with `main` as production branch. Check that the plan allows
commercial use. Then:

1. Set these variables, once for **Preview** and once for **Production**:

| Variable                        | Value                                               |
| ------------------------------- | --------------------------------------------------- |
| `VITE_SUPABASE_URL`             | `https://<host>` of the project of that environment |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Publishable key of the same project                 |
| `VITE_SENTRY_DSN`               | DSN of the Sentry project                           |
| `VITE_APP_ENV`                  | `preview` or `production`                           |

2. Keep **Automatically expose System Environment Variables** on. The build check reads `VERCEL_ENV`,
   and the error reports use the commit.
3. Keep **Standard Protection** on (**Deployment Protection**), so that a preview asks for a login.
4. Keep **Git Fork Protection** on (**Security**), so that a fork is deployed only after an approval.
5. Only `main` and the story branches are deployed (`git.deploymentEnabled` in `vercel.json`): the
   ticket branches of the factory would use up the 100 deployments a day of the Hobby plan, and the
   production deployment of a merge would then fail.

### 5. GitHub

Create the environments `preview` and `production`, each with its own secrets:

| Secret                  | Value                                  |
| ----------------------- | -------------------------------------- |
| `SUPABASE_ACCESS_TOKEN` | Access token limited to that project   |
| `SUPABASE_PROJECT_REF`  | Ref of the project of that environment |
| `SUPABASE_DB_PASSWORD`  | Database password of the same project  |

Both require a reviewer, and `production` accepts only the branch `main`.

**The two access tokens are different, and each one reaches a single project.** A run approved for
`preview` gives its secrets to the code of a branch that nobody merged yet: a token with the full
access of an account would open production too. In Supabase, **Account → Access Tokens**:

1. Create one token for each project. Limit it to that project, with **Project settings**,
   **Connection pooling**, **API keys** and **API key secrets** in read only, and **Edge Functions**
   in read and write
   ([source](https://supabase.com/docs/guides/platform/personal-access-tokens), checked 2026-12-13).
   Without **Edge Functions**, the migrations pass, then the deployment of the functions stops on
   "403 Missing required permission(s): edge_functions_write".
   Without **Connection pooling**, `supabase link` succeeds, then the migrations stop on "IPv6 is not
   supported": GitHub only reaches the database through the pooler. The access of a token cannot be
   changed later: create a new one. The migrations themselves use the database password.
2. Never use a token with the **Legacy** badge, nor the one of `supabase login`: they have full access.
3. Check the preview token: this command, with the token typed at the prompt, lists only the preview
   project.

   ```bash
   read -rs SUPABASE_ACCESS_TOKEN && export SUPABASE_ACCESS_TOKEN
   pnpm exec supabase projects list
   unset SUPABASE_ACCESS_TOKEN
   ```

The two database passwords are different too.

### 6. Disposable email domains

The database refuses a sign-up from a disposable domain, through an auth hook. A migration creates the
function, but only a human can select it. **Wait until the migrations reached the project**: with a
hook whose function is missing, every sign-up fails.

1. In **Authentication → Hooks**, add a **Before User Created** hook of type **Postgres**, with the
   schema `public` and the function `refuse_disposable_email`. Enable it.
2. Check it with the publishable key. The answer is an error 400 with `disposable_email_domain`, and
   **Authentication → Users** shows no new user:

   ```bash
   curl -X POST "https://<host>/auth/v1/signup" \
     -H "apikey: <publishable key>" -H "Content-Type: application/json" \
     -d '{"email":"check@mailinator.com","password":"<any long password>"}'
   ```

The hook does not run for a user created by an administrator, in the dashboard or with a secret key.

A trigger, active without any setting, refuses a change of address to these domains. The auth server
sends its email before the trigger runs: the new address may receive a link, which does not work.

### 7. Google sign-in

Until this section is done, the provider is off and the application hides the button: it reads the
public settings of the project, so no release is needed. **In production, turn it on only once the
legal pages hold their final texts**, once `readRealPublisher` in `src/legal/publisher.ts` is filled: it
lets anyone in. Until then, preview shows a fictitious publisher.

Use two Google clients, one for preview and one for production. For each one, in the
[Google Cloud console](https://console.cloud.google.com/auth/overview), whose names may change:

1. In **Google Auth Platform**, fill in **Branding** and choose the **External** audience. In **Data
   Access**, keep only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`.
2. For preview, keep the status **Testing** and list the testers. For production, publish the app.
3. In **Clients**, create an OAuth client of type **Web application**. Its only authorized redirect URI
   is the address of the Supabase project of that environment, not of the application:
   `https://<project ref>.supabase.co/auth/v1/callback`.
4. In the same Supabase project, **Authentication → Sign In / Providers → Google**, paste the client ID
   and the client secret, then enable the provider. Leave **Skip nonce checks** and **Allow users
   without an email** off.

The client secret is only in Supabase: never in a `VITE_*` variable, in this repository or in GitHub.

Check it on a phone, in preview: a first sign-in asks for the name of the garage, a later one opens the
application, and a cancellation returns to the form with "Connexion avec Google annulée."

### 8. Pre-fill of make and model

The function `prefill-vehicle` sends the first photo of a vehicle to OpenAI. Without its key, it answers
without suggestion, and the form works as before.

1. Create one OpenAI API key for each environment, in a project with **Data retention** at its
   minimum. Check that OpenAI is listed in `src/legal/processors.ts` with the terms of the account.
2. Set it in the Supabase project of that environment, typing the key at the prompt. The command line
   never shows it:

   ```bash
   read -rs OPENAI_API_KEY && export OPENAI_API_KEY
   pnpm exec supabase secrets set --remote=<project ref> \
     --env-file <(printf 'OPENAI_API_KEY=%s\n' "$OPENAI_API_KEY")
   unset OPENAI_API_KEY
   ```

The key is only an Edge Function secret: never in a `VITE_*` variable, in this repository or in GitHub.
Never set `VISION_PROVIDER` on a hosted project: it is for the local stack only. Before changing the
model, run `evals/prefill` ([README](../evals/prefill/README.md)).

### 9. Cleanup of the vehicle photos

Every hour, the job `raw-uploads-cleanup` of pg_cron calls the function of the same name, which
deletes, in three buckets:

- `raw-uploads`: the photos that no vehicle uses, 24 hours after their upload, and the originals of
  the vehicles whose photos expired (60 days after their generation);
- `showroom-outputs`: the outputs of the vehicles whose photos expired, of failed vehicles, and of
  vehicles that no longer exist;
- `demo`: the files of the visitor demo, 24 hours after their upload.

The vehicle, its details and its listing stay. From the expiry, Storage already refuses to read its
photos. The migrations create the job; until the steps below are done, it sends nothing and the
photos stay.

1. Generate one secret for each environment, for example with `openssl rand -hex 32`.
2. Set it as a secret of the Edge Functions of that project, typing it at the prompt:

   ```bash
   read -rs RAW_UPLOADS_CLEANUP_SECRET && export RAW_UPLOADS_CLEANUP_SECRET
   pnpm exec supabase secrets set --remote=<project ref> \
     --env-file <(printf 'RAW_UPLOADS_CLEANUP_SECRET=%s\n' "$RAW_UPLOADS_CLEANUP_SECRET")
   unset RAW_UPLOADS_CLEANUP_SECRET
   ```

3. In **Integrations → Vault** of the same project, add two secrets:
   `raw_uploads_cleanup_url`, `https://<project ref>.supabase.co/functions/v1/raw-uploads-cleanup`,
   and `raw_uploads_cleanup_secret`, the same value as step 2.

The secret is never in this repository or in GitHub; the value in `supabase/config.jsonc` is for the
local stack only. After the preview database is emptied, check that the two Vault
secrets are still there, and add them again if not.
To check, after minute 17, open **Integrations → Cron → raw-uploads-cleanup**: the last run succeeded,
and `select status_code, content from net._http_response order by created desc limit 1` shows `200`
and `{"deleted": n}`, the files removed in both buckets.

### 10. Generation of the vehicle packs

The function `generate-vehicle-pack` answers `503 generation_unavailable`, without using a credit,
until the project has all of these:

- the Edge Function secrets `PHOTOROOM_API_KEY` and `OPENAI_API_KEY` (step 8 sets the second);
- in **Integrations → Vault**, the secrets `vehicle_pack_worker_url` and `vehicle_pack_worker_secret`
  of the worker that generates the packs.

The worker is the function `vehicle-pack-task`: the database calls it once for each photo and for the
listing, which OpenAI writes with the key of step 8. With the same key, OpenAI finds the plates to
mask and checks each final photo. To set it up, as in step 9:

1. Generate one secret for each environment, and set it as the Edge Function secret
   `VEHICLE_PACK_TASK_SECRET` of that project.
2. In **Integrations → Vault** of the same project, add `vehicle_pack_worker_url`,
   `https://<project ref>.supabase.co/functions/v1/vehicle-pack-task`, and
   `vehicle_pack_worker_secret`, the same value as step 1.

Every minute, the job `fail-stuck-vehicle-packs` of pg_cron fails and refunds a pack still processing
after 5 minutes. It needs no secret.

On the local stack, add the same two Vault secrets once, with the URL that the database reaches and the
value of `supabase/config.jsonc`:

```sql
select vault.create_secret('http://api.supabase.internal:8000/functions/v1/vehicle-pack-task',
  'vehicle_pack_worker_url');
select vault.create_secret('local-only-vehicle-pack-task', 'vehicle_pack_worker_secret');
```

Never set `IMAGE_PROVIDER` or `VISION_PROVIDER` on a hosted project: they are for the local stack only.

### 11. Payments

The function `checkout` opens a Stripe Checkout, and `billing-portal` the Stripe customer portal. They
answer `503 payments_unavailable` until the project has these Edge Function secrets:

| Secret                        | Preview                                               | Production                            |
| ----------------------------- | ----------------------------------------------------- | ------------------------------------- |
| `STRIPE_SECRET_KEY`           | A test key (`sk_test_` or `rk_test_`)                 | A live key (`sk_live_` or `rk_live_`) |
| `STRIPE_MODE`                 | `test`                                                | `live`                                |
| `APP_ORIGINS`                 | `https://<vercel project>-*-<vercel team>.vercel.app` | `https://<production address>`        |
| `STRIPE_PORTAL_CONFIGURATION` | The portal configuration of test mode (`bpc_…`)       | The one of live mode (`bpc_…`)        |

A key whose mode is not `STRIPE_MODE` also gives 503. `APP_ORIGINS` lists the exact origins of the
application, comma-separated, as the redirect URLs of step 1: the return URLs of Checkout use the
`Origin` of the request, and any other origin is refused. One `*` matches one part of a host name.

1. In Stripe, in the mode of the environment, create the products of the offers. Give each price a
   **lookup key**, `discovery`, `starter` or `pro`, the currency EUR, and the metadata `credits`: the
   number of packs it buys, from 1 to 1000. Discovery is a one-time price; the others are monthly.
2. Turn on **Stripe Tax** with the settings decided after the VAT advice, and the invoices of
   Checkout. Check that Stripe is listed in `src/legal/processors.ts` with the terms of the account.
3. Create a restricted key with write access to Customers, Checkout Sessions and Customer portal, and
   read access to Prices. Set the three secrets in the Supabase project of that environment, as in step 8:

   ```bash
   read -rs STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY
   pnpm exec supabase secrets set --remote=<project ref> \
     --env-file <(printf 'STRIPE_SECRET_KEY=%s\n' "$STRIPE_SECRET_KEY")
   unset STRIPE_SECRET_KEY
   pnpm exec supabase secrets set --remote=<project ref> STRIPE_MODE=<test or live> \
     APP_ORIGINS=<origins>
   ```

4. In Stripe, in the same mode, add a webhook endpoint with the address
   `https://<project ref>.supabase.co/functions/v1/stripe-webhook` and these 4 events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed` and `checkout.session.expired`. Copy its signing secret
   (`whsec_…`) into the secret `STRIPE_WEBHOOK_SECRET`, as the key of step 3:

   ```bash
   read -rs STRIPE_WEBHOOK_SECRET && export STRIPE_WEBHOOK_SECRET
   pnpm exec supabase secrets set --remote=<project ref> \
     --env-file <(printf 'STRIPE_WEBHOOK_SECRET=%s\n' "$STRIPE_WEBHOOK_SECRET")
   unset STRIPE_WEBHOOK_SECRET
   ```

   The function `stripe-webhook` grants the credits of a paid session. Until the secret is set, it
   answers `503 webhook_unavailable`, and Stripe delivers the events again later (for up to 3 days in live mode). It ignores an
   event whose mode is not `STRIPE_MODE`.

5. In Stripe, in the same mode, create a customer portal configuration: invoices and payment methods
   on, plan switching and quantity changes off, cancellation at the end of the period, without a
   free-text reason. Set its ID as the secret `STRIPE_PORTAL_CONFIGURATION`:

   ```bash
   pnpm exec supabase secrets set --remote=<project ref> STRIPE_PORTAL_CONFIGURATION=<bpc_…>
   ```

   The portal returns to `/vehicules` of the origin of the request.

No `VITE_*` variable is needed. Never set `PAYMENT_PROVIDER` on a hosted project: it is for the local
stack only, where Checkout answers with a simulated session and the portal with a simulated URL, both
returning to the application. With `STRIPE_MODE` set, the simulated provider is refused
(`503 payments_unavailable`).

### 12. Demo

The function `demo-preview` lets a visitor without an account try one photo. It uses the provider keys
of steps 8 and 10, and answers `503 demo_unavailable` until the project also has these two Edge
Function secrets:

- `DEMO_IP_SECRET`: the key of the HMAC under which the client IP is stored, at least 32 characters,
  for example `openssl rand -hex 32`. One per environment. Changing it resets the limits of every IP.
- `DEMO_DAILY_CAP`: the most demos in a rolling 24 hours, all visitors together. `0` turns the demo
  off.

Set each one typing it at the prompt, as in step 8:

```bash
read -rs DEMO_IP_SECRET && export DEMO_IP_SECRET
read -r DEMO_DAILY_CAP && export DEMO_DAILY_CAP
pnpm exec supabase secrets set --remote=<project ref> \
  --env-file <(printf 'DEMO_IP_SECRET=%s\nDEMO_DAILY_CAP=%s\n' "$DEMO_IP_SECRET" "$DEMO_DAILY_CAP")
unset DEMO_IP_SECRET DEMO_DAILY_CAP
```

Never set `DEMO_TRUST_TEST_IP` on a hosted project: it lets the client choose its IP.

## Migrations

`.github/workflows/database.yml` runs when a pull request to `main`, or a push to `main`, changes
`supabase/migrations/` or `supabase/functions/`. It does nothing for a fork. A failure makes it red.

After the migrations, it deploys every Edge Function of `supabase/functions/`, with the settings of
`supabase/config.jsonc` (`verify_jwt`). The relay `linear-to-factory` goes to production only: its
webhook and its secrets are there. A function's own secrets are set by hand, with
`pnpm exec supabase secrets set`, before the run that deploys it.

- **Never change a migration that is on `main`.** Add a new one, with the current date and time.
- **To try a pull request on preview**, read its changes, then approve its run (**Review deployments**).
  The merge does not wait for it. Approve one pull request at a time: they share one database.
- Switching to another pull request empties preview, test accounts included. If preview looks wrong,
  **Re-run all jobs** also starts from an empty database.
- **Before a rollback of the application**, look at the pages that the emails open (`/confirmation` and
  `/nouveau-mot-de-passe`). An older deployment without them breaks every link already sent, and the new
  ones as long as the templates of step 4 are in place. Roll back to a deployment that has these pages,
  or fix forward. If it is too late, restore them with `/verifier-email` and `/mot-de-passe-oublie`,
  where users ask for a new link.

### Update the list of disposable domains

Add a migration; never edit the previous one. Take `disposable_email_blocklist.conf` at a commit of
[its repository](https://github.com/disposable-email-domains/disposable-email-domains), check that the
license is still CC0, and copy the form of `*_disposable_email_domains.sql`: the same header, with the
new commit and date, then the same `insert` with the whole file. Known domains are skipped. A domain
that left the source needs its own `delete`, which a human approves on the pull request.

## Checks after a deployment

On preview, signed in to Vercel. On production, do steps 1 to 3 and 5 after each change of this setup.

1. Open `/vehicules` directly: the page loads. `/manifest.webmanifest` and `/sw.js` show a file, not
   the page.
2. In the developer tools, **Network**, select the page: the response has the five headers of
   `vercel.json`. Open both tabs: **Console** shows no CSP error.
3. The Vercel build is green: the build check compared the Supabase address with the environment. Once
   the application calls Supabase (first auth screen), **Network** also shows only that host.
4. In **Console**, run the line below. In Sentry, the error is under `preview`, without the address.
   The page view is under `preview` too, as `/vehicules`, without a query string.

   ```js
   setTimeout(() => {
     throw new Error('Test fake.person@example.test')
   })
   ```

5. Ask for a password recovery email for a member of the Supabase team, in **Authentication → Users**:
   it arrives in French, and its link opens "Continuer" in this environment.
6. Ask for one with a foreign address, with the publishable key. The link must lead to the site URL:

   ```bash
   curl -X POST "https://<host>/auth/v1/recover?redirect_to=https://attacker.example" \
     -H "apikey: <publishable key>" -H "Content-Type: application/json" \
     -d '{"email":"<team member>"}'
   ```
