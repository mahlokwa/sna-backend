import { createHash } from 'node:crypto';
// Production uses a shared atomic MySQL store; tests can use the local fallback.
export function createRateLimit({ limit, windowMs, key = req => req.ip, now = Date.now, store, namespace = 'local' }) {
  const entries = new Map();
  return async (req, res, next) => {
    try {
    const time = now();
    for (const [id, entry] of entries) if (entry.until <= time) entries.delete(id);
    const id = createHash('sha256').update(`${namespace}:${String(key(req))}`).digest('hex');
    const entry = store ? await store.increment(id, time, windowMs) : entries.get(id) || { count: 0, until: time + windowMs };
    if (!store) { entries.set(id, entry); entry.count++; }
    if (entry.count > limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((entry.until - time) / 1000))));
      return res.status(429).json({ message: 'Too many attempts. Please try again later.' });
    }
    next();
    } catch { res.status(503).json({ message: 'Unable to process request. Please try again later.' }); }
  };
}
export const normalized = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
