'use strict';
const crypto = require('node:crypto');
const { parseEndpoint, send } = require('./transport');
const DELIVERY = 'plugin::reliable-webhooks.delivery';
const ATTEMPT = 'plugin::reliable-webhooks.attempt';

function validateConfig(config) {
  if (!config || !config.destinations || typeof config.destinations !== 'object') throw new Error('Webhook destinations are required');
  for (const [name, endpoint] of Object.entries(config.destinations)) {
    if (!/^[a-z0-9_-]{1,60}$/i.test(name) || !endpoint || typeof endpoint.secret !== 'string' || endpoint.secret.length < 32) throw new Error(`Invalid webhook destination or secret: ${name}`);
    parseEndpoint(endpoint.url);
  }
  for (const [key, min, max] of [['pollMs', 100, 60000], ['timeoutMs', 100, 60000], ['leaseMs', 1000, 300000], ['maxAttempts', 1, 100], ['retryBaseMs', 100, 86400000]]) {
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) throw new Error(`Invalid ${key}`);
  }
  if (config.leaseMs <= config.timeoutMs) throw new Error('leaseMs must exceed timeoutMs');
}

function backoff(attempt, baseMs) {
  return Math.min(24 * 3600000, baseMs * 2 ** Math.min(attempt - 1, 16));
}

function safeDelivery(row) {
  if (!row) return row;
  const { payload, leaseToken, ...safe } = row;
  return safe;
}

function createQueue(strapi, config, { transmit = send, now = () => new Date() } = {}) {
  const deliveries = () => strapi.db.query(DELIVERY);
  const attempts = () => strapi.db.query(ATTEMPT);
  const table = () => strapi.db.metadata.get(DELIVERY).tableName;
  const db = () => strapi.db.connection;

  async function enqueue({ destination, eventId, eventType, payload }) {
    if (!Object.hasOwn(config.destinations, destination)) throw new Error('Unknown webhook destination');
    if (typeof eventId !== 'string' || eventId.length < 1 || eventId.length > 200 ||
        typeof eventType !== 'string' || eventType.length < 1 || eventType.length > 200) throw new Error('Invalid event ID or type');
    const encoded = JSON.stringify(payload);
    if (!encoded || Buffer.byteLength(encoded) > 256000) throw new Error('Invalid or oversized webhook payload');
    const dedupeKey = crypto.createHash('sha256').update(`${destination}\0${eventId}`).digest('hex');
    const existing = await deliveries().findOne({ where: { dedupeKey } });
    if (existing) return safeDelivery(existing);
    try {
      return safeDelivery(await deliveries().create({ data: {
        dedupeKey, destination, eventId, eventType, payload, status: 'queued', attempts: 0,
        nextAttemptAt: now(),
      } }));
    } catch (error) {
      const raced = await deliveries().findOne({ where: { dedupeKey } });
      if (raced) return safeDelivery(raced);
      throw error;
    }
  }

  async function claim() {
    const instant = now();
    const candidates = await deliveries().findMany({
      where: { $or: [
        { status: 'queued', nextAttemptAt: { $lte: instant } },
        { status: 'processing', leaseUntil: { $lte: instant } },
      ] }, orderBy: { id: 'asc' }, limit: 20,
    });
    for (const row of candidates) {
      const token = crypto.randomUUID();
      const base = db()(table()).where('id', row.id).where('status', row.status);
      if (row.status === 'queued') base.where('next_attempt_at', '<=', instant);
      else base.where('lease_until', '<=', instant);
      const changed = await base.update({ status: 'processing', lease_until: new Date(instant.getTime() + config.leaseMs), lease_token: token });
      if (changed) return { ...row, leaseToken: token };
    }
    return null;
  }

  async function processOne() {
    const row = await claim();
    if (!row) return false;
    const startedAt = now();
    let response, error;
    try {
      const endpoint = config.destinations[row.destination];
      if (!endpoint) throw new Error('Destination removed from configuration');
      response = await transmit(endpoint, row, { timeoutMs: config.timeoutMs });
    } catch (caught) { error = caught instanceof Error ? caught.message : String(caught); }
    const finishedAt = now();
    const succeeded = !error && response.statusCode >= 200 && response.statusCode < 300;
    const number = row.attempts + 1;
    const status = succeeded ? 'delivered' : number >= config.maxAttempts ? 'failed' : 'queued';
    await attempts().create({ data: {
      deliveryId: row.id, number, startedAt, finishedAt,
      statusCode: response?.statusCode || null, responseBody: response?.responseBody || '',
      error: error || null, succeeded,
    } });
    await db()(table()).where({ id: row.id, status: 'processing', lease_token: row.leaseToken }).update({
      status, attempts: number, lease_until: null, lease_token: null,
      next_attempt_at: status === 'queued' ? new Date(finishedAt.getTime() + backoff(number, config.retryBaseMs)) : null,
      delivered_at: succeeded ? finishedAt : null,
      last_status_code: response?.statusCode || null,
      last_error: error || (succeeded ? null : `HTTP ${response.statusCode}`),
    });
    return true;
  }

  async function retry(id) {
    if (!Number.isInteger(id) || id < 1) throw new Error('Invalid delivery ID');
    const row = await deliveries().findOne({ where: { id } });
    if (!row || row.status !== 'failed') return false;
    const changed = await db()(table()).where({ id, status: 'failed' }).update({
      status: 'queued', attempts: 0, next_attempt_at: now(), last_error: null,
    });
    return !!changed;
  }

  async function list({ page = 1, pageSize = 25 } = {}) {
    const limit = Math.min(100, Math.max(1, Number(pageSize) || 25));
    const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
    const rows = await deliveries().findMany({ orderBy: { id: 'desc' }, limit, offset });
    return rows.map(safeDelivery);
  }
  async function detail(id) {
    const row = await deliveries().findOne({ where: { id } });
    if (!row) return null;
    return { delivery: safeDelivery(row), attempts: await attempts().findMany({ where: { deliveryId: id }, orderBy: { id: 'desc' }, limit: 100 }) };
  }
  return { enqueue, processOne, retry, list, detail };
}
module.exports = { createQueue, validateConfig, backoff, safeDelivery };
