## Accepted demo and staging handoff — 30 November 2026

The user manually confirmed same-ID replay (customer 3, one payment), changed-details rejection (409), and two separate matching-name learners with review flags. All four migrations were applied only to the isolated sna_demo database before that acceptance. No production database was contacted.

Exact-version attempt: no installed MySQL 9.7.4, Docker, Podman or Colima was available. The official portable archive at https://cdn.mysql.com/Downloads/MySQL-9.7/mysql-9.7.4-macos15-arm64.tar.gz returned HTTP 200 (174,454,473 bytes). The download timed out after 180 seconds with 28,125,714 bytes received; extraction reported truncated gzip and no mysqld binary was available. **No migrations or tests ran on 9.7.4.** This is a local download/runtime blocker, not a claim that the version is unreleased. Passing evidence remains MySQL 8.4.13: 71 backend tests, 14 frontend tests and successful frontend build.

See BACKUP-RESTORE-REVIEW.md for the proposed production backup, isolated offline restore and rollback gates. It is review-only: backup, permission changes, production migrations and deployment still require approval. The accepted source changes are being committed and pushed only to staging/sna-readiness; main is not part of this operation.

---

## Current registration policy — 29 November 2026

This section supersedes the earlier statements below that duplicate names block rollout. The owner approved shared learner names, phone numbers and email addresses. Strict name uniqueness has been replaced locally by UUID registration request IDs. The 33 historical matching-name groups remain untouched and can be reviewed by signed-in employer staff; no production connection was made for this change.

The revised first migration removes the old unique name index if present, keeps a non-unique normalized-name review index, and creates registration_requests. Request reservation, learner, initial payment and replay response commit atomically. Same ID/details returns the saved result; changed details or staff identity is rejected. The frontend retains its ID after a timeout/network error and across page reloads. It generates a fresh ID only after confirmed success or an explicit separate-attempt action.

All four migrations are still required, in this order:

```sh
npm run migrate:booking-updates
npm run migrate:security
npm run migrate:slot-availability
npm run migrate:active-booking-slots
```

Run from sna-backend with writers stopped. Tests use the exact supplied live table definitions plus fake existing same-name records. There is also an upgrade test from the older unique-name index. Production backup/restore, migration and deployment still need separate approval. The older application/unique-name constraint is not a safe standalone rollback after shared-name registrations or rebooked historical slots exist.

MySQL 9.7.4 and Docker were not found installed locally; the rehearsal uses the available MySQL 8.4.13. Exact-version runtime validation remains pending. Frontend and backend must deploy together (requestId is required), with runtime permissions on registration_requests and hosted HTTPS/proxy/origin checks. Existing recovery-email checks remain applicable.

Validation from the workspace root:

```sh
MYSQLD_BIN=/opt/homebrew/opt/mysql@8.4/bin/mysqld npm --prefix sna-backend run test:local-mysql
CI=true npm --prefix sna-frontend test -- --watchAll=false --runInBand
npm --prefix sna-frontend run build
```

Results: backend **71 passed, 0 failed, 0 skipped**; frontend **14 passed** across 6 suites; production build compiled successfully (existing Browserslist data-age and Node deprecation notices). Both repository diff whitespace checks passed.

Verified: all four migrations applied twice with pre-existing matching names; upgrade from the former unique index; simultaneous retries across API instances; a proxy deliberately dropping the response after commit followed by a backend restart and replay; conflict for changed payload/actor; separate IDs with identical names/contact details; one payment per registration; rollback of request and learner on payment failure; employer-only review flags; booking history, rebooking, concurrency and one-time refunds; local-mail-sink recovery. No real emails, production data, paid services, push or deployment were used. Existing local demo services were not restarted or migrated by this test run.

---

# Existing-hosting rollout check — 26 November 2026

Status: NOT approved for deployment. No migrations, production writes, emails, deployments, plan changes or new resources were performed.

## Source and evidence

