# application-api: deployment guide

NestJS API for the TickTrack mobile app. It is a separate service from the main `backend`,
but it uses **the same PostgreSQL database**.

Build details (commit, tag, source fingerprint, test result) are in `BUILD-INFO.json`; the
checksum of every file in the package is in `SHA256SUMS.txt` (check with
`sha256sum -c SHA256SUMS.txt`). That file only shows the package is complete; to check
where it came from, compare the checksum of the zip with the `.sha256` file published
separately, or, for builds made by CI, run
`gh attestation verify <zip> --repo TechnoNewel/NewelPlannerRevamp`.

## What changed since the 2026-12-17-r2 build

This build fixes the findings in *TickTrack application-api: Rescan of build 2026-12-17-r2*
(U-01 to U-04). `README.md` maps each finding to the code. The checksum of the zip is
supplied with it as a separate `.sha256` file.

- **Refresh near the session end works again (U-01).** In the last 7 days of a session the
  refresh token was signed with a fixed end time that clashed with the default token lifetime,
  and refresh failed with a server error. The token is now signed with a lifetime in seconds
  up to the session end; a session past its maximum age gets a clear refusal (401). The
  regression tests now sign through the same configuration as the running service. The
  service refuses to start if `SESSION_MAX_AGE_DAYS` is shorter than
  `REFRESH_TOKEN_EXPIRES_IN`.
- **Repeated or parallel refreshes keep the session (U-02, V-01).** Parallel requests with the
  same refresh token from the same client on one instance share one result, and repeating an
  exchanged token within 10 seconds from the same client returns the same tokens again (a
  retry after a lost response). The client is the `X-Device-Id` header when the app sends
  one, otherwise the client address and User-Agent together. A repeat in the window from a
  different client, or on another instance, is refused but the session is kept. Every repeat
  is logged as a warning (`Repeated refresh for session ... from <address>`) with the session
  ID and client address; alert on "different client, refused". Only a replaced token
  presented after 10 seconds ends the session. The app refreshes one request at a time and, on a server
  error, signs in again with the saved credentials (kept in the device keystore: Keychain /
  Android Keystore via `expo-secure-store`); on a 429 or network error it keeps the session
  and retries.
- **Session clean-up leaves backend rows alone (U-03).** The cap and the removal of expired
  rows apply only to rows this service wrote (tokens stored as SHA-256 hashes; `backend`
  stores its tokens unhashed). If `backend` starts hashing its tokens, add a column that
  records which service created a row (a `backend` migration) and filter on it instead.
- **U-04** needs the sources committed, tagged and built by the CI workflow; see the
  delivery notes.

## Changes in the 2026-12-17-r2 build

That build fixed the findings in *TickTrack application-api: Rescan of build 2026-12-17*
(T-01 to T-03).

Changes from that build that need action at deployment:

- **Size `AUTH_RATE_LIMIT_PER_MIN` (T-01)** for the number of devices that sign in at the same
  time behind your largest office or gateway; everyone signs in on go-live day. Token refresh
  is now counted per session, so it no longer shares this allowance.
- **Give this service its own signing secrets.** It refuses `backend` tokens by default, and
  `backend` does not use tokens issued here, so `JWT_SECRET` and `REFRESH_TOKEN_SECRET` no
  longer need to match `backend` (only with `ACCEPT_BACKEND_TOKENS=true`). New values sign
  everyone out once, which this deployment does anyway.
- **Ship the updated TickTrack app.** The app now renews its session with the refresh token
  instead of signing in again with the saved password every hour, and signs the session out
  on the server at logout. Older app versions keep working, but each hourly re-sign-in
  creates a new session and counts against the login limit.

Other changes:

- **Copied refresh tokens are detected (T-02).** Refresh tokens carry their session id. When a
  refresh token that was already exchanged is presented again, the session ends for every
  holder and a warning is logged: `Replaced refresh token presented for session …`.
