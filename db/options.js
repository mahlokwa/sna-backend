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
  if (env.DB_SSL_CA && !tls) throw new Error('DB_SSL_CA requires DB_TLS=true');
  if (env.DB_SOCKET && tls) throw new Error('Use DB_SOCKET for local tests or TCP with TLS, not both');
  return {
    host: env.DB_HOST,
    ...(env.DB_SOCKET ? { socketPath: env.DB_SOCKET } : {}),
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
    port: integerOption(env.DB_PORT, 3306, 'DB_PORT', 1, 65535),
    connectionLimit: integerOption(env.DB_POOL_LIMIT, 10, 'DB_POOL_LIMIT', 1, 1000),
    queueLimit: integerOption(env.DB_QUEUE_LIMIT, 50, 'DB_QUEUE_LIMIT', 1, 10000),
    connectTimeout: integerOption(env.DB_CONNECT_TIMEOUT_MS, 3000, 'DB_CONNECT_TIMEOUT_MS', 100, 10000),
    waitForConnections: true,
    dateStrings: ['DATE'],
    ...(tls ? { ssl: { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2', ...(env.DB_SSL_CA ? { ca: env.DB_SSL_CA.replace(/\\n/g, '\n') } : {}) } } : {}),
  };
}
