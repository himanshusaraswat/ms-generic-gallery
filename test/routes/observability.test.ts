import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { buildApp } from '../helpers/build-app';
import { createGcpLoggerOptions, extractTraceContext } from '../../src/plugins/observability';

test('Observability: GET / redacts DB_HOST and includes 128 MiB memory metrics', async () => {
  const prevHost = process.env.DB_HOST;
  process.env.DB_HOST = 'secret-cluster.mongodb.net';

  try {
    const app = await buildApp({});
    const response = await app.inject({
      method: 'GET',
      url: '/'
    });

    assert.equal(response.statusCode, 200);
    const data = response.json();
    assert.equal(data.database.cluster, 'atlas-configured');
    assert.equal(JSON.stringify(data).includes('secret-cluster.mongodb.net'), false);
    assert.equal(data.memory.limitMB, 128);
    assert.ok(typeof data.memory.heapUsedMB === 'number');
    await app.close();
  } finally {
    if (prevHost === undefined) {
      delete process.env.DB_HOST;
    } else {
      process.env.DB_HOST = prevHost;
    }
  }
});

test('Observability: x-request-id header is echoed and correlation trace parses Cloud Trace headers', async () => {
  const app = await buildApp({});
  const response = await app.inject({
    method: 'GET',
    url: '/',
    headers: {
      'x-request-id': 'fe-session-abc-123'
    }
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-request-id'], 'fe-session-abc-123');
  await app.close();

  const cloudTrace = extractTraceContext(
    { 'x-cloud-trace-context': '105445aa7843bc8bf206b12000100000/1;o=1' },
    'fallback',
    'demo-project'
  );
  assert.equal(cloudTrace.correlationId, '105445aa7843bc8bf206b12000100000');
  assert.equal(
    cloudTrace.gcpTrace,
    'projects/demo-project/traces/105445aa7843bc8bf206b12000100000'
  );
});

test('Observability: GCP Pino logger options map severity levels and redact App Check headers', async () => {
  const chunks: string[] = [];
  const loggerOpts = createGcpLoggerOptions('info') as any;
  assert.equal(loggerOpts.messageKey, 'message');
  assert.deepEqual(loggerOpts.formatters.level('warn', 40), {
    severity: 'WARNING',
    level: 40
  });
  assert.deepEqual(loggerOpts.formatters.level('error', 50), {
    severity: 'ERROR',
    level: 50
  });

  const app = Fastify({
    logger: {
      ...loggerOpts,
      stream: {
        write(chunk: string) {
          chunks.push(chunk);
        }
      }
    }
  });
  app.log.warn({ req: { headers: { 'x-firebase-appcheck': 'top-secret-jwt' } } }, 'Token warning');
  await app.close();

  const combined = chunks.join('');
  assert.ok(combined.includes('"severity":"WARNING"'));
  assert.ok(combined.includes('"message":"Token warning"'));
  assert.equal(combined.includes('top-secret-jwt'), false);
});
