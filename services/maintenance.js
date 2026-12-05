import 'dotenv/config';

export function createMaintenanceControl(mode = 'false') {
  if (!['true', 'false'].includes(mode)) throw new Error('MAINTENANCE_MODE must be true or false');
  let paused = mode === 'true';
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
    pause() { paused = true; },
    status() { return { maintenance: paused, pending }; },
    drained() { return pending === 0 ? Promise.resolve() : new Promise(resolve => waiters.add(resolve)); },
    middleware(req, res, next) {
      if (paused) {
        return res.set('Cache-Control', 'no-store').set('Retry-After', '300').status(503)
          .json({ message: 'SNA is undergoing maintenance. Bookings and payments are temporarily unavailable.' });
      }
      // Do not treat a disconnected client as completion: its callbacks may still write.
      res.once('finish', hold());
      next();
    },
    async track(task) {
      const release = hold();
      try { return await task(); } finally { release(); }
    },
  };
}

export const maintenance = createMaintenanceControl(process.env.MAINTENANCE_MODE ?? 'false');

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