- Backend staging/sna-readiness: dc3206d20436846547f4bc634aaf445bd749c7d6, pushed and remote verified. main remains 8d0be393b562f1a49f846a20c085303ec66b4975.
- Frontend staging revision previously verified: d1af7e0b83a6a0ae5ddab0e4326c57758815d1dd. No frontend push this turn.
- Latest local validation: 63 backend tests against isolated MySQL 8.4.13, 7 frontend tests, frontend build successful. No new code since those tests.
- Render sna-backend: existing Free web service, main auto-deploy, node server.js. New revision includes recovery consumer in this process. No separate worker purchase needed. Sleep pauses retries; waking resumes them. Existing usage limits still apply.
- Railway cozy-simplicity / production contains MySQL-tSRY and MySQL. Both report successful deployments using the mutable mysql:9 image. Exact running version and which database Render uses are NOT verified.
- Railway OAuth returns variable names only. No local DB credentials or Resend key are available. No SQL queries against live data have been run. Duplicate-name count is UNKNOWN, not zero.
- Public DNS: resend._domainkey.snadriving.co.za has a DKIM TXT key; send.snadriving.co.za has SPF include:amazonses.com and MX feedback-smtp.eu-west-1.amazonses.com; a DMARC TXT record exists. These do not prove Resend account verification or key permissions.

## Remaining read-only preflight

1. Match Render DB_HOST/DB_PORT/DB_NAME privately to the intended Railway service; do not guess from service names. Obtain access through a local, permission-restricted credential file outside the repository; never paste secrets in chat. Prefer an existing read-only DB user. Do not create credentials or change production permissions under this check.
2. Connect using verified TLS and query SELECT VERSION(), DATABASE(); check the session Ssl_cipher. Inspect information_schema tables, columns, indexes and foreign keys plus SHOW CREATE TABLE for customers, staff, bookings, payments, trucks and any security tables. Check InnoDB, ID types, required query columns, SQL mode and connection limits. Compare actual MySQL 9.x behavior with the locally tested 8.4 baseline; the image tag is not a version verification.
3. Booking migration requires customers.customerId/fullName, staff, bookings.status. It adds staff.booking_enabled; changes status to VARCHAR(20), converts confirmed to accepted; populates customers.registration_name_key and adds unique_registration_name. Check null/empty names, over-255-character normalized names, status lengths, existing column/index definitions and constraints before approving it. Existing index names alone do not establish correctness.
4. For duplicate detection, select only customerId/fullName into the audit process and use the exact application normalizeName (NFKC, trim, collapse whitespace, lowercase). Report only conflicting customer-ID groups and counts, not learner names or tokens. Include archived learners because the migration does. Also compare collisions under the actual target utf8mb4_bin collation, including its space behavior. Do not merge/delete/rename any records automatically. Obtain separate business decisions on legitimate same-name learners.
5. Compare every column, type, default, index and InnoDB engine in db/migrations/002-durable-security.sql against existing auth_sessions, auth_rate_limits and recovery_email_jobs. CREATE TABLE IF NOT EXISTS will NOT repair incompatible existing tables. Check migration privileges separately from runtime DML privileges.
6. In Resend's Domains dashboard, verify snadriving.co.za is Verified with sending enabled and expected DNS records matching the account. Confirm Render RESEND_API_KEY is present, valid and authorized for this domain without exposing it. Inspect only; do not trigger domain verification or email sending. No Resend plugin was found in the available plugin search.

## Backup and rollout procedure — future approval required

