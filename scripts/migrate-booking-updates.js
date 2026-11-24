import db from '../db/connection.js';
import { normalizeName } from '../utils/bookingRules.js';
// Run during a maintenance window with the API stopped. Never deletes or merges learners.
const connection = await db.promise().getConnection();
try {
  const [customers] = await connection.query('SELECT customerId, fullName FROM customers');
  const names = new Map();
  for (const customer of customers) {
    const key = normalizeName(customer.fullName || '');
    if (!key || names.has(key)) throw new Error(`Resolve empty/duplicate learner names before migration (customer IDs ${names.get(key) || ''}, ${customer.customerId}). No learners have been deleted.`);
    names.set(key, customer.customerId);
  }
  const [staffColumns] = await connection.query("SHOW COLUMNS FROM staff LIKE 'booking_enabled'");
  if (!staffColumns.length) await connection.query('ALTER TABLE staff ADD COLUMN booking_enabled BOOLEAN NOT NULL DEFAULT TRUE');
  await connection.query("ALTER TABLE bookings MODIFY COLUMN status VARCHAR(20) NOT NULL DEFAULT 'booked'");
  await connection.query("UPDATE bookings SET status = 'accepted' WHERE status = 'confirmed'");
  const [customerColumns] = await connection.query("SHOW COLUMNS FROM customers LIKE 'registration_name_key'");
  if (!customerColumns.length) await connection.query('ALTER TABLE customers ADD COLUMN registration_name_key VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL');
  for (const [key, id] of names) await connection.query('UPDATE customers SET registration_name_key = ? WHERE customerId = ?', [key, id]);
  await connection.query('ALTER TABLE customers MODIFY COLUMN registration_name_key VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL');
  const [indexes] = await connection.query("SHOW INDEX FROM customers WHERE Key_name = 'unique_registration_name'");
  if (!indexes.length) await connection.query('ALTER TABLE customers ADD UNIQUE KEY unique_registration_name (registration_name_key)');
  console.log('Booking updates migration complete.');
} finally { connection.release(); await db.promise().end(); }
