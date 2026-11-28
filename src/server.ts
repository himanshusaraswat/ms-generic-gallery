import Fastify from 'fastify';
import app from './app';
import { createGcpLoggerOptions } from './plugins/observability';

const server = Fastify({
  logger: createGcpLoggerOptions(process.env.LOG_LEVEL || 'info')
});

void server.register(app);

const port = Number(process.env.PORT) || 3000;
const host = '0.0.0.0';

server.listen({ port, host }, (err, address) => {
  if (err) {
    server.log.error(err);
    process.exit(1);
  }
  server.log.info({ event: 'server_started', port, host }, `Server listening at ${address}`);
});

const shutdown = async (signal: string) => {
  server.log.info({ event: 'server_shutdown', signal }, `Received ${signal}, closing cleanly...`);
  try {
    await server.close();
    process.exit(0);
  } catch (err) {
    server.log.error({ err }, 'Error during graceful shutdown');
    process.exit(1);
  }
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