1. Record current live Render deployment ID/commit and Vercel production deployment ID, settings and frontend API URL. Capture configuration securely without committing secrets. Record source revisions and current plan/usage. Avoid merging main, because Render automatically deploys that branch.
2. Schedule maintenance and stop ALL writers, including the old API and any workers. A frontend banner alone does not stop direct API requests. Keep writers stopped through backup, migrations and initial verification.
3. Using a client compatible with the verified server version, take a full logical backup including schema, data, triggers, routines and events. For all-InnoDB tables use mysqldump with --single-transaction --routines --events --triggers --hex-blob --no-tablespaces and an approved --set-gtid-purged setting. Use a protected defaults file for connection/TLS details, never a password argument. Do not run concurrent DDL. Stop and revise backup consistency strategy if any table is nontransactional.
4. Store the backup encrypted outside the repository/chat, restrict access, record its checksum and test restoration in isolated local MySQL matching production. A dump without a tested restore is not the rollback gate. Keep real learner data out of synthetic test fixtures and logs. This step has not been run or authorized yet.
5. After resolving preflight blockers and explicit rollout approval, apply npm run migrate:booking-updates, then npm run migrate:security, then npm run migrate:slot-availability against the confirmed DB with writers stopped. DDL may commit partially; retain the output and inspect schema on any failure. Never use tests/fixtures/representative-schema.sql on production.
6. Deploy the approved backend revision on the EXISTING Render service, preserving its current plan. Use npm ci for a reproducible install if approved, and node server.js as start command. Ensure exact FRONTEND_ORIGIN, verified DB TLS, valid proxy trust, mail key and bounded DB pool. Configure /health/ready after approval. No separate worker service is required. Inspect main auto-deploy behavior when selecting a commit; do not accidentally deploy stale main later.
7. Deploy the matching frontend revision on the EXISTING Vercel project only after backend compatibility is verified. Confirm the production REACT_APP_API_URL before building. No plan upgrade is part of this plan.

## Post-deployment acceptance — requires permission to send/write

- Check HTTPS, /health/ready, browser CORS/preflight and Authorization headers, direct SPA navigation, and API URLs. Check distinct real client IPs and forged forwarded headers cannot bypass limits.
- Use explicitly approved synthetic staff/learner/payment records and an owner-controlled test mailbox. Confirm real staff and learner login, role/ownership denials, logout and restart persistence.
- Verify tomorrow-only booking across South African midnight, today's instructor list, persistent availability OFF/ON, independent Accept/Reject and conflicting decisions, exactly one refunded slot on rejection/cancellation, and duplicate registration retries creating one learner/payment.
- Request token recovery once for the approved test learner and once for an unregistered test address. Confirm identical public status/body; check actual inbox delivery and Resend delivery status for the known address without logging its token. Confirm the API alone drains the queue. Do not deliberately break the production mail key or DB to simulate failures; retry/crash simulations already passed locally.
- Inspect queue status counts and failed jobs, verify restarts resume pending work, and agree on the Free-service sleep delay. Provider acceptance is not proof of inbox delivery. Arrange pruning and failure review without purchasing services. Confirm package prices remain approved before opening writes to learners.

## Rollback

Keep the maintenance window active until acceptance is complete. Prefer a forward fix when safe. Rolling back a Render/Vercel build does not reverse MySQL migrations, refunds, payments or sent email.

The status conversion and new required unique name column can break the old application. Do NOT point an old build at the migrated DB without proving compatibility. If rollback is required before reopening writes, stop every new API/worker, restore the tested pre-migration backup under explicit approval, restore the captured matching backend/frontend releases and configuration, then verify login and booking behavior before reopening. Review Render auto-deploy settings after rollback.

If any writes occurred after backup, a blind restore loses those bookings/payments. Preserve a new backup and reconcile post-backup changes under a separate approved recovery plan before restoring. Sent emails cannot be unsent, and replayed jobs may exceed the provider idempotency window; review queue state before restarting consumers.

## Exact local migration order and restore evidence

This Mac working tree on staging/sna-readiness has THREE separate migration entrypoints. The slot work is currently uncommitted and is not included in pushed commit dc3206d. Do not infer another workspace has the same files or migration count.

From sna-backend, only after confirming the target and approving a rollout:

```sh
npm run migrate:booking-updates
npm run migrate:security
npm run migrate:slot-availability
```

1. scripts/migrate-booking-updates.js: legacy booking_enabled column, confirmed-to-accepted conversion, normalized registration_name_key backfill, NOT NULL and unique constraint.
2. scripts/migrate-security.js: executes db/migrations/002-durable-security.sql for sessions, shared counters and recovery queue.
3. scripts/migrate-slot-availability.js: executes db/migrations/003-slot-availability.sql for instructor/date/time overrides. It is NOT embedded in the first script here. Missing overrides are ON; the current application ignores the old global availability column.

