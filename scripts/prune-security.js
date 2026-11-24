import db from '../db/connection.js';
try {
  const now = Date.now();
  await db.promise().query('DELETE FROM auth_sessions WHERE expires_at <= ? OR last_seen <= ?', [now, now - 20 * 60000]);
  await db.promise().query('DELETE FROM auth_rate_limits WHERE expires_at <= ?', [now]);
  // Seven-day retention; failed jobs should be monitored before pruning.
  await db.promise().query("DELETE FROM recovery_email_jobs WHERE status IN ('sent', 'failed') AND finished_at < ?", [now - 7 * 86400000]);
} finally { await db.promise().end(); }
