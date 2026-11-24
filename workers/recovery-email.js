import db from '../db/connection.js';
import { createRecoveryQueue } from '../services/recoveryQueue.js';
import { sendTokenEmail } from '../mailer.js';
const queue = createRecoveryQueue(db.promise());
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });
try {
  while (!stopping) {
    try { await queue.processOne(sendTokenEmail); }
    catch { console.error('Recovery worker database operation failed; retrying.'); }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
} finally { await db.promise().end(); }
