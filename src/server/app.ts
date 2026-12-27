import { Elysia } from "elysia";
import { resolve, sep } from "node:path";
import { healthModule } from "./modules/health";
import { PortalError, toApiProblem } from "./errors";
import type { PortalDatabase } from "./db/database";

export interface CreatePortalAppOptions {
  serveClient?: boolean;
  webRoot?: string;
  database?: PortalDatabase;
}

export function createPortalApp(options: CreatePortalAppOptions = {}) {
  const app = new Elysia({ name: "hanix-portal" })
    .use(healthModule(options.database))
    .get("/api/bootstrap", () => {
      const problem = toApiProblem(new PortalError(401, "unauthorized", "Sign in to load your HaNix Portal session."));
      return new Response(JSON.stringify(problem.body), {
        status: problem.status,
        headers: { "content-type": "application/problem+json; charset=utf-8", "cache-control": "no-store" },
      });
    }, { detail: { summary: "Authenticated Portal bootstrap" } })
    .onError(({ error, set }) => {
      const problem = toApiProblem(error);
      set.status = problem.status;
      return problem.body;
    });

  if (options.serveClient) {
    const root = resolve(options.webRoot ?? "dist/client");
    app
      .get("/", () => Bun.file(resolve(root, "index.html")))
      .get("/*", async ({ params, set }) => {
        const requested = typeof params["*"] === "string" ? params["*"] : "";
        const path = resolve(root, requested);
        if (path !== root && !path.startsWith(`${root}${sep}`)) {
          set.status = 404;
          return "Not found";
        }
        const file = Bun.file(path);
        if (!(await file.exists())) {
          set.status = 404;
          return "Not found";
        }
        return file;
      });
  }

  return app;
}
