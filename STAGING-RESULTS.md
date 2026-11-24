# Local staging rehearsal — 24 November 2026

## Environment and boundaries

No hosted staging configuration was available. Installed MySQL 8.4 locally and ran a private MySQL 8.4.13 instance with TCP disabled, an isolated Unix socket, and synthetic records only. No production Railway, Render or Vercel connection/configuration was used. The test database and server data directory were removed after the run. No Homebrew background service was started; the installed MySQL binary remains available for future rehearsals.

The schema at `tests/fixtures/representative-schema.sql` represents the existing application queries. It is not an actual Railway schema export. Its engine, foreign keys, money columns, legacy status enum and identifiers were used to test both real migrations.

## Verified against real MySQL

- Existing booking migration rejects duplicate normalized names without silently merging records.
- Booking and durable-security migrations apply and rerun successfully; legacy confirmed becomes accepted and all test tables use InnoDB.
- Real bcrypt staff login and learner CUST-token login create durable hashed sessions.
- Two actual backend processes use the same sessions; sessions survive killing/restarting the issuing process.
- Staff and learner logout revoke access on the other process. Persisted idle/absolute expiry is enforced.
- Concurrent login attempts across processes share the same atomic limit; counters survive a process restart.
- Instructor OFF blocks bookings on the other backend process.
- Concurrent booking retries create one booking and reserve one lesson.
- Concurrent Accept/Reject commits one decision (200), rejecting the other (409).
- Concurrent cancellations and duplicate rejections return one lesson only; balances are checked directly in MySQL.
- Concurrent paid-registration retries create one learner and one initial payment. Subsequent retry remains 409.
- Recovery for known and unknown emails returns identical 202 responses and uses shared recovery limits.
- Failed recovery delivery stays in the durable queue, retries successfully, and abandoned leases are reclaimed.
- An actual recovery-worker process using the real mail adapter fails against a local HTTP mail sink, then succeeds after the worker is killed/restarted. No real recipient or Resend API was contacted.

## Commands and results

From `sna-backend`:

```sh
MYSQLD_BIN=/opt/homebrew/opt/mysql@8.4/bin/mysqld npm run test:local-mysql
```

Full backend suite: **60 passed, 0 failed, 0 skipped** (includes real-MySQL rehearsal plus prior authorization, booking/refund, registration, rate-limit and recovery tests).

From `sna-frontend`:

```sh
CI=true npm test -- --watchAll=false --runInBand
npm run build
```

**7 tests passed**, production build compiled successfully. Existing non-blocking Node deprecation and Browserslist-data-age notices remain. Backend syntax and Git whitespace checks passed.

## Still pending hosted staging

- Compare actual schema/version/SQL modes/collations/indexes to the representative baseline and rehearse backup/restore with staging credentials.
- API and worker deployment wiring, MySQL TLS/least privileges/pool sizing, outage and load behavior, monitoring failed jobs and scheduled retention cleanup.
- Trusted proxy hop count, real client IP attribution, forged forwarded-header resistance, frontend-origin CORS/preflight, HTTPS and mixed-content checks in a browser.
- Real Resend sender/domain and sandbox delivery, provider idempotency and timeout behavior. Email is at-least-once; Resend's duplicate suppression is time-limited.
- Production migrations and deployments have not been applied. Run the two migrations deliberately before starting the updated API and recovery worker.

Prices were confirmed by the user: Codes 8/10/14 are R3,000 standard or R2,000 staff-selected special for 20 driving lessons, plus R500 for the learner's component. See README for the access policy and rollout procedure.


## Hosted-readiness follow-up

The full isolated MySQL suite was rerun after adding health endpoints and validated database options: 60 passed, zero failed/skipped. `/health/ready` was verified against real migrated MySQL, then with a required table temporarily renamed: 200 → generic 503 → 200 after restoration. Unit tests verify strict TLS certificate/hostname options and reject invalid TLS, pool and proxy settings. This validates configuration construction, not an actual hosted TLS handshake.

Frontend source was unchanged in this follow-up; the previously recorded seven tests and successful production build remain the latest frontend validation. No hosted staging target was identified. The user confirmed the provider split (Vercel frontend, Render backend) but has not identified a separate staging service/database. Render and Railway integrations were found in the available directory but were not connected during these checks. See HOSTED-STAGING.md for the isolated setup and pending hosted checks.
