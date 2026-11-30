import db from '../db/connection.js';

// Run after booking-updates with all writers stopped. Never deletes history.
const connection = await db.promise().getConnection();
try {
  const [statuses] = await connection.query("SHOW COLUMNS FROM bookings LIKE 'status'");
  if (statuses[0]?.Type !== 'varchar(20)') throw new Error('Run migrate:booking-updates first.');
  const expression = "CASE WHEN status IN ('cancelled', 'rejected') THEN NULL ELSE 1 END";
  const [columns] = await connection.query(`SELECT DATA_TYPE, GENERATION_EXPRESSION FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'active_slot'`);
  const normalize = value => value.toLowerCase().replaceAll("\\'", "'").replace(/_utf8mb4/g, '').replace(/[\s()`]/g, '');
  if (columns.length && (columns[0].DATA_TYPE !== 'tinyint' || normalize(columns[0].GENERATION_EXPRESSION) !== normalize(expression))) {
    throw new Error('Unexpected bookings.active_slot definition; inspect before proceeding: ' + JSON.stringify(columns[0]));
  }
  const [indexes] = await connection.query('SHOW INDEX FROM bookings');
  function checkIndex(name, expected) {
    const rows = indexes.filter(row => row.Key_name === name).sort((a,b) => a.Seq_in_index - b.Seq_in_index);
    if (rows.length && (rows.some(row => row.Non_unique !== 0 || row.Sub_part !== null) || rows.map(row => row.Column_name).join(',') !== expected)) {
      throw new Error(`Unexpected ${name} definition; inspect before proceeding.`);
    }
    return rows.length > 0;
  }
  const oldIndex = checkIndex('unique_truck_slot', 'truck_id,startTime,lessonDate');
  const newIndex = checkIndex('unique_active_truck_slot', 'truck_id,startTime,lessonDate,active_slot');
  if (!columns.length) await connection.query(`ALTER TABLE bookings ADD COLUMN active_slot TINYINT GENERATED ALWAYS AS (${expression}) STORED`);
  // Install replacement first: it also provides the truck_id foreign-key index.
  if (!newIndex) await connection.query('ALTER TABLE bookings ADD UNIQUE KEY unique_active_truck_slot (truck_id,startTime,lessonDate,active_slot)');
  if (oldIndex) await connection.query('ALTER TABLE bookings DROP INDEX unique_truck_slot');
  console.log('Active booking slots migration complete; history retained.');
} finally { connection.release(); await db.promise().end(); }
