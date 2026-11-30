import { readFile } from 'node:fs/promises';
import db from '../db/connection.js';
try {
  const sql = await readFile(new URL('../db/migrations/003-slot-availability.sql', import.meta.url), 'utf8');
  for (const statement of sql.split(';').filter(s => s.trim())) await db.promise().query(statement);
  console.log('Slot availability migration complete.');
} finally { await db.promise().end(); }
