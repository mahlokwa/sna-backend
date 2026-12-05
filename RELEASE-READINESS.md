# Release reconciliation — 5 December 2026

Backend staging integrates production main 63e184ced8f37a28294825f0583aaa287a5e5c25 into the full release. The merge preserves the release's authentication, booking and registration fixes, verified database options, mail idempotency/retry handling, and maintenance operator key. It adds main's admitted-request, callback-query and detached-mail tracking. Both API and standalone recovery entrypoints share one maintenance control.

On SIGTERM/SIGINT: close public and operator admission; stop further worker claims and finish the active delivery; wait for admitted requests and detached operations; close the database pool and HTTP listener; log the drain-complete marker. Shutdown deadline failure exits nonzero and is NOT a successful drain. Maintenance true at startup blocks public API operations and disables both worker entrypoints; the private operator header still requires ordinary authentication and ownership checks. Health endpoints remain accessible.

Historical `MAINTENANCE-ONLY.md` describes the prerequisite deployed on main. Its old-schema-only integration harness is superseded here by `tests/integration/mysql.test.js`, which applies all four migrations twice to the exact live-schema fixture before testing the full release. Its drain unit tests are retained in `tests/maintenanceDrain.test.js`. No migration SQL or frontend source changed during reconciliation.

## Verification commands

Backend (isolated synthetic MySQL 9.7.4, no production credentials):

```
MYSQLD_BIN=/Users/kamogelomphekgoane/SNA-Restore-Rehearsal/mysql974-bin/bin/mysqld npm run test:local-mysql
```

Frontend:

```
CI=true npm test -- --watchAll=false --runInBand
npm run build
```

## Rollout gates still outstanding

- Approve a new maintenance window; expired windows do not authorize a pause.
- Obtain a fresh encrypted rollback backup and verify checksum/authenticated restore/counts while live writers are paused. The old rehearsal is not the fresh rollback backup. Passphrase must be entered privately.
- Verify the real outgoing Render instance drains completely before the backup; check other writers and outstanding transactions. Local tests cannot prove this hosted state.
- Verify executable production migration access via the approved MySQL-tSRY SSH/socket path before starting downtime. Keep public TLS checks enabled. Run booking-updates, security, slot-availability, active-booking-slots in that order only after the verified backup.
- Configure/verify FRONTEND_ORIGIN=https://www.snadriving.co.za, actual proxy hop count, database TLS trust/identity, and private operator key before the full release. Do not weaken TLS to bypass the existing public certificate issue.
- Confirm the Vercel production build's REACT_APP_API_URL points to the approved Render API. Git auto-deploy targets remain backend main on Render and frontend main on Vercel; do not push either main during preparation.
- Arrange private test login access and a controlled recovery-email recipient. Verify both deployed SHAs, HTTPS/CORS/proxy behavior, authenticated owner/instructor/learner flows, booking decisions/refunds/rebooking/slot closures, duplicate registration retries and recovery delivery. Recovery worker stays gated until the explicitly approved email/reopening check; do not send to existing learners as a test.
- Resolve how to run operator-gated browser checks without exposing the operator key in the frontend bundle. A local browser header override can be used privately; the ordinary frontend cannot bypass the gate by itself.

Keep public traffic open throughout this preparation. Commit IDs and final check results are reported separately so this document does not need a self-referential commit hash.

## Final results

- Backend: **82 passed, 0 failed, 0 skipped**, including real MySQL **9.7.4**, four migrations twice, same-name preservation, sessions/rate limits across instances, booking decisions/refunds/rebooking, registration idempotency, recovery retry, maintenance worker gating, real locked-payment drain, and active-email drain with the next job left queued.
- Frontend: **14 tests / 6 suites passed**. Production build compiled successfully. Existing non-blocking warnings: outdated Browserslist data and Node fs.F_OK deprecation.
- `git diff --check` passed. Frontend source and all migration files are unchanged. No live environment setting, database operation, production Git push or deployment was performed during reconciliation.
- The earlier timed-out test attempt was a test harness exit-listener race; the corrected complete run passed. No production credentials or real mail were used.
