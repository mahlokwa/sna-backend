import db from '../db/connection.js';
import { createRecoveryQueue } from '../services/recoveryQueue.js';
import { sendTokenEmail } from '../mailer.js';
import { startRecoveryWorker, installShutdown } from '../services/recoveryWorker.js';
const queue = createRecoveryQueue(db.promise());
installShutdown(startRecoveryWorker(queue, sendTokenEmail), db.promise());
