import {createApp} from '../server/app.ts';
import type {Env} from '../server/env.ts';
import {runJdScheduledSync} from '../server/sync/providerSync.ts';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runJdScheduledSync(env));
    void event;
  },
};