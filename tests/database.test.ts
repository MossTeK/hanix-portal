import postgres from "postgres";
import { expect, test } from "bun:test";
import { connectPortalDatabase } from "../src/server/db/database";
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
      expect(firstRows.length).toBe(1);
      expect(firstRows[0]?.version).toBe("0001");
      const existingUsers = await first.sql`SELECT username FROM users`;
      expect(existingUsers.map((row) => row.username)).toEqual(["existing-admin"]);
      const readyApp = createPortalApp({ database: first });
      expect((await readyApp.handle(new Request("http://portal.test/health"))).status).toBe(200);
      await first.close();
      expect((await readyApp.handle(new Request("http://portal.test/health"))).status).toBe(503);
      const restarted = await connectPortalDatabase(options);
      const restartedRows = await restarted.sql`SELECT count(*)::int AS count FROM portal_schema_journal`;
      expect(restartedRows[0]?.count).toBe(1);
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
