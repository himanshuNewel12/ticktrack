# application-api

NestJS API for the TickTrack mobile app (`../application`). It is a separate service from `../backend`
but uses **the same PostgreSQL database and tables**.

## Rules

- **Schema:** `prisma/schema.prisma` is a copy of `backend/prisma/schema.prisma`. The backend owns all
  migrations. Never run `prisma migrate` here. After a backend migration, run `npm run prisma:sync`.
- **No cron jobs:** activity recurrence, reminders and other scheduled jobs run only in the backend.
  Do not add `ScheduleModule` or `@Cron` here, or every job would run twice against the shared DB.
- **Auth:** `JWT_SECRET` / `REFRESH_TOKEN_SECRET` must match the backend.
- **Shared endpoints** (also used by `frontend/`) are copies of backend code. A business-logic fix in
  `auth`, `activities`, `attendance`, `timesheets`, `tasks`, `users`, `projects`, `task-type-master` or
  `notifications` services must be applied in both places.

## Endpoints

Only in application-api (removed from backend):

- `GET /auth/me`, `PUT /user-alerts/push-token`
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
npm run start:dev      # http://localhost:4002/api/v1  (docs: /api/docs)
npm run build
npm run prisma:sync    # after a backend schema migration
```
