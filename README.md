# SNA backend: staging preparation

## Current infrastructure

Node/Express and mysql2 now use MySQL InnoDB for staff and learner sessions, shared rate limits, and recovery-email jobs. No Redis is required. Runtime routes inject persistent stores; the Map fallback in auth factories is only for isolated tests. Use MySQL 8.0+ (`FOR UPDATE SKIP LOCKED` is used by the queue).

- Sessions: only SHA-256 token hashes are stored. Idle expiry is 20 minutes and absolute expiry 8 hours. Each request rechecks current active status/role. Logout deletes the shared row; an already-running request may finish, but subsequent requests across instances are denied. Backend restarts no longer discard sessions. Keep hosts' clocks synchronized.
- Rate limits: hashed, namespaced keys and atomic InnoDB upserts. Limits apply across processes and restarts. Store failures return 503, never bypass the limiter/auth checks.
- Recovery: every valid email request persists a job without an account lookup, then returns the same 202 body. Unknown addresses are also queued. Storage failure returns the same generic 503 regardless of account existence. A worker looks up the stored address, sends, and retries failures with exponential backoff (30/60/120/240 seconds, 5 attempts total). Jobs have 2-minute leases and fencing tokens; a crashed worker's lease can be reclaimed. No tokens or provider error payloads are stored in job rows.
- Delivery is at-least-once. Stable per-job/customer Resend idempotency keys reduce duplicates within Resend's 24-hour retention window: https://resend.com/changelog/idempotency-keys . Verify provider behavior in hosted staging; do not claim unlimited exactly-once email delivery.

## Run and migrate

Install `npm ci`; configure values privately from `.env.example`. API and recovery consumer: `npm start` (or `node server.js`). The consumer starts immediately, polls every second when idle, and drains ready jobs using the existing MySQL leases and retries. Optional standalone consumer: `npm run worker:recovery`, sharing the same database and mail configuration; it is not required for the API to send recovery emails. Both entrypoints stop claiming on SIGTERM/SIGINT, wait for active work, then close the pool. A 25-second shutdown deadline leaves interrupted jobs recoverable after their lease expires. Run `npm run prune:security` on a schedule: it removes expired sessions/counters and finished email jobs older than seven days. Monitor failed jobs before pruning. Failed jobs are terminal after five attempts; operators must review and deliberately requeue if appropriate. Do not log email tokens or authorization headers.

Before deploying new code, back up the target database and stop writers for the booking migration. Run in this order:

```sh
npm run migrate:booking-updates
npm run migrate:security
npm run migrate:slot-availability
npm run migrate:active-booking-slots
```

The booking migration requires the existing app schema, adds persistent instructor availability, a non-unique normalized-name review index and the registration_requests table, and converts confirmed to accepted. Existing same-name learners are preserved; the former unique_registration_name index is removed if present. MySQL DDL is not transactional; scripts are rerunnable, but there is no down migration. Original incorrect balances are not repaired.

The additive security migration creates `auth_sessions`, `auth_rate_limits`, and `recovery_email_jobs`. The migration user needs CREATE/ALTER/UPDATE privileges; the runtime user needs only the application tables' necessary DML privileges. No migration runs automatically at server startup. Existing in-memory sessions from the older version cannot be imported; users sign in once after rollout, then new sessions persist.

## Representative schema and local rehearsal

`tests/fixtures/representative-schema.sql` is reconstructed from application queries, with InnoDB, foreign keys, DECIMAL money, and the legacy confirmed status. It is **not** an export of the actual Railway schema. Use it only in an empty synthetic database, never on an existing app database. Compare actual staging schema/indexes/constraints before rollout.

No hosted staging configuration was found locally. Real-MySQL tests require an explicit isolated Unix socket whose path matches `/tmp/sna-mysql*/mysql.sock` (or `/private/tmp/...`). They create a fresh `sna_test_<timestamp>_<pid>` database, seed synthetic records, run migrations twice, start local backend/worker processes, then delete only that generated database. They never accept a remote DB_HOST as a test target. No real API key is used; test mail goes to a loopback HTTP sink.

