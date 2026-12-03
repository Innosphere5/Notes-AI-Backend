import { buildApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';

async function main() {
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

main().catch((err) => {
  logger.fatal({ err_msg: err?.message }, 'API server failed to start');
  process.exit(1);
});
