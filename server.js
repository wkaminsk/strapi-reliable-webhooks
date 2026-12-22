'use strict';
const { createQueue, validateConfig } = require('./lib/queue');
const policy = (action) => [{ name: 'admin::hasPermissions', config: { actions: [`plugin::reliable-webhooks.${action}`] } }];
let timer;
let busy = false;

module.exports = {
  config: { default: { destinations: {}, pollMs: 1000, timeoutMs: 10000, leaseMs: 30000, maxAttempts: 6, retryBaseMs: 5000 }, validator: validateConfig },
  contentTypes: {
    delivery: { schema: require('./content-types/delivery/schema.json') },
    attempt: { schema: require('./content-types/attempt/schema.json') },
  },
  services: { webhooks: ({ strapi }) => createQueue(strapi, strapi.config.get('plugin::reliable-webhooks')) },
  async bootstrap({ strapi }) {
    const config = strapi.config.get('plugin::reliable-webhooks');
    validateConfig(config);
    await strapi.service('admin::permission').actionProvider.registerMany([
      { section: 'plugins', displayName: 'Przeglądaj webhooki', uid: 'read', pluginName: 'reliable-webhooks' },
      { section: 'plugins', displayName: 'Ponów webhook', uid: 'retry', pluginName: 'reliable-webhooks' },
    ]);
    const queue = strapi.plugin('reliable-webhooks').service('webhooks');
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { for (let i = 0; i < 10 && await queue.processOne(); i++); }
      catch (error) { strapi.log.error(`Reliable webhooks worker: ${error.message}`); }
      finally { busy = false; }
    }, config.pollMs);
    timer.unref?.();
  },
  destroy() { if (timer) clearInterval(timer); timer = undefined; },
  routes: { admin: { type: 'admin', routes: [
    { method: 'GET', path: '/deliveries', handler: 'webhooks.list', config: { policies: policy('read') } },
    { method: 'GET', path: '/deliveries/:id', handler: 'webhooks.detail', config: { policies: policy('read') } },
    { method: 'POST', path: '/deliveries/:id/retry', handler: 'webhooks.retry', config: { policies: policy('retry') } },
  ] } },
  controllers: { webhooks: ({ strapi }) => {
    const queue = strapi.plugin('reliable-webhooks').service('webhooks');
    const id = (ctx) => Number(ctx.params.id);
    return {
      async list(ctx) { ctx.body = { deliveries: await queue.list(ctx.query) }; },
      async detail(ctx) {
        if (!Number.isSafeInteger(id(ctx)) || id(ctx) < 1) return ctx.badRequest('Invalid ID');
        const result = await queue.detail(id(ctx));
        if (!result) return ctx.notFound();
        ctx.body = result;
      },
      async retry(ctx) {
        if (!Number.isSafeInteger(id(ctx)) || id(ctx) < 1) return ctx.badRequest('Invalid ID');
        if (!await queue.retry(id(ctx))) return ctx.conflict('Only failed deliveries can be retried');
        ctx.body = { queued: true };
      },
    };
  } },
};
