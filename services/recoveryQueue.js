import { randomUUID } from 'node:crypto';
import { withTransaction } from '../auth/mysqlStores.js';

export function createRecoveryQueue(pool, { now = Date.now, leaseMs = 120000, retryMs = 30000, maxAttempts = 5 } = {}) {
  async function enqueue(email) {
    // Unknown addresses are queued too: acknowledgement cannot reveal existence.
    await pool.query('INSERT INTO recovery_email_jobs (email, available_at, created_at) VALUES (?, ?, ?)', [email, now(), now()]);
  }
  async function claim() {
    return withTransaction(pool, async connection => {
      const [rows] = await connection.query(`SELECT * FROM recovery_email_jobs
        WHERE (status = 'pending' AND available_at <= ?) OR (status = 'processing' AND locked_until <= ?)
        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`, [now(), now()]);
      const job = rows[0];
      if (!job) return null;
      if (job.attempts >= maxAttempts) {
        await connection.query("UPDATE recovery_email_jobs SET status = 'failed', finished_at = ?, last_error = 'Retry limit reached', lock_token = NULL WHERE id = ?", [now(), job.id]);
        return null;
      }
      const lockToken = randomUUID();
      await connection.query("UPDATE recovery_email_jobs SET status = 'processing', attempts = attempts + 1, locked_until = ?, lock_token = ? WHERE id = ?", [now() + leaseMs, lockToken, job.id]);
      return { ...job, lockToken, attempts: job.attempts + 1 };
    });
  }
  async function processOne(sendEmail) {
    const job = await claim();
    if (!job) return false;
    try {
      const [customers] = await pool.query('SELECT customerId, fullName, email, booking_token FROM customers WHERE LOWER(email) = ? AND COALESCE(archived, 0) = 0', [job.email]);
      for (const customer of customers) {
        await sendEmail(customer.email, customer.fullName, customer.booking_token, `recovery-${job.id}-${customer.customerId}`);
      }
      await pool.query("UPDATE recovery_email_jobs SET status = 'sent', finished_at = ?, locked_until = NULL, lock_token = NULL, last_error = NULL WHERE id = ? AND lock_token = ?", [now(), job.id, job.lockToken]);
    } catch {
      await pool.query(`UPDATE recovery_email_jobs SET status = ?, available_at = ?, finished_at = ?, locked_until = NULL, lock_token = NULL, last_error = 'Delivery attempt failed' WHERE id = ? AND lock_token = ?`, [job.attempts >= maxAttempts ? 'failed' : 'pending', now() + retryMs * 2 ** (job.attempts - 1), job.attempts >= maxAttempts ? now() : null, job.id, job.lockToken]);
    }
    return true;
  }
  return { enqueue, claim, processOne };
}
