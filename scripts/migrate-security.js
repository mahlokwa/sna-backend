import { readFile } from 'node:fs/promises';
import db from '../db/connection.js';
try {
  const sql = await readFile(new URL('../db/migrations/002-durable-security.sql', import.meta.url), 'utf8');
  for (const statement of sql.split(';').filter(s => s.trim())) await db.promise().query(statement);
  console.log('Durable security migration complete.');
} finally { await db.promise().end(); }
