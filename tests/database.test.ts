import postgres from "postgres";
import { expect, test } from "bun:test";
import { connectPortalDatabase } from "../src/server/db/database";
import { bootstrapAdministrator, hashPassword } from "../src/server/auth";
import { createPortalApp } from "../src/server/app";

const adminUrl = process.env.HANIX_PORTAL_TEST_ADMIN_URL;

if (adminUrl) {
  test("applies the schema once and retains it after a database client restart", async () => {
    const databaseName = `portal_test_${crypto.randomUUID().replaceAll("-", "")}`;
    const admin = postgres(adminUrl);
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    await admin.end();
    const target = new URL(adminUrl);
    target.pathname = `/${databaseName}`;
    const options = {
      host: target.hostname,
      port: Number(target.port || "5432"),
      database: databaseName,
      user: decodeURIComponent(target.username),
      password: decodeURIComponent(target.password) || crypto.randomUUID(),
    };

    try {
      const setup = postgres({
        host: options.host,
        port: options.port,
        database: databaseName,
        username: options.user,
        password: options.password,
      });
      await setup`CREATE TABLE users (
        id bigserial PRIMARY KEY, username text UNIQUE NOT NULL, password_hash text NOT NULL,
        role text NOT NULL CHECK (role IN ('administrator','operator','viewer')),
        enabled boolean NOT NULL DEFAULT true, must_change boolean NOT NULL DEFAULT true
      )`;
      await setup`INSERT INTO users (username, password_hash, role) VALUES ('existing-admin', 'fixture-hash', 'administrator')`;
      await setup.end();

      const first = await connectPortalDatabase(options);
      const firstRows = await first.sql`SELECT version FROM portal_schema_journal`;
      expect(firstRows.map((row) => row.version)).toEqual(["0001", "0002", "0003"]);
      const existingUsers = await first.sql`SELECT username FROM users`;
      expect(existingUsers.map((row) => row.username)).toEqual(["existing-admin"]);
      const promoted = await first.sql`SELECT is_global_admin, must_change FROM users WHERE username = 'existing-admin'`;
      expect(promoted[0]).toMatchObject({ is_global_admin: true, must_change: true });
      expect(await bootstrapAdministrator(first, "a-secure-bootstrap-password")).toBe(false);
      await first.sql`UPDATE users SET password_hash = ${await hashPassword("a-secure-bootstrap-password")} WHERE username = 'existing-admin'`;
      const readyApp = createPortalApp({ database: first });
      expect((await readyApp.handle(new Request("http://portal.test/health"))).status).toBe(200);
      const login = await readyApp.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "https://portal.test", "x-forwarded-proto": "https" },
        body: JSON.stringify({ username: "existing-admin", password: "a-secure-bootstrap-password" }),
      }));
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Secure");
      const bootstrap = await readyApp.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: cookie!.split(";")[0]! } }));
      expect((await bootstrap.json()).session).toMatchObject({ mustChange: true, permissions: [] });
      const firstLoginUserId = String((await first.sql`SELECT id FROM users WHERE username = 'existing-admin'`)[0]?.id);
      const gatedAdminAction = await readyApp.handle(new Request(`http://portal.test/api/admin/users/${firstLoginUserId}/password-reset`, {
        method: "POST", headers: { origin: "https://portal.test", "x-forwarded-proto": "https", cookie: cookie!.split(";")[0]! },
      }));
      expect(gatedAdminAction.status).toBe(403);
      const changed = await readyApp.handle(new Request("http://portal.test/api/auth/change-password", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: cookie!.split(";")[0]! },
        body: JSON.stringify({ currentPassword: "a-secure-bootstrap-password", newPassword: "a-new-secure-password", confirmPassword: "a-new-secure-password" }),
      }));
      expect(changed.status).toBe(200);
      const nextCookie = changed.headers.get("set-cookie")!.split(";")[0]!;
      const afterChange = await readyApp.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: nextCookie } }));
      expect((await afterChange.json()).session.mustChange).toBe(false);
      const userId = String((await first.sql`SELECT id FROM users WHERE username = 'existing-admin'`)[0]?.id);
      const issued = await readyApp.handle(new Request(`http://portal.test/api/admin/users/${userId}/password-reset`, {
        method: "POST", headers: { origin: "http://portal.test", cookie: nextCookie },
      }));
      expect(issued.status).toBe(200);
      const resetToken = (await issued.json()).token as string;
      const reset = await readyApp.handle(new Request("http://portal.test/api/auth/reset-password", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ token: resetToken, newPassword: "a-reset-secure-password", confirmPassword: "a-reset-secure-password" }),
      }));
      expect(reset.status).toBe(200);
      expect((await readyApp.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: nextCookie } }))).status).toBe(401);
      const replay = await readyApp.handle(new Request("http://portal.test/api/auth/reset-password", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ token: resetToken, newPassword: "a-reset-secure-password", confirmPassword: "a-reset-secure-password" }),
      }));
      expect(replay.status).toBe(400);
      const logout = await readyApp.handle(new Request("http://portal.test/api/auth/logout", { method: "POST", headers: { origin: "http://portal.test", cookie: nextCookie } }));
      expect(logout.status).toBe(200);
      expect((await readyApp.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: nextCookie } }))).status).toBe(401);
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const failedLogin = await readyApp.handle(new Request("http://portal.test/api/auth/login", {
          method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
          body: JSON.stringify({ username: "unknown-user", password: "wrong-password" }),
        }));
        expect(failedLogin.status).toBe(401);
        if (attempt === 5) expect((await failedLogin.json()).code).toBe("temporarily_locked");
      }
      await first.close();
      expect((await readyApp.handle(new Request("http://portal.test/health"))).status).toBe(503);
      const restarted = await connectPortalDatabase(options);
      const restartedRows = await restarted.sql`SELECT count(*)::int AS count FROM portal_schema_journal`;
      expect(restartedRows[0]?.count).toBe(3);
      await restarted.close();
    } finally {
      const cleanup = postgres(adminUrl);
      await cleanup.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await cleanup.end();
    }
  });
} else {
  test.skip("PostgreSQL migration integration test requires HANIX_PORTAL_TEST_ADMIN_URL", () => {});
}
