import { maintenance } from '../services/maintenance.js';
import db from '../db/connection.js';
import { createRecoveryQueue } from '../services/recoveryQueue.js';
import { sendTokenEmail } from '../mailer.js';
import { startRecoveryWorker, installShutdown } from '../services/recoveryWorker.js';
const queue = createRecoveryQueue(db.promise());
installShutdown(maintenance.startWorker(() => startRecoveryWorker(queue, sendTokenEmail)), db.promise(), undefined, maintenance);
