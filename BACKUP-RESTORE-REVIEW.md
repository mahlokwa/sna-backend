# Production backup and isolated restore — review only

Prepared 30 November 2026. **No production backup, restore, migration or deployment is authorized by this document.** No paid resources or plan changes are proposed. Keep main unchanged. The accepted local demo is not a production restore rehearsal.

## Approval gates and exact target

1. Obtain approval for the backup, its destination, retention and authorized operator. Any new account or grants require separate approval. The existing sna_audit_temp account has only limited column SELECT grants and is NOT sufficient for a complete backup.
2. Target only Railway **MySQL-tSRY**, schema **railway**; the user confirmed Render uses `sakura.proxy.rlwy.net:22066` and `DB_NAME=railway`. Reconfirm these values and the current service identity privately immediately before execution. Leave the old MySQL service alone. Record live Render/Vercel deployment IDs and commits; record configuration securely outside Git.
3. Confirm `SELECT VERSION(), DATABASE()` and server identity using the approved connection. Pin the client/server version to the confirmed version; do not assume the mutable mysql:9 tag is sufficient. Public TLS must use VERIFY_IDENTITY and a trusted CA. Previous public TLS trust failure is unresolved: never disable verification to bypass it. An alternative requires the approved Railway SSH identity and pinned ssh.railway.com host key, targeting MySQL-tSRY only, then MySQL's local socket with encrypted connection as previously verified. Stop on a changed SSH key or wrong service. Do not improvise an admin login.
4. Review a backup operator's permissions for complete schema/data, views, triggers, routines and events. Require all required objects to be included; do not omit objects to make the limited audit account work. Credentials must stay in a mode-600 option file outside Git or be entered privately. Never put passwords in command arguments, chat or logs.
5. Obtain separate maintenance approval to stop **all writers**: API, embedded/standalone email consumers, scheduled jobs and direct administrative writes. A frontend banner is insufficient. Freeze writers through backup, migration and initial verification. Check all tables are InnoDB and that no DDL runs during the snapshot. If any table is nontransactional, stop and revise the consistency plan.

## Backup execution outline (not executed)

Use the matching MySQL client. Store the artifact in an approved encrypted location outside the repository and cloud-synced folders. Use restrictive umask 077. Check disk space first. Record only aggregate table counts, booking-status counts, object counts, server/version metadata and schema definitions; no learner names/tokens in logs.

The reviewed dump invocation will have this form; placeholders must be replaced only after the connection and permission gates above:

```sh
mysqldump --defaults-extra-file=/PRIVATE/approved-backup-client.cnf \
  --single-transaction --quick --routines --events --triggers \
  --hex-blob --no-tablespaces --set-gtid-purged=OFF \
  railway
```

The option file must specify the approved endpoint and verified TLS configuration (or approved service-local socket connection). `--defaults-extra-file` must be the first option. Dump only the application schema, not mysql/system users. The database argument deliberately omits --databases so restoration can use a different local schema name. Review any views/routines containing explicit schema references or DEFINER clauses before restoring; do not silently strip them.

Stream dump output into an approved encryption tool, for example GnuPG symmetric AES-256 with a private passphrase prompt, and enable shell pipefail. Capture stderr privately; check BOTH dump and encryption exit statuses. Do not regard file existence as proof of success. Record a SHA-256 of the encrypted artifact and verify it before restoration. Keep the encryption key/passphrase separate. Agree the retention and deletion date. No backup is uploaded to GitHub or chat.

## Isolated local restore rehearsal (separate approval for real-data handling)

1. Start a **fresh MySQL 9.7.4 instance** (or the freshly verified live version) in a new private local directory with `--no-defaults`, `--skip-networking`, `--mysqlx=OFF`, `--event-scheduler=OFF`, a private Unix socket and dedicated data directory. Do not reuse the demo directory or its socket. Confirm the instance version and datadir before creating a schema such as sna_restore_rehearsal.
2. Keep this instance offline. Do not start the SNA API, recovery worker, mail adapter or frontend against restored real data. Recovered queue jobs must never be allowed to send email. Do not load real data into the automated synthetic test fixture.
3. Verify the encrypted artifact checksum, decrypt privately and stream into the isolated schema using the verified local socket. Check every process exit status. No output containing row data should reach chat. Keep event_scheduler OFF. If DEFINER/schema dependencies prevent restore, report the exact object category and revise the procedure before making transformations.
4. Compare restored table counts, object definitions, indexes, foreign keys, booking-status counts and aggregate payment totals with the frozen source manifest. Check InnoDB and table integrity. Counts alone are not a complete integrity check; validate the approved per-table data checksums through a consistent, privacy-preserving local comparison where practical.
5. On a second isolated copy of the restored schema (or recreate it from the same verified artifact), apply the four migrations below **twice** with only the local socket configured. Keep the first restored copy as the pre-migration baseline. Record failures without exposing row data; DDL is not transactional.
6. Verify customer/payment counts and identities are preserved; confirmed bookings become accepted; rejected/cancelled history remains; the unique active-slot constraint is present; shared names are allowed; registration_requests, security tables and slot overrides exist. Run behavioral tests separately on synthetic data, not restored learner records.
7. Record elapsed backup/restore/migration times, artifact checksum, client/server versions and pass/fail evidence. Decide the maintenance window from measured times. Delete real-data rehearsal copies and protected temporary plaintext, if any, only under the agreed retention procedure.

From sna-backend, against the isolated restored schema only:

```sh
npm run migrate:booking-updates
npm run migrate:security
npm run migrate:slot-availability
npm run migrate:active-booking-slots
```

The first migration removes the old unique-name index and creates persistent registration requests. The fourth changes slot uniqueness. Never apply tests/fixtures/sna-live-schema.sql to an existing production schema.

## Deployment and rollback gates — later approval required

- Approve the exact frontend/backend staging commits and migration results. Review deployment hooks before changing branches or promoting commits. Deploy compatible frontend/backend revisions together, because registration requires requestId. Preserve existing plans; do not merge main or promote automatically.
- Readiness, HTTPS, actual frontend origin/CORS, trusted proxy/IP handling, database TLS, runtime privileges on registration_requests, Resend verified sender and approved recipient checks remain required. With separately approved synthetic rollout records, verify staff/learner login; tomorrow-only booking in Africa/Johannesburg; slot closures; today/upcoming/past/archive views; accept/reject exclusivity; one-time refunds; rebooking; same-ID replay and same-name separate learners. Real recovery email delivery requires explicit approval and a controlled recipient. No test email is authorized now.
- If migrations or verification fail while writers remain frozen: stop; inspect partial DDL; select either a reviewed forward fix or an explicitly approved restoration of the pre-migration backup with the matching old app. Do not restart old code against an assumed compatible schema.
- App-only rollback is unsafe: statuses changed, a required name key was added, shared-name learners may exist and historical slot duplicates can prevent recreating the old indexes. Reverting Git does not revert data.
- Once writes resume, restoring the old snapshot can lose new registrations, payments, bookings and refunds. Freeze again, reconcile the post-release changes under a new approved plan, and do not overwrite production with the old snapshot automatically. Any replacement hosted database or costs require separate approval; none is proposed or created here.
