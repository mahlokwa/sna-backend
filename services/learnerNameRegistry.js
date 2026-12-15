// The registry is a permanent set of used names, not a one-to-one customer mapping.
// Archived/deleted customers keep their names reserved. Never cascade/delete reservations.
export async function requireLearnerNameRegistry(connection, { checkCoverage = true } = {}) {
  try {
    const [tables] = await connection.query("SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'registration_name_registry'");
    const [columns] = await connection.query("SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'registration_name_registry'");
    const [indexes] = await connection.query("SHOW INDEX FROM registration_name_registry WHERE Key_name = 'PRIMARY'");
    if (tables[0]?.ENGINE !== 'InnoDB' || columns.length !== 1 || columns[0].COLUMN_NAME !== 'normalized_name' || columns[0].COLUMN_TYPE !== 'varchar(255)' || columns[0].IS_NULLABLE !== 'NO' || columns[0].COLLATION_NAME !== 'utf8mb4_bin' || indexes.length !== 1 || Number(indexes[0].Non_unique) !== 0 || indexes[0].Column_name !== 'normalized_name' || indexes[0].Sub_part != null) throw new Error('Invalid registry schema');
    if (checkCoverage) {
      const [missing] = await connection.query(`SELECT 1 FROM customers c
        LEFT JOIN registration_name_registry r ON r.normalized_name = c.registration_name_key
        WHERE r.normalized_name IS NULL OR c.registration_name_key = '' LIMIT 1`);
      if (missing.length) throw new Error('Registry backfill incomplete');
    }
  } catch {
    throw Object.assign(new Error('Registration is temporarily unavailable. Please contact the office.'), { status: 503 });
  }
}
