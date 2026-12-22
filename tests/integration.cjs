'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { createStrapi } = require('@strapi/strapi');
const { createQueue } = require('../lib/queue');

const root = path.resolve(process.env.STRAPI_APP_DIR || path.resolve(__dirname, '../../..'));
process.env.DATABASE_FILENAME = '.tmp/webhooks-integration.db';
process.env.STRAPI_DISABLE_TELEMETRY = 'true';
process.env.APP_KEYS = 'integration-key-1,integration-key-2';
process.env.ADMIN_JWT_SECRET = 'integration-admin-secret';
process.env.API_TOKEN_SALT = 'integration-token-salt';
process.env.TRANSFER_TOKEN_SALT = 'integration-transfer-salt';
process.env.ENCRYPTION_KEY = 'integration-encryption-key';
process.env.JWT_SECRET = 'integration-jwt-secret';

(async () => {
  const strapi = createStrapi({ appDir: root, distDir: path.join(root, 'dist') });
  try {
    await strapi.load();
    require('../server').destroy(); // Stop the background worker while driving the queue deterministically.
    const config = { destinations: { test: { url: 'https://example.com/hook', secret: 'x'.repeat(32) } },
      pollMs: 1000, timeoutMs: 10000, leaseMs: 30000, maxAttempts: 2, retryBaseMs: 5000 };
    let time = new Date('2026-01-01T00:00:00.000Z');
    let calls = 0;
    const queue = () => createQueue(strapi, config, { now: () => time, transmit: async () => ({ statusCode: ++calls === 1 ? 503 : 204, responseBody: 'fixture' }) });
    const id = `integration-${Date.now()}`;
    const first = await queue().enqueue({ destination: 'test', eventId: id, eventType: 'integration.test', payload: { ok: true } });
    assert.equal(first.status, 'queued');
    assert.equal((await queue().enqueue({ destination: 'test', eventId: id, eventType: 'integration.test', payload: { ok: true } })).id, first.id);
    await queue().processOne();
    let detail = await queue().detail(first.id);
    assert.equal(detail.delivery.status, 'queued');
    assert.equal(detail.attempts[0].statusCode, 503);
    time = new Date(time.getTime() + 5000);
    await queue().processOne(); // A new queue instance simulates a restarted worker.
    detail = await queue().detail(first.id);
    assert.equal(detail.delivery.status, 'delivered');
    assert.deepEqual(detail.attempts.map((a) => a.statusCode), [204, 503]);
    assert.equal(calls, 2);
    console.log(`Integration passed: delivery ${first.id}, 2 attempts, persisted in SQLite`);
  } finally { await strapi.destroy(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
