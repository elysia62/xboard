import { Hono } from "hono";
import type { AppEnv } from "../env";

/** Session compatibility for upstream clients. */
export const xboardCompatRoutes = new Hono<AppEnv>();
xboardCompatRoutes.get("/checkLogin", (c) =>
  c.json({
    data: {
      is_login: true,
      ...(c.get("user").is_admin ? { is_admin: true } : {}),
    },
  }),
);
