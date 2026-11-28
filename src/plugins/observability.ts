import { randomUUID } from 'node:crypto';
import { FastifyPluginAsync, FastifyServerOptions } from 'fastify';
import fp from 'fastify-plugin';

const PINO_TO_GCP_SEVERITY: Record<string, string> = {
  trace: 'DEBUG',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARNING',
  error: 'ERROR',
  fatal: 'CRITICAL'
};

/**
 * Returns Fastify logger configuration formatted cleanly for Google Cloud Logging
 * with zero extra telemetry SDK overhead (safe within 128 MiB Cloud Run limit).
 */
export function createGcpLoggerOptions(
  level: string = process.env.LOG_LEVEL || 'info'
): FastifyServerOptions['logger'] {
  return {
    level,
    messageKey: 'message',
    redact: {
      paths: [
        'req.headers["x-firebase-appcheck"]',
        'req.headers.authorization',
        'req.headers.cookie'
      ],
      censor: '[REDACTED]'
    },
    formatters: {
      level(label, number) {
        return {
          severity: PINO_TO_GCP_SEVERITY[label] || 'INFO',
          level: number
        };
      }
    }
  };
}

/**
 * Extracts a safe trace/correlation identifier from incoming GCP Cloud Trace
 * or client-supplied X-Request-Id / traceparent headers.
 */
export function extractTraceContext(
  headers: Record<string, string | string[] | undefined>,
  fallbackId: string,
  projectId: string = process.env.GCP_PROJECT_ID || 'meraki-public'
): { correlationId: string; gcpTrace?: string } {
  const rawTrace = headers['x-cloud-trace-context'];
  if (typeof rawTrace === 'string' && rawTrace.trim()) {
    const traceId = rawTrace.split('/')[0].trim();
    return {
      correlationId: traceId,
      gcpTrace: `projects/${projectId}/traces/${traceId}`
    };
  }

  const traceparent = headers['traceparent'];
  if (typeof traceparent === 'string' && traceparent.includes('-')) {
    const parts = traceparent.split('-');
    if (parts[1]) {
      return {
        correlationId: parts[1],
        gcpTrace: `projects/${projectId}/traces/${parts[1]}`
      };
    }
  }

  const rawRequestId = headers['x-request-id'];
  const correlationId =
    typeof rawRequestId === 'string' && rawRequestId.trim()
      ? rawRequestId.trim().slice(0, 64)
      : fallbackId || randomUUID();

  return { correlationId };
}

const observabilityPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('onRequest', async (req, reply) => {
    const { correlationId, gcpTrace } = extractTraceContext(req.headers, req.id);
    reply.header('x-request-id', correlationId);

    req.log = req.log.child({
      correlationId,
      ...(gcpTrace ? { 'logging.googleapis.com/trace': gcpTrace } : {})
    });
  });

  fastify.addHook('onResponse', async (req, reply) => {
    const url = req.url.split('?')[0];
    // Skip noisy healthcheck log bloat unless slow/failing
    const durationMs = Math.round(reply.elapsedTime * 100) / 100;
    if ((url === '/' || url === '/api/') && reply.statusCode < 400 && durationMs < 500) {
      return;
    }

    const mem = process.memoryUsage();
    req.log.info(
      {
        event: 'http_request_completed',
        method: req.method,
        route: req.routeOptions?.url || url,
        statusCode: reply.statusCode,
        durationMs,
        heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        rssMB: Math.round((mem.rss / 1024 / 1024) * 10) / 10
      },
      `${req.method} ${url} -> ${reply.statusCode} (${durationMs}ms)`
    );
  });
};

export default fp(observabilityPlugin, {
  name: 'observability'
});
