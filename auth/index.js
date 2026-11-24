import { mysqlSessionStore, mysqlRateStore } from './mysqlStores.js';
import { createRateLimit } from './rateLimit.js';
import db from '../db/connection.js';
import { createStaffAuth } from './staffAuth.js';
export const staffAuth = createStaffAuth({ store: mysqlSessionStore(db.promise(), 'staff'), findStaff: async staffId => {
  const [rows] = await db.promise().query('SELECT staffId, fullName, role, is_active FROM staff WHERE staffId = ?', [staffId]);
  return rows[0];
} });

export function createLearnerAuth(findCustomer, options = {}) {
  return createStaffAuth({ ...options, findStaff: findCustomer, principal: 'learner', tokenPrefix: 'learner.', active: customer => !Number(customer.archived) });
}
export const learnerAuth = createLearnerAuth(async customerId => {
  const [rows] = await db.promise().query('SELECT customerId, archived FROM customers WHERE customerId = ?', [customerId]);
  return rows[0];
}, { store: mysqlSessionStore(db.promise(), 'learner') });
export function createAccess(staff = staffAuth, learner = learnerAuth) {
  const authenticate = (req, res, next) => (req.headers.authorization?.startsWith('Bearer learner.') ? learner : staff).authenticate(req, res, next);
  const customer = getId => (req, res, next) => {
    if (req.staff) return next(); // Both staff roles support learner administration and payment recording.
    if (!req.learner) return res.status(401).json({ message: 'Please sign in.' });
    if (Number(getId(req)) !== Number(req.learner.customerId)) return res.status(403).json({ message: 'You can only access your own learner records.' });
    next();
  };
  const learnerOnly = (req, res, next) => req.learner ? next() : res.status(403).json({ message: 'Learner sign-in required.' });
  return { authenticate, customer, learnerOnly };
}

export const sharedRateLimit = options => createRateLimit({ ...options, store: mysqlRateStore(db.promise()) });
