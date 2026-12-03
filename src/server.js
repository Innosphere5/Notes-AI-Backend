import path from 'node:path';
import { fileURLToPath } from 'node:url';

let appPromise = null;

/**
 * Lazily build and cache the Fastify instance so Vercel cold starts
 * reuse the ready app across invocations and surface config errors cleanly.
 */
async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const [{ buildApp }, { env }] = await Promise.all([
        import('./app.js'),
        import('./config/env.js'),
      ]);
      const app = await buildApp({ env });
      await app.ready();
      return app;
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

/**
 * Vercel Serverless / Node HTTP request handler entrypoint.
 */
export default async function handler(req, res) {
  try {
    const app = await getApp();
    app.server.emit('request', req, res);
  } catch (err) {
    console.error('API handler error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: {
            code: 'INTERNAL',
            message: err?.message || 'API server failed to initialize',
          },
        })
      );
    }
  }
}

async function main() {
  const [{ buildApp }, { env }, { logger }] = await Promise.all([
    import('./app.js'),
    import('./config/env.js'),
    import('./lib/logger.js'),
  ]);

  const app = await buildApp({ env });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down API server');
    await app.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  logger.info({ port: env.PORT }, 'NoteDesk API server listening');
}

const isVercel = Boolean(process.env.VERCEL);
const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!isVercel && isMainModule) {
  main().catch((err) => {
    console.error('API server failed to start:', err?.message || err);
    process.exit(1);
  });
}
