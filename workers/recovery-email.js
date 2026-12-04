import { createMaintenanceControl } from '../services/maintenance.js';
import db from '../db/connection.js';
import { createRecoveryQueue } from '../services/recoveryQueue.js';
import { sendTokenEmail } from '../mailer.js';
import { startRecoveryWorker, installShutdown } from '../services/recoveryWorker.js';
const queue = createRecoveryQueue(db.promise());
installShutdown(createMaintenanceControl().startWorker(() => startRecoveryWorker(queue, sendTokenEmail)), db.promise());