Restore rehearsal completed against LOCAL MySQL 8.4.13 only: a new disposable synthetic baseline was dumped using mysqldump, all three migrations were applied to that disposable source, and the pre-migration dump was restored into a separate disposable database. Confirmed-to-accepted conversion and the new required name column were observed after migration. All five original table definitions and every synthetic row in the restored database exactly matched the pre-migration snapshot, including the original confirmed status and absence of registration_name_key. Both disposable databases were removed afterward; the browser demo database was not changed.

Evidence: /tmp/sna-restore-TbWvmN/results.json
Synthetic backup: /tmp/sna-restore-TbWvmN/synthetic-before-migrations.sql
SHA-256: d303453f0c068b67bb1bdbef2095ff974c4377ab2bd7b5446bd4ba49fc29ce36

This validates the local backup/restore procedure only. It does NOT validate a production backup, actual production schema, MySQL 9 compatibility, stored routines/events/triggers absent from the synthetic fixture, or old-release browser behavior. Production DB identity, exact version, schema/duplicate audit, secure actual backup and isolated restore of that actual backup remain blocked on access. Render's service read API does not expose DB_HOST; Railway still lists two candidate services. No database credentials are configured locally. A live rollout remains blocked until these checks and old-release compatibility tests on the isolated restore pass.

## Confirmed intended target

The owner identifies MySQL-tSRY as the newer database used by Render; leave the old MySQL service alone. Read-only Railway inspection confirms service d6ff874c-68ba-4fe4-a2fa-8aa369b3ba8e in cozy-simplicity / production has ACTIVE TCP endpoint sakura.proxy.rlwy.net:22066 forwarding to MySQL port 3306. Matching this against Render DB_HOST and DB_PORT remains pending: the Render connector does not expose environment values, Railway OAuth redacts database credentials, and no local credentials are configured. No SQL audit or live backup has been run.

## Live limited-account audit — 29 November 2026

This section supersedes earlier statements that no live SQL checks had run. Target: MySQL-tSRY only, database railway, authenticated Railway SSH service instance 5f53f049-8a1b-4668-a3f7-5672d8877d58. Saved SSH host key verified with StrictHostKeyChecking=yes and the exact registered personal identity. MySQL used the local socket with --ssl-mode=REQUIRED, cipher TLS_AES_128_GCM_SHA256. No public TLS setting was relaxed.

Identity: sna_audit_temp@localhost. Server: MySQL 9.7.4. SQL mode: ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION.

SHOW GRANTS reports only USAGE and these column-level SELECT grants: customers(customerId,fullName), staff(staffId), bookings(bookingId,status), payments(paymentId), trucks(id). No write privileges, table-wide SELECT or assigned roles were returned. No administrator credentials were used.

Read-only duplicate check used the application's exact normalizeName implementation (NFKC, trim, whitespace collapse, lowercase) on all 498 customer rows. Findings: 33 duplicate-name groups involving 74 records; 0 empty normalized names; 0 normalized names exceeding 255 Unicode characters. No names or row contents were printed or written to an audit file. Duplicate resolution requires a separate reviewed business decision; do not merge/delete records automatically. Because duplicates exist, migrate:booking-updates will stop at its preflight check before its DDL. No migration was attempted.

Booking-status aggregate at audit time: confirmed 861; cancelled 1413; booked 2023. The migration would convert the 861 confirmed statuses to accepted if its preconditions are resolved and execution is separately approved. These live SELECT results are a point-in-time check, not a maintenance-window snapshot.

Schema comparison is INCOMPLETE. SHOW CREATE TABLE returned ERROR 1142 (42000), SHOW command denied, for all five application tables and the four prospective security/slot tables. Column-level SELECT did not permit table-level SHOW CREATE. Earlier guidance claiming that it would was incorrect. The denial does NOT establish whether the four newer tables exist. No privileges were expanded.

Next read-only input needed: an administrator can privately supply SHOW CREATE TABLE outputs for railway.staff, railway.customers, railway.bookings, railway.payments, railway.trucks, railway.auth_sessions, railway.auth_rate_limits, railway.recovery_email_jobs, railway.instructor_slot_availability (or missing-table errors). These are schema inspection results, not a data backup. Alternatively, separately approve a reviewed metadata-access approach; do not broadly grant SELECT across learner/payment/session data just to inspect definitions.

