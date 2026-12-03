import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { default } from './app.js';

async function main() {
  const [{ buildApp }, { loadEnv }, { logger }] = await Promise.all([
    import('./app.js'),
    import('./config/env.js'),
    import('./lib/logger.js'),
  ]);

  const env = loadEnv();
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
