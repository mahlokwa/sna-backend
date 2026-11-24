import { randomBytes, createHash } from 'node:crypto';

// Production injects a shared MySQL store. The Map fallback is for isolated unit tests.
export function createStaffAuth({ findStaff, now = Date.now, idleMs = 20 * 60 * 1000, lifetimeMs = 8 * 60 * 60 * 1000, principal = 'staff', tokenPrefix = '', store, active = person => Number(person.is_active) && ['instructor', 'employer'].includes(person.role) }) {
  const sessions = new Map();
  const digest = token => createHash('sha256').update(token).digest('hex');
  const prune = () => {
    for (const [key, session] of sessions) {
      if (session.expires <= now() || session.lastSeen + idleMs <= now()) sessions.delete(key);
    }
  };
  const issue = staffId => {
    prune();
    const token = randomBytes(32).toString('base64url');
    const session = { staffId, lastSeen: now(), expires: now() + lifetimeMs };
    if (store) return store.create(digest(token), session).then(() => tokenPrefix + token);
    sessions.set(digest(token), session);
    return tokenPrefix + token;
  };
  const authenticate = async (req, res, next) => {
    const header = req.headers.authorization || '';
    const raw = header.startsWith(`Bearer ${tokenPrefix}`) ? header.slice(7 + tokenPrefix.length) : '';
    const match = /^([A-Za-z0-9_-]{43})$/.exec(raw);
    prune();
    const key = match && digest(match[1]);
    try {
      const session = key && (store ? await store.getAndTouch(key, now(), idleMs) : sessions.get(key));
      if (!session) return res.status(401).json({ message: 'Please sign in again.' });
      const staff = await findStaff(session.staffId);
      if (!staff || !active(staff)) {
        if (store) await store.remove(key);
        else sessions.delete(key);
        return res.status(401).json({ message: 'Please sign in again.' });
      }
      session.lastSeen = now();
      req[principal] = staff;
      req.sessionKey = key;
      next();
    } catch { res.status(503).json({ message: 'Unable to verify your session.' }); }
  };
  const roles = (...allowed) => (req, res, next) => {
    if (!req.staff) return res.status(401).json({ message: 'Please sign in.' });
    if (!allowed.includes(req.staff.role)) return res.status(403).json({ message: 'This action is not permitted for your role.' });
    next();
  };
  const own = getId => (req, res, next) => {
    if (!req.staff) return res.status(401).json({ message: 'Please sign in.' });
    if (Number(getId(req)) !== Number(req.staff.staffId)) return res.status(403).json({ message: 'You can only access your own instructor records.' });
    next();
  };
  return { issue, authenticate, roles, own, logout: async (req, res) => {
    try {
      if (store) await store.remove(req.sessionKey);
      else sessions.delete(req.sessionKey);
      res.status(204).end();
    } catch { res.status(503).json({ message: 'Unable to revoke session. Please try again.' }); }
  } };
}
