import { timingSafeEqual } from 'node:crypto';

// Environment changes take effect on restart/deploy. Never put the key in frontend code.
export function createMaintenanceControl(env = process.env) {
  const mode = env.MAINTENANCE_MODE || 'false';
  if (!['true', 'false'].includes(mode)) throw Error('MAINTENANCE_MODE must be true or false');
  const enabled = mode === 'true';
  const key = env.MAINTENANCE_OPERATOR_KEY || '';
  if (enabled && key && !/^[a-f0-9]{64}$/i.test(key)) throw Error('MAINTENANCE_OPERATOR_KEY must be 32 random bytes encoded as hex');
  const expected = Buffer.from(key);
  return {
    enabled,
    middleware(req, res, next) {
      if (!enabled) return next();
      const supplied = Buffer.from(req.get('X-SNA-Maintenance-Key') || '');
      if (expected.length && supplied.length === expected.length && timingSafeEqual(supplied, expected)) return next();
      res.set('Cache-Control', 'no-store');
      res.set('Retry-After', '300');
      res.status(503).json({ message: 'SNA is undergoing maintenance. Bookings and payments are temporarily unavailable.' });
    },
    startWorker(start) {
      // No polling, claims or email deliveries while the public write pause is active.
      return enabled ? { stop: async () => {} } : start();
    },
  };
}
