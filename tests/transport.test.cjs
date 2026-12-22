const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const https = require('node:https');
const { send } = require('../lib/transport');

test('rejects private DNS answers before opening a socket', async () => {
  const original = https.request;
  https.request = () => { throw new Error('socket should not be opened'); };
  try {
    await assert.rejects(send({ url: 'https://hooks.example.com', secret: 'a'.repeat(32) },
      { eventId: 'e1', eventType: 'test', payload: {} },
      { lookup: async () => [{ address: '169.254.169.254', family: 4 }] }), /public IPv4/);
  } finally { https.request = original; }
});

test('pins checked address and signs exact request body', async () => {
  const original = https.request;
  let observed;
  https.request = (_url, options, response) => {
    observed = { options, body: '' };
    const req = new EventEmitter();
    req.end = (body) => {
      observed.body = body;
      const res = new EventEmitter();
      res.statusCode = 202;
      res.setEncoding = () => {};
      response(res);
      process.nextTick(() => { res.emit('data', 'accepted'); res.emit('end'); req.emit('close'); });
    };
    req.destroy = (error) => req.emit('error', error);
    return req;
  };
  try {
    const result = await send({ url: 'https://hooks.example.com/path', secret: 'a'.repeat(32) },
      { eventId: 'e1', eventType: 'test', payload: { count: 1 } },
      { lookup: async () => [{ address: '8.8.8.8', family: 4 }], timeoutMs: 1000 });
    assert.equal(result.statusCode, 202);
    assert.equal(observed.options.headers['idempotency-key'], 'e1');
    assert.equal(observed.options.headers['x-webhook-signature'], `sha256=${crypto.createHmac('sha256', 'a'.repeat(32)).update(observed.body).digest('hex')}`);
    await new Promise((resolve, reject) => observed.options.lookup('hooks.example.com', {}, (error, address) => error ? reject(error) : (assert.equal(address, '8.8.8.8'), resolve())));
  } finally { https.request = original; }
});
