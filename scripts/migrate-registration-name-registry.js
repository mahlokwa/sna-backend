import db from '../db/connection.js';
import { normalizeName } from '../utils/bookingRules.js';
import { requireLearnerNameRegistry } from '../services/learnerNameRegistry.js';
// Explicit operator action only, with ALL customer writers stopped until the new API is live.
// Creates/seeds only the registry. Never changes customers, payments, bookings or tokens.
// DDL commits separately; a failed seed may leave an empty table. Re-running is safe.
const connection = await db.promise().getConnection();
try {
  const [rows] = await connection.query('SELECT fullName, registration_name_key FROM customers');
  const names = new Set();
  let inconsistent = 0;
  for (const row of rows) {
    const key = normalizeName(row.fullName || '');
    if (!key || Array.from(key).length > 255 || key !== row.registration_name_key) inconsistent++;
    names.add(key);
  }
  if (inconsistent) throw new Error(`Name registry migration blocked: ${inconsistent} invalid or inconsistent name keys. No records or schema changed. Review explicitly before retrying.`);
  await connection.query(`CREATE TABLE IF NOT EXISTS registration_name_registry (
    normalized_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY
  ) ENGINE=InnoDB`);
  await requireLearnerNameRegistry(connection, { checkCoverage: false });
  await connection.beginTransaction();
  try {
    for (const name of names) {
      await connection.query(`INSERT INTO registration_name_registry (normalized_name) VALUES (?)
        ON DUPLICATE KEY UPDATE normalized_name = normalized_name`, [name]);
    }
    await requireLearnerNameRegistry(connection);
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  console.log(`Name registry verified: ${rows.length} customers, ${names.size} distinct current names. Historical records and existing reservations unchanged.`);
} finally { connection.release(); await db.promise().end(); }
