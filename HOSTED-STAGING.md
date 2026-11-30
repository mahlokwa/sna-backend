# Separate staging: Vercel frontend + Render backend + isolated MySQL

Staging means a test copy, not the live SNA application. No hosted staging target has been identified or created. This document prepares a reviewable setup; it does not authorize changing production.

## Keep three boundaries

1. A Vercel **preview** deployment for the React frontend, from a staging branch.
2. A separately named Render **staging API** and recovery worker, using the same reviewed backend revision.
3. A separate staging MySQL database/user. Use synthetic records, not a copy of learner or payment data. Do not reuse production DB_* credentials or production email recipients.

The integration rehearsal uses tests/fixtures/sna-live-schema.sql, copied from the supplied live SHOW CREATE TABLE definitions, with synthetic data only. It runs on local MySQL 8.4; the source reports MySQL 9.7.4. Do not load this CREATE TABLE fixture into an existing database.

## Backend (Render staging only)

- Install/build command: `npm ci`; start: `npm start`.
- HTTP health check: `/health/ready`. `/health/live` only confirms the process is responsive.
- `/health/ready` checks connectivity and references required migration columns/tables without reading personal records. It returns only `{ "status": "ready" }` or generic 503 `{ "status": "not_ready" }`; it does not verify every constraint/index or worker health.
- Configure DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD using staging credentials. Explicitly configure DB_TLS=true for hosted TCP after verifying the provider's TLS support/hostname. DB_SSL_CA may contain provider CA PEM when needed. Certificates AND server identity are verified; there is no option to disable verification.
- If the provider endpoint has no verifiable TLS, resolve the network/certificate setup before sending staging credentials through it. Local Unix-socket tests do not prove hosted TLS works.
- DB_POOL_LIMIT defaults to 10 per process and DB_QUEUE_LIMIT to 50. Count API replicas plus workers and leave capacity for maintenance. DB_CONNECT_TIMEOUT_MS defaults to 3000.
- FRONTEND_ORIGIN must be the exact approved Vercel preview origin, not a wildcard across all previews. A stable staging hostname avoids changes for every preview URL. React API URL and backend CORS origin are different values.
- Do not guess TRUST_PROXY_HOPS. After establishing the actual Render proxy chain, set the validated hop count and verify that forged forwarded headers cannot bypass rate limiting. No true/blanket trust is enabled by default.
- PORT is supplied by hosting; the API binds 0.0.0.0.

Run migrations manually against the identified staging database, with a backup and stopped writers:

```sh
npm run migrate:booking-updates
npm run migrate:security
npm run migrate:slot-availability
npm run migrate:active-booking-slots
```

Start the staging API only after migration succeeds. The API now runs the recovery consumer itself. An optional additional standalone worker starts with `npm run worker:recovery` and uses the same staging DB configuration. A separate worker service is not required. Use only a verified mail sandbox/approved test recipient. Do not configure TEST_MAIL_SINK on hosting; it is restricted to local tests.

Arrange scheduled `npm run prune:security` and alerts for failed email jobs. No schedules or hosted services have been created here. Do not treat the API health response as proof that the worker is running.

## Frontend (Vercel preview only)

- Use the frontend repository/staging branch with its current package/lockfile.
- Build command: `npm run build`; output directory: `build`.
- Set REACT_APP_API_URL to the HTTPS **staging** Render API in the Preview environment only. It is embedded at build time, so rebuild after changing it.
- Never place DB credentials, mail keys or session-store configuration in React environment variables.
- Check direct navigation/refresh of `/login`, `/custlogin`, `/bookings`, `/dashboard`, and `/Empdashboard` in the deployed preview. Configure the preview's SPA fallback if its framework settings do not already handle these paths.

## Hosted acceptance checklist

- Prove the selected database, API, worker and frontend are all staging before running any mutation.
- `/health/ready` returns 200 after migration and 503 on an unavailable/missing required database dependency.
- Real browser preflight and Authorization requests succeed from the approved Vercel origin; unapproved origins cannot read responses. CORS does not replace authentication.
- HTTPS works end-to-end at public URLs, with no mixed content or accidental production API URLs in the frontend bundle. Verify MySQL TLS separately.
- Two actual clients have distinct IP-based limits; spoofing X-Forwarded-For cannot change identity.
- Log in as synthetic employer/instructor/learner. Exercise role boundaries, booking ownership, logout and API rolling restarts with both instances active.
- Verify confirmed prices, tomorrow-only dates, accept/reject races, single refunds and registration retries using synthetic data.
- Verify sandbox email delivery, provider idempotency/retries, worker restart, failed-job monitoring, and retention cleanup.
- Confirm backups, rollback plan, pool limits and database outage behavior before any production rollout.

References: https://render.com/docs/health-checks and https://sidorares.github.io/node-mysql2/docs/examples/connections/create-pool .

The fourth migration (`scripts/migrate-active-booking-slots.js`) replaces `unique_truck_slot` with a generated nullable active marker and `unique_active_truck_slot`. Cancelled/rejected rows remain as history and release their slot; other statuses still reserve it. Stop writers for migrations. Application rollback alone does not restore the old constraint: new historical duplicates can prevent recreating it. Use a separately approved backup/restore plan. Shared names, phone numbers and email addresses are allowed. The first migration now replaces strict name uniqueness with request-ID retry protection; existing matching-name records do not block it.
