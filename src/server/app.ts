import { Elysia } from "elysia";
import { resolve, sep } from "node:path";
import { healthModule } from "./modules/health";
import { PortalError, toApiProblem } from "./errors";
import type { PortalDatabase } from "./db/database";
import { changePassword, clearSessionCookie, currentUser, issuePasswordReset, login, logout, requestHasSameOrigin, requestIsSecure, resetPasswordWithToken, rotateSession } from "./auth";

export interface CreatePortalAppOptions {
  serveClient?: boolean;
  webRoot?: string;
  database?: PortalDatabase;
}

export function createPortalApp(options: CreatePortalAppOptions = {}) {
  const app = new Elysia({ name: "hanix-portal" })
    .onError(({ error, set }) => {
      const problem = toApiProblem(error);
      set.status = problem.status;
      set.headers["content-type"] = "application/problem+json; charset=utf-8";
      set.headers["cache-control"] = "no-store";
      return problem.body;
    })
    .use(healthModule(options.database))
    .post("/api/auth/login", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This sign-in request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const input = body as { username?: unknown; password?: unknown };
      if (typeof input?.username !== "string" || typeof input?.password !== "string") throw new PortalError(400, "bad_request", "Enter a username and password.");
      set.headers["cache-control"] = "no-store";
      const result = await login(options.database, input.username, input.password, requestIsSecure(request));
      if (!result.ok) {
        set.status = 401;
        return { code: result.locked ? "temporarily_locked" : "invalid_credentials", detail: result.locked ? "Too many failed attempts. Try again in 15 minutes." : "The username or password is incorrect." };
      }
      set.headers["set-cookie"] = result.cookie;
      set.headers["cache-control"] = "no-store";
      return { user: { username: result.user.username, displayName: result.user.displayName, permissions: result.user.mustChange ? [] : result.user.permissions, mustChange: result.user.mustChange } };
    }, { detail: { summary: "Sign in to HaNix Portal" } })
    .post("/api/auth/logout", async ({ request, set }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This sign-out request did not come from the Portal.");
      set.headers["set-cookie"] = options.database
        ? await logout(options.database, request, requestIsSecure(request))
        : clearSessionCookie(requestIsSecure(request));
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "End the current Portal session" } })
    .get("/api/bootstrap", async ({ request, set }) => {
      if (!options.database) {
        set.status = 401;
        set.headers["cache-control"] = "no-store";
        return { status: 401, code: "unauthorized", title: "Sign in required", detail: "Sign in to load your HaNix Portal session.", retryable: false };
      }
      const user = await currentUser(options.database, request);
      if (!user) {
        set.status = 401;
        set.headers["cache-control"] = "no-store";
        return { status: 401, code: "unauthorized", title: "Sign in required", detail: "Sign in to load your HaNix Portal session.", retryable: false };
      }
      set.headers["cache-control"] = "no-store";
      return {
        session: { username: user.username, displayName: user.displayName, permissions: user.mustChange ? [] : user.permissions, mustChange: user.mustChange },
        applications: [],
        workspaces: [],
      };
    }, { detail: { summary: "Authenticated Portal bootstrap" } })
    .post("/api/auth/change-password", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This password request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const user = await currentUser(options.database, request);
      if (!user) throw new PortalError(401, "unauthorized", "Sign in to change your password.");
      const input = body as { currentPassword?: unknown; newPassword?: unknown; confirmPassword?: unknown };
      if (typeof input?.currentPassword !== "string" || typeof input.newPassword !== "string" || typeof input.confirmPassword !== "string") {
        throw new PortalError(400, "bad_request", "Complete each password field.");
      }
      const result = await changePassword(options.database, user, input.currentPassword, input.newPassword, input.confirmPassword);
      if (!result.ok) throw new PortalError(400, "bad_request", result.message);
      set.headers["set-cookie"] = await rotateSession(options.database, user, requestIsSecure(request));
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "Change the current Portal password" } })
    .post("/api/admin/users/:userId/password-reset", async ({ request, params, set }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This reset request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const user = await currentUser(options.database, request);
      if (!user) throw new PortalError(401, "unauthorized", "Sign in to reset a user password.");
      if (user.mustChange) throw new PortalError(403, "forbidden", "Change the temporary password before administering Portal accounts.");
      if (!user.isGlobalAdmin) throw new PortalError(403, "forbidden", "Only a global administrator can reset passwords.");
      if (!/^[1-9][0-9]{0,17}$/.test(params.userId)) throw new PortalError(400, "bad_request", "The user identifier is invalid.");
      const token = await issuePasswordReset(options.database, params.userId, user.id);
      if (!token) throw new PortalError(404, "not_found", "The selected Portal user does not exist.");
      set.headers["cache-control"] = "no-store";
      return { token, expiresInSeconds: 600 };
    }, { detail: { summary: "Create a one-use password reset token" } })
    .post("/api/auth/reset-password", async ({ request, set, body }) => {
      if (!requestHasSameOrigin(request)) throw new PortalError(403, "forbidden", "This reset request did not come from the Portal.");
      if (!options.database) throw new PortalError(503, "unavailable", "Portal authentication is unavailable.");
      const input = body as { token?: unknown; newPassword?: unknown; confirmPassword?: unknown };
      if (typeof input?.token !== "string" || typeof input.newPassword !== "string" || typeof input.confirmPassword !== "string") {
        throw new PortalError(400, "bad_request", "Complete each password reset field.");
      }
      const result = await resetPasswordWithToken(options.database, input.token, input.newPassword, input.confirmPassword);
      if (!result.ok) throw new PortalError(400, "bad_request", result.message);
      set.headers["cache-control"] = "no-store";
      return { ok: true };
    }, { detail: { summary: "Redeem a single-use Portal password reset" } });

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