- **Sessions have a fixed end (T-02):** 30 days after sign-in (`SESSION_MAX_AGE_DAYS`),
  however often they are refreshed. A user holds at most 10 sessions (`SESSION_MAX_PER_USER`);
  signing in beyond that ends the oldest. Each sign-in also removes that user's expired
  session rows. Removing other expired rows is left to a retention job in `backend`.
- **Reproducible build (T-03):** the release is built and tested in a clean workspace with
  freshly installed packages, and the build stops if any developer tool has modified the
  installed packages or attached to Node. A CI workflow builds releases from a git tag on a
  clean machine, publishes the zip checksum separately and signs the build provenance.

## Changes in the 2026-12-17 build

That build fixed the findings in *TickTrack application-api: Rescan of build 2026-12-15*
(R-01 to R-05). The regression tests and their report are in `tests/`; they run against the
sources in the repository, at the commit named in `BUILD-INFO.json`.

Changes from that build that need action at deployment:

- **Install changed (R-05).** The database client is now pre-generated and shipped in
  `prisma-client/`, and the package contains production dependencies only: run `npm ci`
  (see *Install and run*). The Prisma CLI is no longer installed on the server. The client
  includes engines for Debian/Ubuntu, RHEL/Amazon Linux/Oracle Linux and Alpine with
  OpenSSL 3. If the server uses OpenSSL 1.1 or another platform, the service stops at
  start-up with a Prisma error that names the platform; tell us and we will add it.
- **Everyone signs in again once (R-03).** Access tokens are now tied to a session stored in
  the database, and tokens from earlier builds or from `backend` are no longer accepted.
- **Check the rate limits (R-01)** for your largest office or gateway: see the table below.

Other changes:

- **Rate limits (R-01)** are counted per user for signed-in requests, so colleagues behind one
  office, VPN or carrier address no longer share an allowance. Only anonymous requests (login,
  token refresh, crash reports) are still counted per address. Rejections are logged as one
  line per client plus a per-minute summary. The health check accepts no request body and has
  its own limit of 60/min per address.
- **No account-wide login lock (R-02).** Five wrong passwords from one address still lock that
  address out of the account. Wrong passwords from many addresses now only slow logins for
  the account down (to at most 5 seconds); the correct password keeps working, and a warning
  is logged at 50 failures: `failed logins for j***@example.com from several addresses`.
- **Logout is now stored in the database (R-03):** it ends the session on every instance and
  survives restarts. So do "sign out everywhere" and a password reset.
- **Activities (R-04):** only the creator, the "assigned by" person or an admin can edit or
  cancel an activity (also through the status route) or reopen a cancelled one; only the
  creator or an admin can change assignees, watchers, escalators or "assigned by". Assignees
  can still complete, reopen a completed activity, postpone and comment, as in the app.

## Changes in the 2026-12-15 build

That build fixed the findings in *TickTrack application-api: Rescan of build 2026-12-14*
(N-01 to N-09).

Changes from that build that need action at deployment:

- **Signing secrets are enforced (N-06).** With `NODE_ENV=production` the service **refuses to
  start** if `JWT_SECRET` or `REFRESH_TOKEN_SECRET` is shorter than 32 characters, or if both are
  the same. Generate new values with `openssl rand -base64 48`. Since the 2026-12-17 build they
  no longer need to match `backend` (see above). Changing them signs every user out once.
- **Rate-limit at the reverse proxy (N-02).** See *Reverse proxy* below.
- **Run the token clean-up (N-03)** if not done after the previous build: *After deployment* below.

Other changes:

- **Login lock-out (N-01)** no longer writes to the database and no longer affects signed-in users.
  5 wrong passwords lock that account **from that client address** for `LOGIN_LOCK_MINUTES`; 50
  wrong passwords from any address lock the account for everyone for the same time. The count
  starts again when a lock ends. Lock state is in memory: it resets on restart and is per instance.
