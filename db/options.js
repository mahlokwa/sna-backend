import { connect, isIP } from 'node:net';
export function integerOption(value, fallback, name, min, max) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value))) throw new Error(`${name} must be an integer`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(`${name} is outside its allowed range`);
  return number;
}
export function databaseOptions(env) {
  if (env.DB_TLS && !['true', 'false'].includes(env.DB_TLS)) throw new Error('DB_TLS must be true or false');
  const tls = env.DB_TLS === 'true';
  const identity = env.DB_TLS_SERVERNAME;
  if (tls && isIP(identity || env.DB_HOST || '')) throw new Error('Verified TLS requires a DNS/certificate name, not an IP identity');
  if (identity && !tls) throw new Error('DB_TLS_SERVERNAME requires DB_TLS=true');
  if (identity && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,252}$/.test(identity)) throw new Error('Invalid DB_TLS_SERVERNAME');
  if (identity && !env.DB_HOST) throw new Error('DB_TLS_SERVERNAME requires DB_HOST');
  const port = integerOption(env.DB_PORT, 3306, 'DB_PORT', 1, 65535);
  if (env.DB_SSL_CA && !tls) throw new Error('DB_SSL_CA requires DB_TLS=true');
  if (env.DB_SOCKET && tls) throw new Error('Use DB_SOCKET for local tests or TCP with TLS, not both');
  return {
    // mysql2 verifies config.host. Keep the network destination separate when
    // the provider's authenticated certificate uses a different identity.
    host: identity || env.DB_HOST,
    ...(identity ? { stream: () => connect({ host: env.DB_HOST, port }) } : {}),
    ...(env.DB_SOCKET ? { socketPath: env.DB_SOCKET } : {}),
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
    port,
    connectionLimit: integerOption(env.DB_POOL_LIMIT, 10, 'DB_POOL_LIMIT', 1, 1000),
    queueLimit: integerOption(env.DB_QUEUE_LIMIT, 50, 'DB_QUEUE_LIMIT', 1, 10000),
    connectTimeout: integerOption(env.DB_CONNECT_TIMEOUT_MS, 3000, 'DB_CONNECT_TIMEOUT_MS', 100, 10000),
    waitForConnections: true,
    dateStrings: ['DATE'],
    ...(tls ? { ssl: { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2', ...(env.DB_SSL_CA ? { ca: env.DB_SSL_CA.replace(/\\n/g, '\n') } : {}) } } : {}),
  };
}
