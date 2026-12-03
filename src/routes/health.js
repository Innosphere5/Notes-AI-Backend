export function registerHealthRoutes(app, deps) {
  app.get('/', async () => {
    return {
      service: 'notes-ai-backend',
      status: 'ok',
      time: new Date().toISOString(),
    };
  });

  app.get('/favicon.ico', async (_request, reply) => {
    return reply.status(204).send();
  });

  app.get('/healthz', async () => {
    return { status: 'ok', time: new Date().toISOString() };
  });

  app.get('/readyz', async (_request, reply) => {
    const checks = {
      database: false,
      storage: false,
      ai_keys: false,
    };

    try {
      await deps.db.ping();
      checks.database = true;
    } catch {
      checks.database = false;
    }

    try {
      const buckets = await deps.storage.pingBuckets();
      checks.storage = Boolean(buckets.photos && buckets.notes);
    } catch {
      checks.storage = false;
    }

    const aiStatus = deps.keyPool.getReadiness();
    checks.ai_keys = aiStatus.activeCount > 0;

    const ready = checks.database && checks.storage && checks.ai_keys;
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      checks,
      ai: aiStatus,
    });
  });
}
