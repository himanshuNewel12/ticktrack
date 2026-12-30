# application-api

NestJS API for the TickTrack mobile app (`../application`). It is a separate service from `../backend`
but uses **the same PostgreSQL database and tables**.

## Rules

- **Schema:** `prisma/schema.prisma` is a copy of `backend/prisma/schema.prisma`. The backend owns all
  migrations. Never run `prisma migrate` here. After a backend migration, run `npm run prisma:sync`.
- **No cron jobs:** activity recurrence, reminders and other scheduled jobs run only in the backend.
  Do not add `ScheduleModule` or `@Cron` here, or every job would run twice against the shared DB.
- **Auth:** `JWT_SECRET` / `REFRESH_TOKEN_SECRET` must match the backend.
- **Every route needs a token** (global `JwtAuthGuard`) unless marked `@Public()`, and every
  handler should declare `@Permissions(...)`. Services check ownership (see below).
- **Schema:** this service never changes the schema at runtime; the old `ensureSchema` /
  `AUTO_CREATE_TABLES` start-up routine was removed (finding D-01). Give it a database role with
  data read/write only (no DDL).
- **Shared endpoints** (also used by `frontend/`) are copies of backend code. A business-logic fix in
  `auth`, `activities`, `attendance`, `timesheets`, `tasks`, `users`, `projects`, `task-type-master` or
  `notifications` services must be applied in both places.

## Endpoints

Only in application-api (removed from backend):

- `GET /auth/me`, `POST /auth/refresh`, `POST /auth/logout`, `PUT /user-alerts/push-token`
- `POST /activities/voice`, `GET /activities/voice/:file`, `GET /activities/watching`,
  `GET /activities/escalations`, `PATCH /activities/:id/escalate`
- `/lists/*`, `/files/*`, `/app-crash-logs/*`

Also in backend (shared with the web frontend):

- `POST /auth/login`
- `GET /user-alerts`, `PATCH /user-alerts/:id/read`, `PATCH /user-alerts/mark-all-read`
- `GET /users/assignable`, `GET /projects`, `GET /task-type-master`
- `GET /tasks`, `PATCH /tasks/:id`, `DELETE /tasks/:id`
- `POST /timesheets/weekly`, `GET /timesheets/:id`, `POST /timesheets/:id/entry`, `DELETE /timesheets/entry/:entryId`
- `GET /attendance/today`, `POST /attendance/check-in`, `POST /attendance/check-out`, `GET /attendance/summary`
- `/activities`: mine, assigned, recurring (list/create/update/cancel), create, get, update,
  postpone, complete, cancel, status, remark

## Commands

```bash
npm install            # also runs prisma generate
cp .env.example .env.development   # fill in, same DATABASE_URL as backend
npm run start:dev      # http://localhost:4002/api/v1  (docs: /api/docs, not served in production)
npm run build
npm run prisma:sync    # after a backend schema migration
npm test               # includes the regression tests in src/security/
npm run release        # client package in release/application-api/ (see R-05, T-03)
```

## Security model (assessment of 10 December 2026)

Every finding in `TickTrack_Findings_and_Remediation.docx` maps to code:

