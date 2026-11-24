export async function withTransaction(pool, work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
export function mysqlSessionStore(pool, principal) {
  return {
    async create(hash, session) {
      await pool.query('INSERT INTO auth_sessions (token_hash, principal, subject_id, last_seen, expires_at) VALUES (?, ?, ?, ?, ?)', [hash, principal, session.staffId, session.lastSeen, session.expires]);
    },
    async getAndTouch(hash, now, idleMs) {
      return withTransaction(pool, async connection => {
        const [rows] = await connection.query('SELECT * FROM auth_sessions WHERE token_hash = ? AND principal = ? FOR UPDATE', [hash, principal]);
        const session = rows[0];
        if (!session) return null;
        if (Number(session.expires_at) <= now || Number(session.last_seen) + idleMs <= now) {
          await connection.query('DELETE FROM auth_sessions WHERE token_hash = ? AND principal = ?', [hash, principal]);
          return null;
        }
        await connection.query('UPDATE auth_sessions SET last_seen = ? WHERE token_hash = ? AND principal = ?', [now, hash, principal]);
        return { staffId: session.subject_id };
      });
    },
    async remove(hash) { await pool.query('DELETE FROM auth_sessions WHERE token_hash = ? AND principal = ?', [hash, principal]); },
  };
}
export function mysqlRateStore(pool) {
  return {
    async increment(key, now, windowMs) {
      return withTransaction(pool, async connection => {
        // Upsert obtains an exclusive lock, including the first concurrent request.
        await connection.query(`INSERT INTO auth_rate_limits (counter_key, hits, expires_at) VALUES (?, 1, ?)
          ON DUPLICATE KEY UPDATE hits = IF(expires_at <= ?, 1, hits + 1), expires_at = IF(expires_at <= ?, ?, expires_at)`, [key, now + windowMs, now, now, now + windowMs]);
        const [rows] = await connection.query('SELECT hits, expires_at FROM auth_rate_limits WHERE counter_key = ?', [key]);
        return { count: rows[0].hits, until: Number(rows[0].expires_at) };
      });
    },
  };
}
