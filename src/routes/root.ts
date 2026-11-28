import { FastifyPluginAsync } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { HealthcheckResponseSchema } from '../schemas/root.schema';

const root: FastifyPluginAsync = async (fastify, _opts): Promise<void> => {
  fastify.withTypeProvider<ZodTypeProvider>().get(
    '/',
    {
      schema: {
        description: 'System healthcheck and live MongoDB connectivity probe',
        tags: ['Healthcheck'],
        response: {
          200: HealthcheckResponseSchema
        }
      }
    },
    async function (_request, _reply) {
      let dbStatus = 'disconnected';
      const hasClusterConfig = Boolean(process.env.DB_HOST || process.env.MONGODB_URI);
      const redactedCluster = hasClusterConfig ? 'atlas-configured' : 'local/in-memory';
      const dbName = process.env.DB_NAME || 'generic-gallery';

      if ((fastify as any).mongo?.db) {
        try {
          if (typeof (fastify as any).mongo.db.command === 'function') {
            await (fastify as any).mongo.db.command({ ping: 1 });
            dbStatus = 'connected';
          } else {
            dbStatus = 'mock-dev';
          }
        } catch (err: any) {
          dbStatus = 'unhealthy';
          fastify.log.error(
            { event: 'mongodb_fallback_active', errMessage: err?.message },
            'Healthcheck MongoDB ping failed'
          );
        }
      }

      const overallStatus: 'ok' | 'degraded' =
        dbStatus === 'connected' || dbStatus === 'mock-dev' ? 'ok' : 'degraded';

      const mem = process.memoryUsage();

      return {
        status: overallStatus,
        root: true,
        service: 'ms-generic-gallery' as const,
        uptime: Math.round(process.uptime() * 100) / 100,
        timestamp: new Date().toISOString(),
        memory: {
          heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
          rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
          limitMB: 128
        },
        database: {
          status: dbStatus,
          cluster: redactedCluster,
          name: dbName
        }
      };
    }
  );
};

export default root;
