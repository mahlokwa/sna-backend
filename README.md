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
```

The booking migration requires the existing app schema, adds persistent instructor availability and normalized-name uniqueness, and converts confirmed to accepted. It stops on existing empty/duplicate normalized learner names without merging/deleting records. MySQL DDL is not transactional; scripts are rerunnable, but there is no down migration. Original incorrect balances are not repaired.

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

- Compare the representative baseline to the actual staging MySQL version/schema, collations, defaults, indexes, SQL modes and InnoDB engines. Verify backup/restore and migration permissions there.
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

Before rollout: compare the actual schema, back up and apply both migrations with writers stopped; verify Railway certificate/hostname TLS, Render proxy/IP handling and health checks, Vercel API URL/CORS/HTTPS, and Resend sender verification/delivery. Review failed jobs and arrange pruning. No hosted tests or production migrations are authorized by this document. HOSTED-STAGING.md describes an optional separate environment, currently deferred by the owner.
