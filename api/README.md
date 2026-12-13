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
npm test               # includes src/security/security-findings.spec.ts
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
| F-06 | `auth/lockout.ts` | 5 wrong passwords = 15-minute lock (`LOGIN_LOCK_MINUTES`), never deactivation. One generic login error; constant bcrypt work; 10/min login throttle per client. `/users/assignable` needs `ACTIVITY_VIEW`. |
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

No scheduled jobs run here, so retention for `AppCrashLog`, `ErrorLog` and orphaned voice notes
has to be scheduled in the backend.
