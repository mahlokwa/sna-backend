import db from '../db/connection.js';
import { normalizeName } from '../utils/bookingRules.js';
// Run during a maintenance window with the API stopped. Never deletes or merges learners.
const connection = await db.promise().getConnection();
try {
  const [customers] = await connection.query('SELECT customerId, fullName FROM customers');
  const [staffColumns] = await connection.query("SHOW COLUMNS FROM staff LIKE 'booking_enabled'");
  if (!staffColumns.length) await connection.query('ALTER TABLE staff ADD COLUMN booking_enabled BOOLEAN NOT NULL DEFAULT TRUE');
  await connection.query("ALTER TABLE bookings MODIFY COLUMN status VARCHAR(20) NOT NULL DEFAULT 'booked'");
  await connection.query("UPDATE bookings SET status = 'accepted' WHERE status = 'confirmed'");
  const [customerColumns] = await connection.query("SHOW COLUMNS FROM customers LIKE 'registration_name_key'");
  if (!customerColumns.length) await connection.query('ALTER TABLE customers ADD COLUMN registration_name_key VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL');
  const [oldIndexes] = await connection.query("SHOW INDEX FROM customers WHERE Key_name = 'unique_registration_name'");
  if (oldIndexes.length) await connection.query('ALTER TABLE customers DROP INDEX unique_registration_name');
  for (const { customerId: id, fullName } of customers) await connection.query('UPDATE customers SET registration_name_key = ? WHERE customerId = ?', [normalizeName(fullName || ''), id]);
  await connection.query('ALTER TABLE customers MODIFY COLUMN registration_name_key VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL');
  const [indexes] = await connection.query("SHOW INDEX FROM customers WHERE Key_name = 'registration_name_review'");
  if (!indexes.length) await connection.query('ALTER TABLE customers ADD INDEX registration_name_review (registration_name_key)');
  await connection.query(`CREATE TABLE IF NOT EXISTS registration_requests (
    request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    customer_id INT NULL,
    response_json JSON NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`);
  console.log('Booking updates migration complete.');
} finally { connection.release(); await db.promise().end(); }
