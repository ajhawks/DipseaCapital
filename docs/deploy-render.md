# Deploying to Render (S4.6) — paid fallback

> **Not the primary deploy any more.** Since Revision 4 (2026-12-22) the app is
> hosted on Oracle Cloud Always Free: see `docs/deploy-oracle.md`. That setup is
> free and includes voice and the local language model. This Render setup stays
> in the repository as a paid fallback, and its behaviour is unchanged.

This guide puts the Voice Order Entry Assistant on Render. Render runs one
Docker web service that serves both the API and the web page from a single
`https://<service>.onrender.com` address. It also runs one Render Postgres
database. The blueprint is `render.yaml` and the image is `Dockerfile`, both at
the repository root.

What the hosted app does **not** do:

- **It never connects to Silexx.** `SILEXX_MODE=off`, and the server refuses to
  start on Render if any Silexx credential or host is set.
- **It never submits orders.** It only creates drafts.
- **It doesn't use the local language model** (ADR 001). Typical orders are
  read by the built-in rules; wording that would need the model gets "parsing
  service unavailable". `LLM_BASE_URL` must be unset (or loopback).
- **No voice on the hosted app** (owner decision 2026-12-22: whisper stays on
  the Mac, no paid whisper service). The mic says "voice unavailable"; typing works.

---

## 1. One-time setup

### 1.1 Create the Render account and connect GitHub

1. Sign up at <https://render.com> (signing in with GitHub is the easiest way).
2. In **Account Settings → Git providers**, connect GitHub and give Render
   access to the **ajhawks/DipseaCapital** repository. Access to that one
   repository is enough.

### 1.2 Create everything from the blueprint

1. In the Render dashboard, click **New → Blueprint**.
2. Pick **ajhawks/DipseaCapital**, branch `main`. Render reads `render.yaml`
   and shows that it will create:
   - **voice-order-entry**, a web service built from the Docker image
   - **voice-order-entry-db**, a PostgreSQL 16 database
3. Render then asks for the values marked `sync: false`. Fill in:

   | Variable | Where to get it |
   |---|---|
   | `GOOGLE_CLIENT_ID` | Google Cloud → Google Auth Platform → Clients → your Web client |
   | `GOOGLE_CLIENT_SECRET` | Same place. Paste it here and nowhere else. |

   If you don't have the Google client yet, leave both empty. The app still
   starts, the sign-in page says "Google sign-in isn't set up on this server
   yet", and you can add them later under **voice-order-entry → Environment**.
4. Click **Apply**. The first build takes a few minutes. Render then runs the
   container. Database migrations run automatically on every start, so there
   is no separate migration step. Render waits for `GET /api/health` to return
   200 before it sends any traffic.
5. Copy the service URL from the top of the service page, for example
   `https://voice-order-entry.onrender.com`. If that name is taken, Render adds
   a suffix such as `voice-order-entry-x1y2`. Use whatever URL it shows.

The app works out its own public address from Render's `RENDER_EXTERNAL_URL`.
That address sets `PUBLIC_URL` (used for the Google redirect) and
`ALLOWED_ORIGINS`, so you don't need to type the URL into any setting. If you
later add a custom domain, set both of these variables to the new
`https://…` address.

**Instance type:** the blueprint doesn't pin a plan, so Render uses its
smallest paid instance. Avoid the free instance type here. It has no **Shell**
(you need one to add the first admin), and it sleeps when nobody uses it.

### 1.3 Add the Render URL to the Google OAuth client

In Google Cloud → Google Auth Platform → Clients → your Web client, under
**Authorized redirect URIs**, add exactly:

```
https://<your-service>.onrender.com/api/auth/google/callback
```

Use the URL from step 1.2.5, with no trailing slash. Keep the localhost one if
you still develop locally. Changes in Google can take a few minutes to apply.

### 1.4 Add the first admin

No one can sign in until an admin adds their email. The first admin is added
from a shell inside the running service:

1. Open **voice-order-entry → Shell** in the Render dashboard.
2. Run:

   ```sh
   npm run user --workspace=server -- add you@dipseacapital.com --admin
   ```

3. Open the service URL, click **Sign in with Google**, choose that account,
   and scan the QR code with an authenticator app. Save the backup codes it
   shows; they appear only once.

From then on, add people on the app's **Admin** page. The command line also
works for these tasks (all of them are audited as `admin-cli`):

```sh
npm run user --workspace=server -- list
npm run user --workspace=server -- reset-mfa name@dipseacapital.com
npm run user --workspace=server -- unlock name@dipseacapital.com
npm run user --workspace=server -- disable name@dipseacapital.com
npm run audit:verify --workspace=server      # check the audit hash chain
```

If Shell isn't available on your plan, use a **one-off job**. A job runs one
command in a copy of the service with the same image and environment:

```sh
curl -X POST https://api.render.com/v1/services/<SERVICE_ID>/jobs \
  -H "Authorization: Bearer <RENDER_API_KEY>" -H "Content-Type: application/json" \
  -d '{"startCommand": "npm run user --workspace=server -- add you@dipseacapital.com --admin"}'
```

`<SERVICE_ID>` starts with `srv-` and is in the service URL in the dashboard.
Create an API key under **Account Settings → API Keys**, then delete it when
you're done.

