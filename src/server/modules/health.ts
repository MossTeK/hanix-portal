import { Elysia } from "elysia";
import type { PortalDatabase } from "../db/database";

export function healthModule(database?: PortalDatabase) {
  return new Elysia({ name: "portal.health" })
    .get("/health", async ({ set }) => {
      if (database) {
        try {
          await database.check();
        } catch {
          set.status = 503;
          return { status: "unavailable" as const };
        }
      }
      return { status: "ok" as const };
    }, {
      detail: { summary: "Portal process health" },
    });
}
