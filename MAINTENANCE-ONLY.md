# Maintenance-only prerequisite

Local branch: `maintenance/live-write-pause`, in `sna-backend-maintenance`.
Base: `8d0be393b562f1a49f846a20c085303ec66b4975` (current live backend).
No migration, new table, dependency, frontend change, or release feature is included.
Production and both main branches remain untouched during preparation.

## Behavior

`MAINTENANCE_MODE` defaults to `false`. Only literal `true` or `false` is accepted; other values fail startup. When true, every `/api` route is blocked with 503, Retry-After and no-store before route handlers run. CORS preflight remains available. `/healthz` remains 200 and reports the maintenance boolean without learner data. No operator bypass or unauthenticated toggle endpoint exists.

On SIGTERM/SIGINT the process immediately gates new API requests, then waits for admitted HTTP responses, callback-based pool queries (including chained and detached payment/lesson-balance writes), and detached email promises. Only after draining does it close the pool and HTTP server and log:

`Maintenance drain complete; database pool closed`

This live revision has no cron job, timer, queue consumer or standalone background worker. Its background activity consists of those request-launched SQL/email operations. Already admitted work is allowed to finish; closed admission prevents further work. This prerequisite does not import the new release's recovery worker. That release must retain its own maintenance worker gate.

A client disconnect is NOT proof that its work stopped: an unfinished HTTP response keeps the drain pending. There is deliberately no forced app timeout or false successful-drain message. Render can still kill a process at its platform shutdown deadline. A missing drain-complete message, forced kill, or failed deploy is a STOP condition, requiring investigation before backup/migration. Existing route errors and nontransactional business behavior are preserved; graceful drain cannot make legacy failed queries atomic or repair them.

## Render controls (instructions only; not performed)

The prerequisite must first be reviewed and deployed with maintenance OFF against the unchanged database. Its first installation replaces an older app without graceful shutdown; do not treat that initial installation as a verified write pause.

After confirming the prerequisite is live:

1. Open Render → **sna-backend** → **Environment** → **Edit**.
2. Set service variable `MAINTENANCE_MODE` to `true`.
3. Choose **Save and deploy** (existing build). Do not choose Save only or Manual Deploy → Restart service: neither applies a saved environment change in the intended way.
4. Wait for the deployment to finish. Check `/healthz` reports maintenance true and safe GET `/api/bookings/day-availability?lessonDate=2030-01-02` returns 503/no-store. The incoming instance's health response does not certify the outgoing instance's drain.
5. Verify the outgoing instance's drain-complete log and successful exit, all old instances stopped, no other services/scripts writing, and no outstanding database write transactions. Do not start backup on the strength of a single 503 response. No real booking/payment should be submitted as a pause probe.
6. Keep `MAINTENANCE_MODE=true` through the separately approved backup, migrations, and full release deployment. Do not suspend the service to deploy it.
7. To reopen, only after approval and successful live checks: set `MAINTENANCE_MODE=false` and **Save and deploy**. Verify the deployment, health reports false, and expected API behavior returns. Leave all unrelated environment variables unchanged.

Render keeps the old instance serving during startup and signals it after traffic switches. Documentation currently specifies 60 seconds before SIGTERM and a default 30-second shutdown deadline. The actual service deadline and old-instance drain must be verified at rollout; this local test does not certify Render's hosted lifecycle. A hung request may require intervention and a new maintenance window. No hosting upgrade is required by this code.

Sources checked:
- https://render.com/docs/configure-environment-variables
- https://render.com/docs/deploys#zero-downtime-deploys
- https://render.com/docs/deploys#graceful-shutdown

## Local verification

Run from this worktree after installing its unchanged lockfile dependencies (`npm ci`):

```sh
SNA_TEST_MYSQLD=/Users/kamogelomphekgoane/SNA-Restore-Rehearsal/mysql974-bin/bin/mysqld npm test
```

The integration test requires MySQL 9.7.4 and fails if missing or a different version. It initializes a new temporary datadir with network access disabled and event scheduler off, imports the five exact live table definitions from `tests/fixtures/sna-live-schema.sql`, and uses only synthetic records. It never reads production connection.env or .env. The API is passed explicit socket credentials and the test preload redirects all outbound fetches to a loopback mail sink, with a fake Resend key. Test processes are stopped afterward; temporary data contains fake records only.

Checks cover default-off registration/payment/booking/cancellation; all route families blocked while on; real lock-delayed payment draining; detached initial-payment draining after HTTP response; delayed mail draining and no new mail admission; off-mode restart; unchanged table definitions. Unit tests cover invalid mode, all methods, client disconnect fail-closed drain, chained SQL callbacks and task errors. No build step exists in the live backend package.

Verified on 5 December 2026: the full command above passed **11 tests, 0 failures, 0 skips** against MySQL **9.7.4** (about 4.2 seconds). `git diff --check` passed. Tests reused the existing local installed dependencies via an ignored node_modules symlink; package-lock.json and dependency versions were not edited. The first sandboxed MySQL initialization failed; running with local-process permission succeeded. A broad table lock in the first integration attempt blocked registration itself; the corrected test uses a payment-index range lock and the complete suite passes.

All production routes remain byte-for-byte identical to the live base. Only server admission/shutdown, query/email tracking, local socket support, the test script, tests/fixture and this runbook changed. No production access or deployment was performed. The work is uncommitted and local for review; neither main nor staging/sna-readiness has moved during this preparation.
