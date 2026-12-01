import app from "../apps/api/src/index";
import type { Env } from "../apps/api/src/env";
import { jobName, runRecordedJob } from "../apps/api/src/jobs/monitor";

// Test-only injection point. These routes are never present in the production Worker entry.
export default {
  ...app,
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(request.url).pathname === "/__operations/record") {
      const input = (await request.json()) as {
        job: string;
        mode: string;
        key?: string;
      };
      const result = await runRecordedJob(
        env,
        jobName.parse(input.job),
        "test",
        async () => {
          if (input.mode === "fail") {
            const error = new Error(
              "fixture-private-customer@example.test secret-body",
            );
            error.name = "secret-provider-name";
            throw error;
          }
          if (input.mode === "hold")
            await fetch("https://operations.fixture.test/" + input.key);
          return { processed: 2, failed: input.mode === "partial" ? 1 : 0 };
        },
      );
      return Response.json(result);
    }
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