```sh
# Initialize/stop/clean up an isolated local MySQL instance and run ALL tests:
MYSQLD_BIN=/path/to/mysqld npm run test:local-mysql
# Run normal tests (MySQL rehearsal is skipped if the socket is absent):
npm test
# Run the real database rehearsal against an already-started isolated local mysqld:
MYSQL_TEST_SOCKET=/tmp/sna-mysql.YOUR_DIRECTORY/mysql.sock npm run test:mysql
# Include the rehearsal in the full test suite:
MYSQL_TEST_SOCKET=/tmp/sna-mysql.YOUR_DIRECTORY/mysql.sock npm test
```

The rehearsal checks real bcrypt and CUST-token login, sessions across API processes/restart, shared logout revocation, concurrent cross-process rate limits, persistent OFF, concurrent booking retries, conflicting Accept/Reject, single refunds, duplicate paid registration retries, and durable email retry/lease reclamation using a local mail sink. See STAGING-RESULTS.md for actual results and verification limits.

## Access policy

| Endpoint group | Access |
| --- | --- |
| Learner registration / token recovery | Public, rate limited. Anonymous registration cannot claim payment or choose prices. |
| Staff login / learner token verification | Public, rate limited; exchange password/CUST token for a scoped bearer session. |
| Generic booking window / vehicle availability | Public; no learner identity. |
| Staff administration/list/register/role/delete | Employer only; existing active employer needed to add staff. No bootstrap backdoor. |
| Instructor availability / schedule / decisions | Signed-in instructor's own records. Booking ownership checked under transaction lock. |
| School-wide bookings / status administration | Employer only. |
| Customer search; payment record/recent | Authenticated staff, both roles, supporting office workflows. |
| Customer lists/archive/delete; all payments | Employer only. |
| Customer details / payments by learner or ID / booking history / balance | Staff, or the owning learner. Credential fields and learner-facing internal payment notes are omitted. |
| Learner creation/cancellation/day availability | Learner session only; identity comes from session. Conflicting submitted IDs are rejected. |

Bearer tokens are kept per-tab in frontend sessionStorage. Sensitive responses are no-store. Deactivated/deleted staff or archived/deleted learners lose access on the next request. Logout revokes the session, and inactivity logout also clears local profile data. Every staff action is authorized server-side; localStorage profile data has no authority.

## Booking rules and confirmed prices

Only tomorrow in South African time is open, including Sundays. Each instructor's saved ON/OFF controls new bookings on their vehicles. Available Bookings shows today's pending lessons only; historical requests are retained. Pending can be accepted/rejected; accepted can be completed/cancelled. Reject/cancel returns one reserved lesson once, transactionally. Terminal records cannot be reopened. Duplicate normalized full names are blocked, including two different people sharing the same name, per the requested rule.

User confirmed these prices on 24 November 2026:

| Package (Code 8, 10, or 14) | Standard | Staff-selected special | Driving entitlement |
| --- | --- | --- | --- |
| Driving | R3,000 | R2,000 | 20 lessons |
| Driving + learner's component | R3,500 | R2,500 | 20 lessons + R500 learner's component |

Driving price per lesson is R150 standard / R100 special. Prices are computed on the server; only authenticated staff can select the special or record payment. Payment recorder comes from the session. Other financial work (audit ledger, staff attribution by stable ID instead of display name, payment idempotency beyond registration, and report pagination) remains separate.

## Hosted staging / Render checks still required

