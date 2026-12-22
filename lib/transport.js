'use strict';
const dns = require('node:dns').promises;
const https = require('node:https');
const crypto = require('node:crypto');
const net = require('node:net');

function publicIPv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = p;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) || (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
}

function parseEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash ||
      !/^[a-z0-9.-]+$/i.test(url.hostname) || !url.hostname.includes('.') || url.hostname.endsWith('.local') || net.isIP(url.hostname)) {
    throw new Error('Webhook endpoint must be a public HTTPS DNS name without credentials or fragment');
  }
  return url;
}

async function send(endpoint, delivery, { lookup = dns.lookup, timeoutMs = 10000 } = {}) {
  const url = parseEndpoint(endpoint.url);
  const addresses = await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => entry.family !== 4 || !publicIPv4(entry.address))) {
    throw new Error('Webhook destination did not resolve exclusively to public IPv4 addresses');
  }
  const address = addresses[0].address;
  const body = JSON.stringify({ id: delivery.eventId, type: delivery.eventType, data: delivery.payload });
  const signature = crypto.createHmac('sha256', endpoint.secret).update(body).digest('hex');
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'POST', servername: url.hostname,
      lookup: (_host, _opts, cb) => cb(null, address, 4),
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        'x-webhook-id': delivery.eventId, 'x-webhook-signature': `sha256=${signature}`,
        'idempotency-key': delivery.eventId, 'user-agent': 'strapi-reliable-webhooks/0.1' },
    }, (res) => {
      let response = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { response = (response + chunk).slice(0, 2048); });
      res.on('end', () => resolve({ statusCode: res.statusCode || 0, responseBody: response }));
      res.on('error', reject);
    });
    const deadline = setTimeout(() => req.destroy(new Error('Webhook request timed out')), timeoutMs);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', reject);
    req.end(body);
  });
}
module.exports = { publicIPv4, parseEndpoint, send };
