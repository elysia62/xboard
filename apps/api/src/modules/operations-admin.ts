import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { body, db } from "../lib";
import { jobName, operationsStatus } from "../jobs/monitor";
import { runScheduledJob } from "../jobs/scheduler";
export const operationsAdminRoutes = new Hono<AppEnv>();
operationsAdminRoutes.get("/system/status", async (c) => {
  const operations = await operationsStatus(c.env);
  return c.json({
    data: { database: "ok", ...operations },
  });
});
operationsAdminRoutes.post("/system/jobs/run", async (c) => {
  const { job } = await body(c, z.object({ job: jobName }));
  const result = await runScheduledJob(c.env, job, "manual");
  await db(c.env).run(
    "INSERT INTO audit_log(actor_id,action,target,detail) VALUES(?,?,?,?)",
    [
      c.get("user").id,
      "system.job_run",
      job,
      JSON.stringify({ run_id: result.run_id, status: result.status }),
    ],
  );
  return c.json({ data: result });
});
