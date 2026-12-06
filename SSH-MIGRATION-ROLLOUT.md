# Verified TLS and SSH migration rollout procedure

Prepared locally on staging/sna-readiness. No live migration, settings change, Git push or deployment is part of preparation. These changes require a new tested backend commit before rollout; the previous 8bb595f release does not contain DB_TLS_SERVERNAME or this runner.

## Render database settings for the TLS-capable release

```
DB_HOST=sakura.proxy.rlwy.net
DB_PORT=22066
DB_NAME=railway
DB_TLS=true
DB_TLS_SERVERNAME=MySQL_Server_9.4.0_Auto_Generated_Server_Certificate
DB_CONNECT_TIMEOUT_MS=3000
DB_POOL_LIMIT=10
DB_QUEUE_LIMIT=50
```

Set DB_SSL_CA to the entire PEM contents of `../rollout-checks/railway-mysql-ca.pem`, including BEGIN/END lines. It is a public CA certificate obtained from the pinned, authenticated SSH service, not a private key. The current CA SHA256 is `40:D8:DF:3E:D9:F0:BA:4D:C7:C3:B2:9A:D5:0F:0B:AE:53:C5:7D:86:99:AE:81:72:F0:12:10:4B:CA:3B:96:95`. Keep existing DB_USER/DB_PASSWORD and RESEND_API_KEY unchanged. DB_SOCKET must be unset on Render.

DB_HOST is the TCP destination; DB_TLS_SERVERNAME is the identity verified against the CA-signed certificate. mysql2's built-in CA and hostname checks remain enabled. A mismatch fails; there is no fallback to plaintext or unverified TLS. The 9.4.0 in the certificate name reflects its creation name, not the running MySQL version (verified as 9.7.4).

Keep MAINTENANCE_MODE=false during preparation. During the separately approved window, set it true and verify the old API has drained BEFORE backup/migrations; retain true through release deployment and gated checks. Set FRONTEND_ORIGIN=https://www.snadriving.co.za for the release. TRUST_PROXY_HOPS still requires topology verification. Store a freshly generated 64-hex-character MAINTENANCE_OPERATOR_KEY privately; do not put it in frontend code, a URL, this document, or Git.

Do not save these settings now. The current production maintenance-only revision does not implement the new TLS option. Review/apply settings as part of the separately approved rollout of the updated backend.

## Mac SSH setup and read-only preflight

Use the already registered private SSH key, unlocked in your local agent if it has a passphrase. Existing pinned known_hosts entries must remain valid. StrictHostKeyChecking=yes, IdentitiesOnly=yes and BatchMode=yes prevent silent trust changes or interactive credential fallback.

From Terminal:

```sh
cd '/Users/kamogelomphekgoane/Desktop/SNA-Project /sna-backend'

npm run migrate:ssh -- --check \
  --ssh-key "$HOME/.ssh/sna_railway_personal_audit_20261129" \
  --ca '../rollout-checks/railway-mysql-ca.pem' \
  --greeting-timeout-ms 60000 \
  --step-timeout-ms 600000 \
  --journal "$HOME/SNA-Backups/ssh-check-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
```

This command only queries server identity/TLS through the migration connection; it does not import migration scripts. It verifies the fixed MySQL-tSRY service ID via SSH, compares the CA with the supplied pinned public certificate, then compares MySQL UUID/schema through the tunneled TLS connection. The remote root credential is captured privately in process memory and passed to the child through stdin; never in command-line arguments, journal or source. Existing permissions are reused; no account is created or modified.

A successful check establishes connectivity, not approval to pause or migrate. The script does not modify Render or take a backup.

## Apply — ONLY after approved maintenance and a verified fresh rollback backup

Do not execute this while production writes are open. Both confirmation flags are operator attestations, NOT automatic verification of the pause or backup. Independently verify blocked API writes, old-instance drain completion/no outstanding writers, encrypted backup checksum and authenticated isolated restore/counts first. Enter the backup passphrase privately in the separate backup flow.

```sh
npm run migrate:ssh -- --apply \
  --maintenance-confirmed --backup-verified \
  --ssh-key "$HOME/.ssh/sna_railway_personal_audit_20261129" \
  --ca '../rollout-checks/railway-mysql-ca.pem' \
  --greeting-timeout-ms 60000 \
  --step-timeout-ms 600000 \
  --journal "$HOME/SNA-Backups/migrations-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
```

The runner invokes the exact existing scripts in order:

1. `scripts/migrate-booking-updates.js` (npm run migrate:booking-updates)
2. `scripts/migrate-security.js` (npm run migrate:security)
3. `scripts/migrate-slot-availability.js` (npm run migrate:slot-availability)
4. `scripts/migrate-active-booking-slots.js` (npm run migrate:active-booking-slots)

Each script runs in a separate local Node process with one prepared SSH/MySQL stream. It waits for the COMPLETE greeting (60-second default, maximum configurable 120 seconds) before mysql2 starts its own connection timer. Per-step execution is bounded to 10 minutes by default, configurable up to 30 minutes. The first SQL checks UUID/schema and negotiated TLS. Reconnection within a script is forbidden.

The journal is created with exclusive creation and mode 0600; it is never overwritten. Each started record is fsynced before launching its step. Failure, signal or timeout stops the sequence, records failed-or-uncertain when possible and returns nonzero. A hard process/machine failure may leave only started: also treat that as uncertain. There are no retries, skips or automatic resumes. A failure can occur AFTER committed DDL even if no successful response arrived. Keep maintenance on, inspect schema/journal and decide the recovery action before any manual rerun. The script never restores production automatically.

After successful migrations, deploy the newly pinned backend and the tested frontend through the approved Git workflow, keeping maintenance enabled. Verify deployment SHAs, readiness, authenticated/operator-gated live checks and the agreed email check before reopening. This preparation does not supply a new deployment approval/window.

## Local tests

```sh
MYSQLD_BIN=/Users/kamogelomphekgoane/SNA-Restore-Rehearsal/mysql974-bin/bin/mysqld npm run test:local-mysql
```

Tests use isolated MySQL 9.7.4 with synthetic data. Packaged-runner tests put a test-only SSH executable first on PATH; it connects only to a fresh local Unix socket. They exercise the real runner, child process and four unmodified migrations without contacting Railway. CA/identity rejection tests use a local TCP proxy to that isolated server so the production DB_TLS_SERVERNAME path is tested. Tests include silent/partial/malformed greetings, bounded timeout, connection failure, an uncertain failure after a simulated side effect, durable start ordering, no retries/later steps, and no schema change in check mode.

Final local result on 6 December 2026: **96 tests passed, 0 failed, 0 skipped**, real isolated MySQL 9.7.4; `git diff --check` and Node syntax checks passed. Both main branches and the frontend working tree were unchanged. Changes remain local/uncommitted pending review and a newly pinned backend release SHA. No new live connectivity test was run during this implementation; the preceding read-only probes established the actual Railway identity/CA and transport.
