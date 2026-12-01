import app from "../apps/api/src/index";
import { flushOutbox } from "../apps/api/src/modules/mail";
import type { Env } from "../apps/api/src/env";

// Test-only entrypoint: production does not expose a mail flush HTTP endpoint.
export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env) {
    await flushOutbox(env);
  },
} satisfies ExportedHandler<Env>;