| Finding | Where | Behaviour |
|---|---|---|
| F-01 | `lists/` | `DELETE /lists/:id` only hides a list for the caller; no project data is ever deleted. `GET /lists` shows only projects the user manages, created or is allocated to. |
| F-02 | `tasks/` | `PATCH /tasks/:id`: admin, project PM, creator or assignee. `DELETE`: admin, project PM or creator. Moving a task needs access to the target project; scoping applies to `parentId` / `projectId` queries. |
| F-03 | `timesheets/` | The weekly timesheet is always the caller's (body `userId` ignored). Entries can be added/removed only on your own timesheet (or by admin); reads also allow the approver and the `WORKFORCE_TIMESHEET_VIEW` scope. |
| F-04 | `common/redact.ts`, interceptor, Prisma audit | Credentials redacted from AuditLog / ErrorLog; `/auth/*` bodies never stored; refresh tokens stored as SHA-256. Clean old rows with `scripts/security/f04-scrub-stored-credentials.sql`. |
| F-05 | `files/` | Signed URLs only for your own uploads or attachments on activities you can see; keys must be under `users/`; downloads forced to `attachment`. |
| F-06 | `auth/lockout.ts` | 5 wrong passwords = 15-minute lock (`LOGIN_LOCK_MINUTES`, see N-01), never deactivation. One generic login error; constant bcrypt work; 10/min login throttle per client. `/users/assignable` needs `ACTIVITY_VIEW`. |
| F-07 | `main.ts`, `auth.config.ts` | No origin reflection; cookies off unless `AUTH_COOKIES_ENABLED=true`; SameSite defaults to `lax`; cookie sessions need `X-Requested-With` on writes. |
| F-08 | `jwt.strategy.ts` | User re-checked on every request (30 s cache): inactive / locked users rejected, role and permissions read from the DB. HS256 pinned; tokens carry `jti` and `iss`; 1 h default lifetime; rotating refresh; logout revokes. |
| F-09 | `main.ts` | Binds to `HOST` (default `127.0.0.1`); `TRUST_PROXY` defaults to `loopback` in production. |
| F-10 | `app-crash-logs/`, exception filter | Crash identity comes from the token (anonymous otherwise); `extra` capped at 4 KB / depth 4. ErrorLog bodies capped and redacted; 401/403/404/429 not persisted. |
| F-11 | `main.ts` | Helmet registered first; Swagger off in production unless `SWAGGER_ENABLED=true`. |
| F-12 | exception filter, `rbac.guard.ts` | 5xx returns a generic message plus `correlationId` (also in the server log and ErrorLog). 403s do not name roles or permissions. |
| F-13 | `files/file-types.ts`, voice service | Extension allow-list plus file-signature check; content type set by the server; multipart part/field limits; daily per-user quota (`FILE_UPLOAD_DAILY_MB`). |
| F-14 | `sensitive-data.interceptor.ts` | Cost and financial fields masked for everyone except ADMIN / HR. |
| F-15 | `attendance/`, `activities/` | Attendance time zone from the user's location or shift. "Assigned by" may only be the caller or their reporting authority. |
| F-16 | DTOs, `email.service.ts` | Typed bodies for lists and push token; `limit` clamped to 100; list state capped per user; every e-mail template value escaped by default. |
| S-01/02/03 | `package.json` | nodemailer 10, exceljs and the unused Excel import/export code removed, `@nestjs/mapped-types` pinned to 2.x. `npm audit --omit=dev`: 0 vulnerabilities. |

## Rescan of build 2026-12-14

| Finding | Where | Behaviour |
|---|---|---|
| N-01 | `auth/lockout.ts` | Lock-out is in memory, per account **and** client address (5 failures, `LOGIN_LOCK_MINUTES`), plus an account-wide limit of 50. Nothing is written to `User.failedAttempts`, so backend's permanent lock is never triggered from here. Signed-in sessions and refresh are not affected by a lock; the count restarts when a lock ends. |
| N-02 | `common/pre-parse-rate-limit.ts`, `common/body-parser-errors.ts` | Per-address limit (`PRE_PARSE_RATE_LIMIT_PER_MIN`, 120) runs before body parsing. Malformed JSON → 400, too large → 413, wrong charset/encoding → 415; never written to ErrorLog. Rate-limit at the proxy as well (see DEPLOY.md). |
| N-03 | `auth.service.ts`, `scripts/security/` | Refresh tokens are matched by SHA-256 only; plain-text rows no longer work. Clean-up: `f04-scrub-stored-credentials.sql`, password reset, then `f04-step2-revoke-refresh-tokens.sql`. |
| N-04 | `tasks.service.ts` | Milestone, change request, sprint and predecessor must belong to the task's project, also when a task is moved. |
| N-05 | `common/scope-resolver.service.ts` | DEPARTMENT scope with no department returns only the caller. |
| N-06 | `auth/`, `auth.config.ts` | Tokens carry a password fingerprint (`pwv`): a password change in either service ends older access and refresh tokens. Refresh tokens are refused as access tokens. Logout of a token without `jti` revokes everything issued before it. Production refuses to start with secrets under 32 characters or identical secrets. |
| N-07 | `activities/activity-voice.service.ts`, `common/upload-quota.ts` | Voice notes share the daily upload quota; playback only for admins, the uploader (24 h) or users who can see an activity using the note (else 404); unused notes deleted after `VOICE_ORPHAN_HOURS` (48). |
| N-08 | `users/` | `/users/assignable` returns role names only to ADMIN and HR. |
| N-09 | `tsconfig.build.json`, `package.json` | No source maps or declarations in `dist/`; `sanitize-html` removed. See R-05 for the Prisma CLI. |

## Rescan of build 2026-12-15