- Verify the supplied live-schema fixture against the target MySQL version/schema, collations, defaults, indexes, SQL modes and InnoDB engines. Verify backup/restore and migration permissions there.
- Deploy API and recovery worker against the SAME staging database. Verify connectivity limits, TLS for hosted MySQL, least-privilege credentials, worker health, graceful restarts, alerts, dead-letter review and scheduled pruning. Registration welcome email is still best-effort; durable recovery is available if that email fails.
- `PORT` is honored and the API binds `0.0.0.0`; `FRONTEND_ORIGIN` must be the exact intended frontend origin and React `REACT_APP_API_URL` must point at staging. Verify preflight and Authorization forwarding from the real browser origin.
- Set `TRUST_PROXY_HOPS` only after checking the actual proxy chain. Verify separate client IPs and spoofed X-Forwarded-For cannot evade limits. Local tests do not prove hosted proxy trust.
- Verify HTTPS redirects/TLS and no mixed content on the frontend/API, secure secret management, and XSS defenses for sessionStorage tokens.
- Test real Resend sender-domain configuration, sandbox recipient delivery, timeouts, idempotency, retry/monitoring. Loopback mail tests prove application retry behavior, not deliverability.
- Rehearse API/worker rolling deploys, cross-instance logout, database outage fail-closed behavior, connection pool sizing, and recovery under actual hosting load.

References: https://render.com/docs/web-services and https://render.com/docs/faq . No production Railway, Render or Vercel settings or databases were changed. The old handoff ZIP is historical and has not been regenerated.

## Hosted-readiness follow-up

See HOSTED-STAGING.md for a Vercel-preview / separate Render API-and-worker setup. No hosted staging target has yet been identified. `/health/live` checks the process; `/health/ready` verifies database access and required migration tables/columns, returning a generic 503 on failure. Configure Render's HTTP health-check path to `/health/ready` on the staging service only.

`DB_TLS=true` enables verified TLS and hostname checks; optional `DB_SSL_CA` supplies provider CA PEM. Invalid TLS/pool/proxy settings fail configuration. Pool/queue/connect-timeout limits are explicit in `.env.example`. Hosted certificate trust, proxy chain, origin and HTTPS still require real staging checks; local tests do not prove those conditions.

## Existing hosting, no additional service

The current Render Free web service can run the API and consumer with `node server.js`; no extra worker subscription is needed. Free-service sleep pauses processing. Pending jobs remain in MySQL and resume when the service wakes, so this does not guarantee prompt delivery during sleep or outages. Polling and email requests still consume existing database/network quotas.

Before rollout: compare the actual schema, back up and apply all four migrations with writers stopped; verify Railway certificate/hostname TLS, Render proxy/IP handling and health checks, Vercel API URL/CORS/HTTPS, and Resend sender verification/delivery. Review failed jobs and arrange pruning. No hosted tests or production migrations are authorized by this document. HOSTED-STAGING.md describes an optional separate environment, currently deferred by the owner.

## Slot availability and instructor history

Run `npm run migrate:slot-availability` after the earlier two migrations, before starting this revision. It creates `instructor_slot_availability` with a unique instructor/date/start-time key. Missing overrides mean ON. The old instructor-wide `booking_enabled` column is retained but ignored; previous global OFF settings no longer close slots. Review this behavior before a rollout. Existing bookings and lesson balances are not changed by this migration.

Instructors can GET `/api/staff/:staffId/booking-availability?date=YYYY-MM-DD` and PUT the same path with `{date,time,enabled}` (time is 24-hour HH:MM). Dates are tomorrow through seven days ahead in Africa/Johannesburg; 30-minute starts run 07:00 through 17:00. Instructor authentication and ownership are mandatory. A shared instructor row lock serializes closure with new bookings. Closing a booked slot leaves its booking untouched. Learner creation remains tomorrow-only and checks closures under the same transaction lock. Calendar and vehicle availability also exclude closed slots.

`GET /api/bookings/instructor/:instructorId?view=today|upcoming|past|archive` returns all statuses for the signed-in instructor only. Today is the South African date; Upcoming is later dates; Past is earlier dates in the current month; Archive is dates before the current month. Archive is a read-only date classification, not deletion or a scheduled data move. Month/year boundaries update automatically as dates change.

