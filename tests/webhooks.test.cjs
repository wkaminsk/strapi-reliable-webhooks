const test = require('node:test');
const assert = require('node:assert/strict');
const { publicIPv4, parseEndpoint } = require('../lib/transport');
const { backoff, validateConfig, safeDelivery } = require('../lib/queue');
const { createQueue } = require('../lib/queue');

test('rejects private and reserved destinations', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '203.0.113.1']) assert.equal(publicIPv4(ip), false);
  assert.equal(publicIPv4('8.8.8.8'), true);
  for (const url of ['http://example.com', 'https://user:pass@example.com', 'https://127.0.0.1', 'https://example.local']) assert.throws(() => parseEndpoint(url));
  assert.equal(parseEndpoint('https://hooks.example.com/path').hostname, 'hooks.example.com');
});

test('validates secrets and timing', () => {
  const config = { destinations: { primary: { url: 'https://example.com/hook', secret: 'a'.repeat(32) } }, pollMs: 1000, timeoutMs: 10000, leaseMs: 30000, maxAttempts: 6, retryBaseMs: 5000 };
  assert.doesNotThrow(() => validateConfig(config));
  assert.throws(() => validateConfig({ ...config, leaseMs: 10000 }));
  assert.throws(() => validateConfig({ ...config, destinations: { primary: { ...config.destinations.primary, secret: 'short' } } }));
});

test('retry backoff and admin data masking', () => {
  assert.deepEqual([1, 2, 3].map((n) => backoff(n, 5000)), [5000, 10000, 20000]);
  assert.deepEqual(safeDelivery({ id: 1, payload: { secret: 1 }, leaseToken: 'x' }), { id: 1 });
});

test('persists retry schedule across worker restart', async () => {
  const rows = [];
  const history = [];
  let instant = new Date('2026-01-01T00:00:00Z');
  const match = (row, where) => Object.entries(where).every(([key, value]) => key === '$or'
    ? value.some((part) => match(row, part))
    : value && typeof value === 'object' && '$lte' in value ? row[key] <= value.$lte : row[key] === value);
  const query = (kind) => ({
    findOne: async ({ where }) => (kind === 'delivery' ? rows : history).find((row) => match(row, where)) || null,
    findMany: async ({ where, limit }) => (kind === 'delivery' ? rows : history).filter((row) => !where || match(row, where)).slice(0, limit),
    create: async ({ data }) => { const row = { id: (kind === 'delivery' ? rows : history).length + 1, ...data }; (kind === 'delivery' ? rows : history).push(row); return row; },
  });
  const connection = () => {
    const filters = [];
    const builder = {
      where(key, op, value) { filters.push(typeof key === 'object' ? Object.fromEntries(Object.entries(key).map(([k, v]) => [k.replaceAll(/_([a-z])/g, (_, c) => c.toUpperCase()), v])) : { [key.replaceAll(/_([a-z])/g, (_, c) => c.toUpperCase())]: value === undefined ? op : { $lte: value } }); return builder; },
      async update(values) {
        const row = rows.find((item) => filters.every((filter) => match(item, filter)));
        if (!row) return 0;
        for (const [key, value] of Object.entries(values)) row[key.replaceAll(/_([a-z])/g, (_, c) => c.toUpperCase())] = value;
        return 1;
      },
    };
    return builder;
  };
  const strapi = { db: { query: (uid) => query(uid.endsWith('.delivery') ? 'delivery' : 'attempt'), metadata: { get: () => ({ tableName: 'deliveries' }) }, connection } };
  const config = { destinations: { primary: { url: 'https://example.com', secret: 'a'.repeat(32) } }, maxAttempts: 2, retryBaseMs: 5000, leaseMs: 30000, timeoutMs: 10000, pollMs: 1000 };
  let sent = 0;
  const make = () => createQueue(strapi, config, { now: () => instant, transmit: async () => { sent++; return { statusCode: sent === 1 ? 503 : 200, responseBody: 'ok' }; } });
  const first = make();
  const created = await first.enqueue({ destination: 'primary', eventId: 'evt-1', eventType: 'test', payload: { x: 1 } });
  assert.equal((await first.enqueue({ destination: 'primary', eventId: 'evt-1', eventType: 'test', payload: { x: 1 } })).id, created.id);
  assert.equal(rows.length, 1);
  await first.processOne();
  assert.equal(rows[0].status, 'queued');
  assert.equal(history[0].statusCode, 503);
  instant = new Date(instant.getTime() + 5000);
  await make().processOne();
  assert.equal(rows[0].status, 'delivered');
  assert.equal(history.length, 2);
  const second = await make().enqueue({ destination: 'primary', eventId: 'evt-2', eventType: 'test', payload: {} });
  Object.assign(rows[1], { status: 'processing', leaseUntil: new Date(instant.getTime() - 1), leaseToken: 'dead-worker' });
  await make().processOne();
  assert.equal(rows[1].status, 'delivered');
  assert.equal(rows[1].id, second.id);
  const failing = createQueue(strapi, { ...config, maxAttempts: 1 }, { now: () => instant, transmit: async () => ({ statusCode: 500, responseBody: 'failure' }) });
  const third = await failing.enqueue({ destination: 'primary', eventId: 'evt-3', eventType: 'test', payload: {} });
  await failing.processOne();
  assert.equal(rows[2].status, 'failed');
  assert.equal(await failing.retry(third.id), true);
  assert.equal(rows[2].status, 'queued');
  await make().processOne();
  assert.equal(rows[2].status, 'delivered');
  assert.equal(history.filter((a) => a.deliveryId === third.id).length, 2);
});