- **Bad requests (N-02):** malformed JSON returns 400 and too-large bodies 413 (previously 500).
  They are logged as one-line warnings and not written to `ErrorLog`. A per-address limit
  (`PRE_PARSE_RATE_LIMIT_PER_MIN`, default 120/min) applies before the body is read.
- **Tokens (N-03, N-06):** refresh tokens stored in plain text by older builds no longer work.
  A password change, in the app or in the web admin, ends all older sessions of that user. A
  refresh token can no longer be used as an access token.
- **Tasks (N-04):** a task's milestone, change request, sprint and predecessor must belong to the
  task's project.
- **Data scope (N-05):** users with "department" scope but no department see only their own data.
- **Voice notes (N-07):** count towards the daily upload allowance; only the uploader, admins and
  users who can see the activity can play them; notes not attached to any activity are deleted
  after `VOICE_ORPHAN_HOURS` (48).
- **Staff list (N-08):** role names are shown only to ADMIN and HR.
- **Build (N-09):** no source maps in `dist/`; unused `sanitize-html` removed.

## Changes in the 2026-12-14 build

That build fixed the findings in *TickTrack application-api: Security findings and
remediation* (assessment of 10 December 2026): F-01 to F-16, D-01 and S-01 to S-03.
`README.md` maps each finding to the code. `npm audit --omit=dev` reports 0 vulnerabilities.

Changes from that build that affect operations or users:

- **Binds to `127.0.0.1` by default** (F-09), no longer to all interfaces. If the reverse proxy is
  not on the same host, set `HOST` to the server's private interface address.
- **Swagger (`/api/docs`) is off in production** (F-11). Set `SWAGGER_ENABLED=true` only for
  internal use.
- **CORS:** origins are never reflected. With `FRONTEND_URL` empty, production allows no
  cross-origin browser calls. The mobile app is not affected.
- **Login lock-out is now a 15-minute timed lock** (F-06) instead of deactivating the account.
  Accounts deactivated by the old lock-out stay inactive: reactivate them from the web admin.
  All login failures return the same message: "Invalid email or password".
- **Tokens:** access tokens default to 1 hour (`JWT_EXPIRES_IN`). The user is re-checked on every
  request, so deactivated users lose access within 30 seconds. New routes `POST /api/v1/auth/refresh`
  and `POST /api/v1/auth/logout`.
- **Cookies are no longer issued** unless `AUTH_COOKIES_ENABLED=true` (the app uses Bearer tokens).
- **The database schema is never changed at start-up** (D-01). The `AUTO_CREATE_TABLES` routine is
  gone, so this service only needs data read/write rights.
- **Uploads** accept an allow-list of document, image and audio types, checked by file content.
  Per-user daily limit: `FILE_UPLOAD_DAILY_MB` (default 500).
- **Server errors (5xx)** return a generic message with a `correlationId`. Search the logs or the
  `ErrorLog` table for that id.
- **Behaviour changes for users:**
  - Deleting a list in the app only hides it; it never deletes a project.
  - Tasks can be edited only by their creator, an assignee, the project PM or an admin. Deletion
    is limited to the creator, the PM or an admin.
  - Timesheets can be read and edited only by their owner, and read by their approvers.
  - "Assigned by" on an activity can only be yourself or your reporting authority.
  - Attendance uses the time zone of the user's location (or shift location) instead of the phone's.

## Requirements

- Node.js 22 LTS (Node 20 or later is required by nodemailer 10)
- Linux x64 with OpenSSL 3 (Ubuntu 22.04+, Debian 12+, RHEL/Oracle/Rocky 9, Amazon Linux 2023, Alpine 3.17+)
- Network access to the same PostgreSQL database the `backend` service uses
- A reverse proxy (nginx or similar) in front of the service for HTTPS

## Package contents

