import { requireLearnerNameRegistry } from '../services/learnerNameRegistry.js';
import express from 'express';

export function createHealthRouter(pool) {
  const router = express.Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/live', (req, res) => res.json({ status: 'alive' }));
  router.get('/ready', async (req, res) => {
    try {
      // Resolve required tables/columns without reading personal data or scanning rows.
      await pool.query({ timeout: 2000, sql: `SELECT
        s.token_hash, s.principal, s.subject_id, s.last_seen, s.expires_at,
        r.counter_key, r.hits, r.expires_at,
        q.id, q.email, q.status, q.attempts, q.available_at, q.locked_until, q.lock_token, q.created_at, q.finished_at, q.last_error,
        c.registration_name_key, c.booking_token, c.lessonsUsed,
        slots.instructor_id, slots.lesson_date, slots.start_time, slots.enabled, b.status, rr.request_id, rr.payload_hash, rr.response_json
        FROM auth_sessions s, auth_rate_limits r, recovery_email_jobs q, customers c, instructor_slot_availability slots, bookings b, registration_requests rr
        WHERE 1 = 0` });
      await requireLearnerNameRegistry(pool);
      res.json({ status: 'ready' });
    } catch { res.status(503).json({ status: 'not_ready' }); }
  });
  return router;
}
