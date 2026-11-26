// Both entrypoints use the same durable queue and retry policy.
export function startRecoveryWorker(queue, sendEmail, { pollMs = 1000 } = {}) {
  let stopping = false;
  let wake;
  const done = (async () => {
    while (!stopping) {
      try {
        // Drain ready jobs immediately; only idle/error paths wait.
        if (await queue.processOne(sendEmail)) continue;
      } catch {
        console.error('Recovery worker database operation failed; retrying.');
      }
      if (!stopping) await new Promise(resolve => {
        const timer = setTimeout(finish, pollMs);
        function finish() { clearTimeout(timer); wake = undefined; resolve(); }
        wake = finish;
      });
    }
  })();
  return { stop() { stopping = true; wake?.(); return done; } };
}

export function installShutdown(worker, pool, server) {
  let shutdown;
  const stop = () => {
    if (shutdown) return shutdown;
    // If a provider or DB hangs, leave the durable lease for startup reclamation.
    const deadline = setTimeout(() => {
      console.error('Shutdown deadline exceeded; pending recovery jobs remain in MySQL.');
      process.exit(1);
    }, 25000);
    shutdown = (async () => {
      try {
        await Promise.all([
          worker.stop(),
          server ? new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) : Promise.resolve(),
        ]);
        await pool.end();
      } catch {
        console.error('Shutdown failed.');
        process.exitCode = 1;
      } finally { clearTimeout(deadline); }
    })();
    return shutdown;
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