| Finding | Where | Behaviour |
|---|---|---|
| R-01 | `common/pre-parse-rate-limit.ts`, `common/rate-limit-identity.ts`, `app.module.ts` | Signed-in requests are counted per user (pre-parse `PRE_PARSE_RATE_LIMIT_PER_USER_PER_MIN`, 240; throttler 100/min). Anonymous requests per address (`PRE_PARSE_RATE_LIMIT_PER_MIN`, 300; login/refresh `AUTH_RATE_LIMIT_PER_MIN`, 20). Health: no body, 60/min per address. Rejections logged in aggregate (`common/throttle-log.ts`). |
| R-02 | `auth/lockout.ts` | No account-wide lock. From 10 failures (any address) each password attempt for the account is delayed (250 ms doubling, max 5 s); the right password still works. Warning logged at 50. The per-address lock (5) is unchanged. |
| R-03 | `auth/session.service.ts`, `jwt.strategy.ts`, `auth.service.ts` | Each login's `RefreshToken` row is the session; access tokens carry its id (`sid`) and are refused once the row is gone (logout, sign out everywhere, password reset): on every instance and after restarts, within 15 s. Refresh rotates the row in place. Tokens without `sid`/`pwv` (backend, older builds) are refused unless `ACCEPT_BACKEND_TOKENS=true`. Lock-out counters and upload quotas remain per instance. |
| R-04 | `activities/activities.service.ts` | Edit: creator, "assigned by" or admin. Changing assignees, watchers, escalators or "assigned by": creator or admin. Cancelling (any route) and reopening a cancelled activity: creator, "assigned by" or admin. Assignees can complete, reopen a completed one, postpone and comment. |
| R-05 | `scripts/release/`, `package.json` | `npm run release` builds, tests, generates the Prisma client for Linux and stages the package with `BUILD-INFO.json` (commit, source fingerprint, tests) and `SHA256SUMS.txt`. `prisma` is a dev dependency; the package ships the generated client and a production-only lockfile. |

## Rescan of build 2026-12-17

| Finding | Where | Behaviour |
|---|---|---|
| T-01 | `common/rate-limit-identity.ts` (`throttlerIdentity`), `auth/auth.controller.ts` | Token refresh with a valid refresh token is counted per session (`session:<sid>`), not per address. Login stays per address (`AUTH_RATE_LIMIT_PER_MIN`, size it for the largest office). The TickTrack app (`application/src/app-context.tsx`) now renews with the refresh token, falls back to the saved password only when the session is refused, and keeps the session on a 429. |
| T-02 | `auth/auth.service.ts`, `auth/auth.config.ts` | Refresh tokens carry `sid`. A valid but replaced refresh token for a live session ends the session and logs a warning. Sessions end `SESSION_MAX_AGE_DAYS` (30) after sign-in; refresh never extends past that. At most `SESSION_MAX_PER_USER` (10) sessions per user, oldest ended first; a sign-in also removes the user's expired rows. Refresh tokens from the 2026-12-17 build (no `sid`) still rotate once. |
| T-03 | `scripts/release/build-release.js`, `.github/workflows/application-api-release.yml` | The release is built and tested in `release/work` from a copy of the sources with a fresh `npm ci` and a cleaned environment; it stops if installed packages were modified by developer tooling or a tool attached to the test run. `--require-tag` refuses uncommitted or untagged sources. The CI workflow builds from `application-api-v*` tags, publishes the zip with a separate `.sha256` and a signed provenance attestation. |

## Rescan of build 2026-12-17-r2

| Finding | Where | Behaviour |
|---|---|---|
| U-01 | `auth/auth.service.ts` (`issueTokens`), `auth/auth.config.ts`, `main.ts` | The capped refresh token is signed with `expiresIn` in seconds up to the session end (a payload `exp` clashed with the module's default `expiresIn`: 500 from day 23). Sessions past the maximum age get 401; `SessionService` also ends access tokens at the session end. Start-up refuses `SESSION_MAX_AGE_DAYS` shorter than `REFRESH_TOKEN_EXPIRES_IN`. Tests sign through a signer configured like `AuthModule` (`security/session-table.fixture.ts`). |
| U-02 | `auth/auth.service.ts` (`refresh`) | Parallel refreshes with one token share one result; a repeat within 30 s on the same instance returns the same pair; on another instance it gets 401 without ending the session (last rotation read from `expiresAt` = rotation + refresh lifetime). After 30 s a replaced token ends the session. App: one refresh at a time; 5xx falls back to the saved credentials, 429/network keeps the session. |
| U-03 | `auth/auth.service.ts` (`pruneSessions`) | Cap and expiry clean-up only for rows whose token is a SHA-256 hash (written by this service); backend rows are neither removed nor counted. |
| U-04 | `.github/workflows/application-api-release.yml` | Delivery from CI from a tagged commit, with the `.sha256` and attestation. Requires the sources to be committed. |

Regression tests: `src/security/*.spec.ts` (`npx jest`).

No scheduled jobs run here, so retention for `AppCrashLog`, `ErrorLog` and expired `RefreshToken` rows has to be scheduled
in the backend. Orphaned voice notes are the one exception: the service removes them itself
(N-07) with an in-process timer, not a cron job.
