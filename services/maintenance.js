import 'dotenv/config';
import { timingSafeEqual } from 'node:crypto';

export function createMaintenanceControl(env = process.env) {
  const mode = env.MAINTENANCE_MODE ?? 'false';
  if (!['true', 'false'].includes(mode)) throw new Error('MAINTENANCE_MODE must be true or false');
  let paused = mode === 'true';
  let draining = false;
  const key = env.MAINTENANCE_OPERATOR_KEY || '';
  if (paused && key && !/^[a-f0-9]{64}$/i.test(key)) throw new Error('MAINTENANCE_OPERATOR_KEY must be 32 random bytes encoded as hex');
  const expected = Buffer.from(key);
  let pending = 0;
  const waiters = new Set();
  function hold() {
    pending++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--pending === 0) {
        for (const resolve of waiters) resolve();
        waiters.clear();
      }
    };
  }
  return {
    hold,
    get enabled() { return paused; },
    pause() { paused = true; draining = true; },
    status() { return { maintenance: paused, pending }; },
    drained() { return pending === 0 ? Promise.resolve() : new Promise(resolve => waiters.add(resolve)); },
    middleware(req, res, next) {
      const supplied = Buffer.from(req.get?.('X-SNA-Maintenance-Key') || '');
      const operator = !draining && expected.length > 0 && supplied.length === expected.length && timingSafeEqual(supplied, expected);
      if (paused && !operator) {
        return res.set('Cache-Control', 'no-store').set('Retry-After', '300').status(503)
          .json({ message: 'SNA is undergoing maintenance. Bookings and payments are temporarily unavailable.' });
      }
      // Do not treat a disconnected client as completion: its callbacks may still write.
      res.once('finish', hold());
      next();
    },
    startWorker(start) { return paused ? { stop: async () => {} } : start(); },
    async track(task) {
      const release = hold();
      try { return await task(); } finally { release(); }
    },
  };
}

export const maintenance = createMaintenanceControl();

// Legacy routes enqueue follow-up queries before sending their HTTP response.
// Count through callback completion so chained queries cannot create a false idle gap.
export function trackCallbackQueries(pool, control = maintenance) {
  const query = pool.query;
  pool.query = function (...args) {
    const callback = args.at(-1);
    if (typeof callback !== 'function') throw new Error('Tracked pool queries require a callback');
    const release = control.hold();
    args[args.length - 1] = function (...results) {
      try { return callback.apply(this, results); } finally { release(); }
    };
    try { return query.apply(this, args); } catch (error) { release(); throw error; }
  };
  return pool;
}
