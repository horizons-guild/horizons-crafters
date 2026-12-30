import { step } from './refresh.js';

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(step(env).then((status) => console.log(status)));
  },
  // No public surface: the workers.dev route is off, and anything that reaches this gets nothing.
  fetch() {
    return new Response(null, { status: 404 });
  },
};