No live backup, data changes, migrations, deployments, account changes or key changes occurred during this audit. The old Railway database was not contacted. The audit account remains because the schema audit is incomplete; removing it requires administrator action under the existing cleanup instruction, not use of the limited account. Actual production backup/restore remains separately gated. Local MySQL 8.4 restore evidence does not establish MySQL 9.7.4 compatibility.

## Earlier representative-schema rehearsal — superseded below

Added a real-MySQL integration test for exact-slot reuse after rejection and cancellation, including cancellation after acceptance. The test checks both calendar and vehicle availability; same-learner rebooking with a new booking ID; preservation of the original rejected/cancelled rows and statuses; one-time refunds; denial while a replacement booking is pending or accepted; and two different learners racing through separate API processes, with exactly one active booking. Learner history endpoints retain the history rows.

Command: MYSQLD_BIN=/opt/homebrew/opt/mysql@8.4/bin/mysqld npm --prefix sna-backend run test:local-mysql
Result: 68 passed, 0 failed, 0 skipped. Isolated local MySQL 8.4.13, synthetic records, representative-schema.sql only. No production connections or mutations were made for this test run.

Exact live SHOW CREATE TABLE results have not been supplied or found in the workspace. This is NOT a test against the live definitions or live MySQL 9.7.4. A live unique constraint that includes cancelled/rejected rows could still prevent rebooking; the actual definitions must be reviewed and reproduced locally before compatibility is claimed. No indexes were removed or inferred, no history deleted, and the duplicate-name policy/migration remains unchanged pending a business decision.

## Exact supplied schema rehearsal — 29 November 2026

The supplied `sna-live-schema.sql` is now copied byte-for-byte into `tests/fixtures/sna-live-schema.sql` (SHA-256 `960308566220cf678c1554b50cd6de3990bf7c954a8d49dd3aa22ba8f5df7e37`). This supersedes the missing-schema limitation above. Only synthetic records were loaded into a fresh, temporary, Unix-socket-only MySQL instance.

The exact definitions exposed `unique_truck_slot (truck_id,startTime,lessonDate)`, which also reserves rejected/cancelled slots. Before the fix the rebooking test returned HTTP 500 instead of 201. The new fourth migration, `scripts/migrate-active-booking-slots.js`, adds generated `active_slot` (NULL for rejected/cancelled, 1 otherwise), installs `unique_active_truck_slot`, then drops the old constraint. The replacement index continues to support the truck foreign key. Historical rows are not deleted. Completed bookings still reserve their slot. API locking continues to prevent overlapping bookings.

Migration order, from sna-backend (writers stopped):

```sh
npm run migrate:booking-updates
npm run migrate:security
npm run migrate:slot-availability
npm run migrate:active-booking-slots
```

The duplicate-name preflight and policy have not been changed. Live duplicate names remain a rollout blocker; do not bypass that guard or merge learners automatically. Test fixtures use distinct synthetic names apart from the explicit duplicate-preflight test.

Rollback must account for the changed statuses, required registration_name_key and new historical slot duplicates. Reinstating the old unique index may fail after rebooking; application rollback alone is not a safe rollback plan. A production backup and isolated restore rehearsal still require separate approval. No production connections, backups, migrations, emails, pushes or deployments were performed for this rehearsal.

Local engine is MySQL 8.4.13; supplied schema reports live MySQL 9.7.4. These tests establish compatibility with the supplied table definitions on 8.4, not runtime verification on 9.7.4. Hosted TLS/proxy/origin/email checks and approval remain pending.

Final validation command (workspace root):

```sh
MYSQLD_BIN=/opt/homebrew/opt/mysql@8.4/bin/mysqld npm --prefix sna-backend run test:local-mysql
```

Result: **69 passed, 0 failed, 0 skipped**. All four migrations applied in order twice. Direct database inserts reject second active bookings while allowing multiple rejected/cancelled history rows. API tests verify exact-slot rebooking after rejection/cancellation, concurrent learners (one success/one conflict), retained history, one-time refunds, login/session restart, shared rate limits, slot availability, booking views, duplicate registration retries and recovery through a local mail sink. `git diff --check` also passed. No frontend changes were required by this schema fix; frontend tests/build were not rerun in this rehearsal.