| Path | Purpose |
|---|---|
| `dist/` | Compiled app. Entry point: `dist/main.js` |
| `package.json`, `package-lock.json` | Production dependencies only |
| `prisma-client/` | Pre-generated database client with Linux engines; installed by `scripts/install-prisma-client.js` during `npm ci` |
| `prisma/schema.prisma` | Copy of the `backend` schema the client was generated from (reference only) |
| `BUILD-INFO.json`, `SHA256SUMS.txt` | Build record and file checksums |
| `tests/` | Security regression tests and the report of the run for this build |
| `.env.example` | Every environment variable the app reads, with comments |
| `uploads/` | Empty folder for voice-note uploads |
| `scripts/security/f04-scrub-stored-credentials.sql` | One-off clean-up of credentials already stored in the logs (see below) |
| `scripts/security/f04-step2-revoke-refresh-tokens.sql` | Signs out every session; run after the password reset (see below) |
| `README.md` | Service rules and the finding-to-code map |

## Install and run

```bash
sha256sum -c SHA256SUMS.txt               # optional: verify the package
SCARF_ANALYTICS=false npm ci              # production dependencies + the shipped database client
# set the environment variables (see below)
node dist/main.js
```

Run `node dist/main.js` directly or under a process manager, e.g.
`pm2 start dist/main.js --name application-api`.
Start `node dist/main.js` directly: the package has no npm start scripts.

- Listens on `HOST:PORT`, default `127.0.0.1:4002`
- API base path: `/api/v1`
- Health check: `/api/v1/health`. After starting, `curl -I http://127.0.0.1:4002/api/v1/health` should return `200`

## Environment variables

Set them in the server or process-manager config, or copy `.env.example` to `.env.production`
(loaded when `NODE_ENV=production`) or `.env` next to `package.json` and fill in every value.
Variables already set in the process environment take priority over the file.

| Variable | Notes |
|---|---|
| `DATABASE_URL` | **Same database as `backend`.** Use a role with data read/write only, no DDL |
| `NODE_ENV` | `production` |
| `PORT` | Default `4002` |
| `HOST` | **New.** Default `127.0.0.1`. Set a private address only if the proxy runs on another host |
| `TRUST_PROXY` | **New.** Default `loopback` in production. Hop count or proxy address list otherwise |
| `JWT_SECRET`, `REFRESH_TOKEN_SECRET` | **Own values for this service**, different from `backend` (they must match `backend` only with `ACCEPT_BACKEND_TOKENS=true`). In production: 32+ characters and different from each other, or the service will not start |
| `JWT_EXPIRES_IN`, `REFRESH_TOKEN_EXPIRES_IN` | Defaults `1h` and `7d` |
| `SESSION_MAX_AGE_DAYS` | A session ends this many days after sign-in, however often it is refreshed. Default `30`. Must be at least `REFRESH_TOKEN_EXPIRES_IN`, or the service will not start |
| `SESSION_MAX_PER_USER` | Sessions of this service one user may hold; signing in beyond it ends the oldest. Sessions written by `backend` are not counted. Default `10` |
| `LOGIN_LOCK_MINUTES` | Lock length after 5 wrong passwords from one address; also the window for the account-wide slow-down. Default `15` |
| `PRE_PARSE_RATE_LIMIT_PER_USER_PER_MIN` | **New.** Signed-in requests per minute per user. Default `240` |
| `PRE_PARSE_RATE_LIMIT_PER_MIN` | Anonymous requests per minute per **client address** (login, refresh, crash reports). Default now `300`. Everyone behind one office, VPN or carrier address shares it: set it above that office's peak (e.g. staff count × 3) |
| `AUTH_RATE_LIMIT_PER_MIN` | Login requests per minute per client address, and refresh requests per minute per session. Default `20`. **Size it for the largest office or gateway**: the devices behind it that sign in in the same minute share it |
| `ACCEPT_BACKEND_TOKENS` | **New.** Default `false`: only tokens issued by this service are accepted. `true` also accepts tokens from `backend`, which this service cannot revoke |
| `AUTH_COOKIES_ENABLED` | **New.** Default `false`. Only for browser clients |
| `COOKIE_SECURE`, `COOKIE_SAME_SITE` | Only used when cookies are enabled. `true` / `lax` |
| `FRONTEND_URL` | Allowed browser origins, comma-separated. Empty = none in production |
| `SWAGGER_ENABLED` | **New.** Default off in production |
| `APP_DEFAULT_TIME_ZONE` | **New.** Fallback attendance time zone. Default `Asia/Kolkata` |
| `UPLOAD_DIR`, `MAX_FILE_SIZE_MB` | Voice notes are stored on disk under `UPLOAD_DIR/activity-voice` |
| `FILE_UPLOAD_DAILY_MB` | Per-user daily upload limit, attachments and voice notes together. Default `500` |
| `VOICE_ORPHAN_HOURS` | **New.** Unused voice notes are deleted after this many hours. Default `48` |
| `VOICE_CLEANUP_ENABLED` | **New.** Default `true`. With several instances sharing `UPLOAD_DIR`, keep it on for one only |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET` | File attachments |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `FROM_EMAIL` | Notification emails |
| `AUTO_CREATE_TABLES` | **Removed.** No longer read |

## Reverse proxy

- Forward to `http://127.0.0.1:4002`.
- **Overwrite** `X-Forwarded-For` rather than appending to it, e.g. in nginx:
  `proxy_set_header X-Forwarded-For $remote_addr;`