The fourth migration (`scripts/migrate-active-booking-slots.js`) replaces `unique_truck_slot` with a generated nullable active marker and `unique_active_truck_slot`. Cancelled/rejected rows remain as history and release their slot; other statuses still reserve it. Stop writers for migrations. Application rollback alone does not restore the old constraint: new historical duplicates can prevent recreating it. Use a separately approved backup/restore plan. Shared names, phone numbers and email addresses are allowed. The first migration now replaces strict name uniqueness with request-ID retry protection; existing matching-name records do not block it.

## Registration retries and shared names

`POST /api/customers` requires a client-generated UUID v4 `requestId`. A tab retains the ID in sessionStorage across network errors, timeouts and reloads; it clears the ID after a confirmed success or an explicit separate-attempt action. No learner details or tokens are stored with that ID. Retry the original details; changing details after an uncertain outcome must not silently start a new attempt.

The backend hashes the submitted details (stable key order) together with the authenticated staff ID, or anonymous identity for public registration. In one InnoDB transaction it reserves the request ID, creates the learner and optional paid-in-full payment, and saves the original response. Concurrent matching retries return the same HTTP 201 body and booking token. A reused ID with different details or staff identity is rejected; failed transactions leave no learner, payment or request reservation. Retain registration_requests rows to preserve retry protection; do not prune them as session data. Runtime access needs SELECT/INSERT/UPDATE on this table. Initial registration email is sent only on creation; the existing durable recovery flow remains available if that initial email fails.

Names, phone numbers and email addresses are not learner identity keys. Distinct request IDs may create learners sharing all three. The normalized name index is non-unique; the signed-in employer customer list displays `matchingNameReview` for matching names, including older records. This flag is not exposed on learner profiles or public registration responses. No automatic merges or deletion occur. Recovery to a shared email continues to send the tokens for active learners associated with that mailbox.

Rerun the revised first migration even on a local schema that previously applied strict uniqueness; it removes `unique_registration_name`, backfills the review key, adds its non-unique index and creates registration_requests. The four command names/order above remain unchanged. Frontend and backend must be released together because older clients do not supply requestId. Stop writers during migration and obtain separate authorization for production operations.

Production backup and offline restore procedure (review only): [BACKUP-RESTORE-REVIEW.md](BACKUP-RESTORE-REVIEW.md). The 30 November MySQL 9.7.4 download attempt timed out; exact-version testing remains pending. See [ROLLOUT-CHECK.md](ROLLOUT-CHECK.md) for evidence.

## Rollout write pause (local preparation)

`MAINTENANCE_MODE=true` blocks every `/api` request with HTTP 503 before session/authentication writes, while leaving read-only health endpoints available. It also prevents both embedded and standalone recovery workers from starting. Set an optional `MAINTENANCE_OPERATOR_KEY` to 32 random bytes encoded as 64 hex characters, stored privately; only controlled checks send it in `X-SNA-Maintenance-Key`. Existing authentication/role/ownership checks still apply. Never put this key into a frontend build, URL, repository or log. Without a key the API remains closed to everyone.

Environment changes require a deploy/restart; they do not stop older processes. At the approved window, first suspend the OLD Render service through an authenticated supported control, verify all instances/writers have stopped and any in-flight writes drained, then take the fresh rollback backup. Do not rely on this new guard before the old process is stopped. Apply migrations only after verifying the backup. Deploy the new backend in maintenance mode and the matching frontend, and run controlled live checks while public access stays closed. Existing direct database writers must also be stopped.

Before reopening, keep maintenance enabled on any failure and notify the owner; do not restore production automatically. Reopening requires a new deployment/restart with MAINTENANCE_MODE=false and a deliberate check that public requests and the recovery worker resume. Disabling maintenance is not a timer action. Never reopen merely because the scheduled window ended. Render's built-in maintenance mode is paid-only; this guard does not change plans.