---

## 2. Everyday operation

- **Deploys:** every push to `main` deploys automatically once the GitHub CI
  checks pass (`autoDeployTrigger: checksPass`). CI also builds the Docker
  image and smoke-tests it, so a broken image never reaches Render. To skip a
  deploy for one commit, put `[skip render]` in its message.
- **Zero downtime:** the new version only gets traffic after its health check
  passes. If it never passes, Render cancels the deploy and the old version
  keeps running.
- **Logs:** go to **voice-order-entry → Logs**. They're one JSON object per
  line. They never contain cookies, tokens, secrets or transcripts.
- **Restart and stop:** Render sends `SIGTERM`. The server stops taking new
  requests, finishes the ones in progress, closes the database connections
  and exits. Anything left mid-handoff is marked `uncertain` at the next start
  and is never sent again. With Silexx off, nothing is ever in that state.

### If the service won't start

The server refuses to start in production when an important setting is
missing or unsafe. The log shows one line that names the setting and gives
the reason, but never shows its value:

```json
{"event":"config_refused","message":"Refusing to start in production. Fix these settings:","problems":["..."]}
```

It refuses when any of these is true:

- `DATABASE_URL` is missing.
- There is no `PUBLIC_URL`, or the URL doesn't use `https://`.
- `ALLOWED_ORIGINS` doesn't include `PUBLIC_URL`.
- `COOKIE_SECURE=false`.
- On Render (and any hosted deploy): `SILEXX_MODE` isn't `off`, a Silexx
  credential or host is set, or `LLM_BASE_URL` points anywhere other than
  loopback.

### Rollback

1. Open **voice-order-entry → Events** (or **Deploys**).
2. Find the last good deploy and click **Rollback**, then **Rollback to this
   deploy**.

Render reuses that deploy's built image, so the rollback is quick. A rollback
**turns off auto-deploy**. Turn it back on under **Settings → Auto-Deploy**
once `main` is fixed. A rollback changes only the code, not the data.
So far, migrations (`001`–`003`) have only added tables, so an older version
still runs on a newer schema. A future migration that drops or renames
something must say in its pull request that rolling back past it is unsafe.

---

## 3. Running the production image locally

This checks the image without Render. It uses the local Postgres from
`npm run db:up` on port 5433:

```sh
docker build -t voe .
docker run --rm -p 8080:10000 \
  -e PUBLIC_URL=http://localhost:8080 \
  -e DATABASE_URL=postgres://voe:voe_local_dev@host.docker.internal:5433/voe \
  voe
```

Then open <http://localhost:8080>. The sign-in page loads, and
`/api/health` returns `{"status":"ok",…}`.

**Plain http on localhost.** In production the server requires an `https://`
`PUBLIC_URL`, with one exception: a `localhost` / `127.0.0.1` address. That
exception is the local override, so you don't need to set anything else.
Cookies stay `Secure`. Chrome and Firefox treat `http://localhost` as secure,
so those cookies still work there, but Safari drops them, so use Chrome for a
local sign-in test. `COOKIE_SECURE=false` is refused in production except on
localhost. Google sign-in on localhost also needs
`http://localhost:8080/api/auth/google/callback` added in the Google client.

On Linux, use `--network host` and `127.0.0.1:5433`, not
`host.docker.internal`.

---

## 4. Local HTTPS with mkcert (optional)

Development normally runs on plain `http://localhost:3000`. Use HTTPS when you
want local development to behave like the hosted `https://` site, for example
for Secure cookies in Safari or for microphone permission rules. This uses
[mkcert](https://github.com/FiloSottile/mkcert), which installs a local
certificate authority that only this computer trusts.

```sh
brew install mkcert            # once
mkcert -install                # once: trust mkcert's local CA
mkdir -p certs                 # certs/ is git-ignored and excluded from the Docker image
mkcert -cert-file certs/localhost.pem -key-file certs/localhost-key.pem localhost 127.0.0.1 ::1
```

Then start the client with the certificate. Paths are relative to the
repository root:

```sh
VITE_HTTPS_CERT=certs/localhost.pem VITE_HTTPS_KEY=certs/localhost-key.pem npm run dev:client
npm run dev:server             # in another terminal; unchanged
```

In your `.env`, change these values to match:

```
PUBLIC_URL=https://localhost:3000
ALLOWED_ORIGINS=https://localhost:3000
```

For Google sign-in, also add
`https://localhost:3000/api/auth/google/callback` to the Google client.

Without the two `VITE_HTTPS_*` variables, nothing changes: you get plain http,
which is also what Playwright and CI use. Don't export them in a shell where
you run `npx playwright test`.

---

## 5. Not in scope yet (before the pilot)

These items are part of S4.6 but wait until the pilot:

- **Backups and a tested restore.** Render Postgres paid plans include daily
  backups and point-in-time recovery, but no restore drill has been done or
  timed. After a restore, the startup sweep and `audit:verify` need to be
  checked.
- **Audit retention and archiving (D10).**
- **A separate staging environment.** There is one service for now.
- **A custom domain.** Use the `onrender.com` URL for now.
- **Splitting database roles** (a read-only audit role). Render gives a single
  owner role.
- **Silexx from hosting.** It stays off. Any change needs a plan decision
  (D11), not just a setting.