- Firewall port `4002` so it is not reachable from outside the host.
- Do not expose `/api/docs` publicly.
- **Rate-limit requests (N-02, R-01)** and cap the body size, so floods are stopped before Node
  reads them. The proxy only sees addresses, so set the rate above the peak of your largest
  office or gateway. nginx example:

  ```nginx
  # http { } block
  limit_req_zone $binary_remote_addr zone=ticktrack:10m rate=10r/s;

  # server { } / location block for this API
  client_max_body_size 30m;            # uploads; JSON bodies are capped at 256 KB by the app
  limit_req zone=ticktrack burst=40 nodelay;
  limit_req_status 429;
  ```

## After deployment: one-off security steps (finding F-04)

Earlier builds wrote login passwords in plain text to the `AuditLog` table, and refresh tokens
were stored verbatim. This build stops that. To remove what is already stored:

1. Deploy this build first.
2. Back up the database. Restrict access to the backup: it contains the old data.
3. Run `scripts/security/f04-scrub-stored-credentials.sql` once, e.g.
   `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/security/f04-scrub-stored-credentials.sql`
4. Force a password reset for all users who used the mobile app (at least all administrators),
   then run `scripts/security/f04-step2-revoke-refresh-tokens.sql` (N-03). It signs out every
   session, web and mobile:
   `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/security/f04-step2-revoke-refresh-tokens.sql`
5. Restrict read access to the `AuditLog` and `ErrorLog` tables.

## Important

- **Never run `prisma migrate` for this service.** The `backend` service owns all database migrations.
  Deploy `backend` first whenever it ships a migration.
- **Keep `UPLOAD_DIR` on persistent storage** (a mounted volume) so voice notes survive redeploys.
  If you run more than one instance, they must share this folder.
- This service runs no scheduled jobs. Those run only in `backend`. Log retention for
  `AppCrashLog` / `ErrorLog` and for expired `RefreshToken` rows has to be scheduled there. Unused voice notes are removed by this
  service itself (N-07).
- Sessions are stored in the database (`RefreshToken` table), so logout and password resets
  apply to every instance and survive restarts (other instances notice within 15 seconds).
  The login lock-out counters, rate-limit counters and daily upload quotas are still per
  instance and reset on restart: with several instances, each limit applies per instance.
