import postgres from "postgres";
import { expect, test } from "bun:test";
import { connectPortalDatabase } from "../src/server/db/database";
import { assignPortalGroupRoles, assignPortalUserRoles, authenticateExternalIdentity, bootstrapAdministrator, canUserAccessApplication, createExternalGroupMapping, createLocalUser, createPortalGroup, createPortalRole, currentUser, deleteExternalGroupMapping, deleteLocalUser, effectivePermissionSources, hashPassword, hasPermission, listLocalUserSessions, listLocalUsers, listPortalGroups, replaceApplicationGrants, setPortalGroupMembership, setPortalRolePermissions, updateLocalUserAccess } from "../src/server/auth";
import { createUserWorkspace, deleteUserWorkspace, duplicateUserWorkspace, getWorkspaceState, reorderUserWorkspaces, selectUserWorkspace, updateUserWorkspace } from "../src/server/workspaces";
import { createPortalApp } from "../src/server/app";
import { listUserWorkspaces } from "../src/server/workspaces";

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
      expect(firstRows.map((row) => row.version)).toEqual(["0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011"]);
      const homeWorkspaces = await listUserWorkspaces(first, String((await first.sql`SELECT id FROM users WHERE username = 'existing-admin'`)[0]?.id));
      expect(homeWorkspaces).toHaveLength(1);
      expect(homeWorkspaces[0]).toMatchObject({ name: "Home", icon: "home", isHome: true, sortOrder: 0, layout: { version: 1, items: [] } });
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
      expect(nextCookie).not.toBe(cookie!.split(";")[0]);
      expect((await readyApp.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: cookie!.split(";")[0]! } }))).status).toBe(401);
      const afterChange = await readyApp.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: nextCookie } }));
      expect((await afterChange.json()).session.mustChange).toBe(false);
      const bootstrapCredentialReuse = await readyApp.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "existing-admin", password: "a-secure-bootstrap-password" }),
      }));
      expect(bootstrapCredentialReuse.status).toBe(401);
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
      expect(restartedRows[0]?.count).toBe(11);
      const restartedHome = await listUserWorkspaces(restarted, String((await restarted.sql`SELECT id FROM users WHERE username = 'existing-admin'`)[0]?.id));
      expect(restartedHome.map((workspace) => workspace.id)).toEqual(homeWorkspaces.map((workspace) => workspace.id));
      await restarted.close();
    } finally {
      const cleanup = postgres(adminUrl);
      await cleanup.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await cleanup.end();
    }
  });

  test("creates one installation-specific global Administrator on a fresh installation", async () => {
    const databaseName = `portal_bootstrap_${crypto.randomUUID().replaceAll("-", "")}`;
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
      const database = await connectPortalDatabase(options);
      const initialPassword = "a-fresh-install-bootstrap-password";
      expect(await bootstrapAdministrator(database, initialPassword)).toBe(true);
      expect(await bootstrapAdministrator(database, "a-different-bootstrap-password")).toBe(false);
      const rows = await database.sql`SELECT id, username, password_hash, role, enabled, must_change, is_global_admin FROM users`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ username: "admin", role: "administrator", enabled: true, must_change: true, is_global_admin: true });
      expect(rows[0]?.password_hash).not.toBe(initialPassword);
      expect(String(rows[0]?.password_hash)).toStartWith("scrypt$32768$8$1$");
      const adminId = String(rows[0]?.id);
      expect(await listUserWorkspaces(database, adminId)).toMatchObject([{ name: "Home", isHome: true }]);
      expect(await updateLocalUserAccess(database, adminId, { enabled: false })).toEqual({ ok: false, reason: "last_global_admin" });
      expect(await updateLocalUserAccess(database, adminId, { isGlobalAdmin: false })).toEqual({ ok: false, reason: "last_global_admin" });
      expect(await deleteLocalUser(database, adminId)).toEqual({ ok: false, reason: "last_global_admin" });

      const app = createPortalApp({ database });
      const initialLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "admin", password: initialPassword }),
      }));
      expect(initialLogin.status).toBe(200);
      const initialCookie = initialLogin.headers.get("set-cookie")!.split(";")[0]!;
      await database.sql`UPDATE users SET enabled = false WHERE id = ${adminId}`;
      const recoveredPassword = "a-recovered-install-bootstrap-password";
      expect(await bootstrapAdministrator(database, recoveredPassword)).toBe(true);
      const recovered = await database.sql`SELECT enabled, must_change, is_global_admin, password_hash FROM users WHERE id = ${adminId}`;
      expect(recovered[0]).toMatchObject({ enabled: true, must_change: true, is_global_admin: true });
      expect(recovered[0]?.password_hash).not.toBe(rows[0]?.password_hash);
      expect((await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: initialCookie } }))).status).toBe(401);
      const recoveryLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "admin", password: recoveredPassword }),
      }));
      expect(recoveryLogin.status).toBe(200);
      const recoveryCookie = recoveryLogin.headers.get("set-cookie")!.split(";")[0]!;
      const recoveryBootstrap = await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: recoveryCookie } }));
      const recoveryBootstrapData = await recoveryBootstrap.json();
      expect(recoveryBootstrapData.session).toMatchObject({ mustChange: true, permissions: [] });
      expect(recoveryBootstrapData.workspaces).toMatchObject([{ name: "Home", isHome: true, layout: { version: 1, items: [] } }]);
      await database.sql`INSERT INTO users (username, password_hash, role, enabled, must_change, is_global_admin) VALUES ('second-admin', ${await hashPassword("a-second-admin-test-password")}, 'administrator', true, false, true)`;
      const secondAdmin = await database.sql`SELECT id FROM users WHERE username = 'second-admin'`;
      expect(await listUserWorkspaces(database, String(secondAdmin[0]?.id))).toMatchObject([{ name: "Home", isHome: true }]);
      const simultaneousChanges = await Promise.all([
        updateLocalUserAccess(database, adminId, { enabled: false }),
        updateLocalUserAccess(database, String(secondAdmin[0]?.id), { enabled: false }),
      ]);
      expect(simultaneousChanges.filter((result) => result.ok)).toHaveLength(1);
      const activeAdminCount = await database.sql`SELECT count(*)::int AS count FROM users WHERE enabled = true AND is_global_admin = true`;
      expect(activeAdminCount[0]?.count).toBe(1);
      const remainingAdmin = await database.sql`SELECT id FROM users WHERE enabled = true AND is_global_admin = true`;
      expect(await deleteLocalUser(database, String(remainingAdmin[0]?.id))).toEqual({ ok: false, reason: "last_global_admin" });
      await database.close();
    } finally {
      const cleanup = postgres(adminUrl);
      await cleanup.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await cleanup.end();
    }
  });

  test("workspace CRUD is owner-scoped, keeps Home reserved and persists selection", async () => {
    const databaseName = `portal_workspaces_${crypto.randomUUID().replaceAll("-", "")}`;
    const admin = postgres(adminUrl);
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    await admin.end();
    const target = new URL(adminUrl);
    target.pathname = `/${databaseName}`;
    const databaseOptions = {
      host: target.hostname,
      port: Number(target.port || "5432"),
      database: databaseName,
      user: decodeURIComponent(target.username),
      password: decodeURIComponent(target.password) || crypto.randomUUID(),
    };
    const database = await connectPortalDatabase(databaseOptions);
    try {
      const initialPassword = "workspace-admin-test-password";
      expect(await bootstrapAdministrator(database, initialPassword)).toBe(true);
      await database.sql`UPDATE users SET must_change = false WHERE username = 'admin'`;
      const app = createPortalApp({ database, appDirectory: { list: async () => [{ id: "vaultwarden", name: "Vaultwarden", description: "Password manager", url: "https://vaultwarden.example.invalid", version: "test", state: "healthy" }] } });
      const adminLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "admin", password: initialPassword }),
      }));
      const adminCookie = adminLogin.headers.get("set-cookie")!.split(";")[0]!;
      const initial = await getWorkspaceState(database, String((await database.sql`SELECT id FROM users WHERE username = 'admin'`)[0]?.id));
      expect(initial.workspaces).toMatchObject([{ name: "Home", isHome: true }]);
      expect(initial.selectedWorkspaceId).toBe(initial.workspaces[0]?.id);

      const crossOrigin = await app.handle(new Request("http://portal.test/api/workspaces", {
        method: "POST", headers: { "content-type": "application/json", origin: "https://attacker.invalid", cookie: adminCookie },
        body: JSON.stringify({ name: "Cross-origin", icon: "folder" }),
      }));
      expect(crossOrigin.status).toBe(403);

      const createdResponse = await app.handle(new Request("http://portal.test/api/workspaces", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ name: "Engineering", icon: "code" }),
      }));
      expect(createdResponse.status).toBe(201);
      const engineering = (await createdResponse.json()).workspace as { id: string; name: string; icon: string };
      expect(engineering).toMatchObject({ name: "Engineering", icon: "code" });
      const duplicateName = await app.handle(new Request("http://portal.test/api/workspaces", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ name: "engineering", icon: "folder" }),
      }));
      expect(duplicateName.status).toBe(409);
      const invalidIcon = await app.handle(new Request("http://portal.test/api/workspaces", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ name: "Invalid icon", icon: "../../etc/passwd" }),
      }));
      expect(invalidIcon.status).toBe(400);
      const renameHome = await app.handle(new Request(`http://portal.test/api/workspaces/${initial.workspaces[0]!.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ name: "Renamed Home" }),
      }));
      expect(renameHome.status).toBe(403);

      const duplicate = await app.handle(new Request(`http://portal.test/api/workspaces/${engineering.id}/duplicate`, {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({}),
      }));
      expect(duplicate.status).toBe(201);
      const copy = (await duplicate.json()).workspace as { id: string; name: string; icon: string };
      expect(copy).toMatchObject({ name: "Engineering copy", icon: "code" });
      const update = await app.handle(new Request(`http://portal.test/api/workspaces/${copy.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ name: "Operations", icon: "server", layout: { version: 1, gap: 16, items: [{ id: "app-vaultwarden", kind: "application", applicationId: "vaultwarden", x: 0, y: 0, width: 8, height: 5 }] } }),
      }));
      expect((await update.json()).workspace).toMatchObject({ name: "Operations", icon: "server", layout: { version: 1, gap: 16, items: [{ applicationId: "vaultwarden", width: 8 }] } });
      const overlappingLayout = await app.handle(new Request(`http://portal.test/api/workspaces/${copy.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ layout: { version: 1, gap: 12, items: [
          { id: "tile-one", kind: "application", applicationId: "vaultwarden", x: 0, y: 0, width: 7, height: 4 },
          { id: "tile-two", kind: "application", applicationId: "vaultwarden", x: 6, y: 0, width: 6, height: 4 },
        ] } }),
      }));
      expect(overlappingLayout.status).toBe(400);
      const order = await app.handle(new Request("http://portal.test/api/workspaces/order", {
        method: "PUT", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ workspaceIds: [initial.workspaces[0]!.id, copy.id, engineering.id] }),
      }));
      expect((await order.json()).workspaces.map((workspace: { id: string }) => workspace.id)).toEqual([initial.workspaces[0]!.id, copy.id, engineering.id]);
      const selected = await app.handle(new Request(`http://portal.test/api/workspaces/${copy.id}/select`, {
        method: "PUT", headers: { origin: "http://portal.test", cookie: adminCookie },
      }));
      expect(await selected.json()).toEqual({ selectedWorkspaceId: copy.id });
      const selectedBootstrap = await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: adminCookie } }));
      expect((await selectedBootstrap.json()).selectedWorkspaceId).toBe(copy.id);
      const restartedDatabase = await connectPortalDatabase(databaseOptions);
      const restartedState = await getWorkspaceState(restartedDatabase, String((await restartedDatabase.sql`SELECT id FROM users WHERE username = 'admin'`)[0]?.id));
      expect(restartedState.selectedWorkspaceId).toBe(copy.id);
      await restartedDatabase.close();
      const homeDelete = await app.handle(new Request(`http://portal.test/api/workspaces/${initial.workspaces[0]!.id}`, {
        method: "DELETE", headers: { origin: "http://portal.test", cookie: adminCookie },
      }));
      expect(homeDelete.status).toBe(403);

      const otherCreated = await createLocalUser(database, "workspace-owner", "a-workspace-owner-test-password", "viewer");
      if (!otherCreated.ok) throw new Error("The isolated workspace owner fixture could not be created.");
      await database.sql`UPDATE users SET must_change = false WHERE id = ${otherCreated.user.id}`;
      const otherLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "workspace-owner", password: "a-workspace-owner-test-password" }),
      }));
      const otherCookie = otherLogin.headers.get("set-cookie")!.split(";")[0]!;
      const unauthorizedApplication = await app.handle(new Request(`http://portal.test/api/workspaces/${initial.workspaces[0]!.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: otherCookie },
        body: JSON.stringify({ layout: { version: 1, gap: 12, items: [{ id: "app-vaultwarden", kind: "application", applicationId: "vaultwarden", x: 0, y: 0, width: 12, height: 5 }] } }),
      }));
      expect(unauthorizedApplication.status).toBe(403);
      expect((await (await app.handle(new Request("http://portal.test/api/workspaces", { headers: { cookie: otherCookie } }))).json()).workspaces).toMatchObject([{ name: "Home", isHome: true }]);
      const hiddenFromOther = await app.handle(new Request(`http://portal.test/api/workspaces/${engineering.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: otherCookie },
        body: JSON.stringify({ name: "Private edit" }),
      }));
      expect(hiddenFromOther.status).toBe(404);

      const removed = await app.handle(new Request(`http://portal.test/api/workspaces/${copy.id}`, {
        method: "DELETE", headers: { origin: "http://portal.test", cookie: adminCookie },
      }));
      expect(removed.status).toBe(200);
      const afterRemoval = await getWorkspaceState(database, String((await database.sql`SELECT id FROM users WHERE username = 'admin'`)[0]?.id));
      expect(afterRemoval.selectedWorkspaceId).toBe(initial.workspaces[0]?.id);
      expect(afterRemoval.workspaces.map((workspace) => workspace.id)).toEqual([initial.workspaces[0]?.id, engineering.id]);
      await database.close();
    } finally {
      const cleanup = postgres(adminUrl);
      await cleanup.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await cleanup.end();
    }
  });

  test("global Administrator can manage local users and revoke their sessions", async () => {
    const databaseName = `portal_user_admin_${crypto.randomUUID().replaceAll("-", "")}`;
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
      const database = await connectPortalDatabase(options);
      await bootstrapAdministrator(database, "a-user-admin-bootstrap-password");
      await database.sql`UPDATE users SET must_change = false WHERE username = 'admin'`;
      const app = createPortalApp({ database });
      const adminLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "admin", password: "a-user-admin-bootstrap-password" }),
      }));
      const adminCookie = adminLogin.headers.get("set-cookie")!.split(";")[0]!;
      expect((await app.handle(new Request("http://portal.test/api/admin/users"))).status).toBe(401);
      const protectedRole = await app.handle(new Request("http://portal.test/api/admin/users/1", {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ role: "operator" }),
      }));
      expect(protectedRole.status).toBe(409);
      const crossOriginCreate = await app.handle(new Request("http://portal.test/api/admin/users", {
        method: "POST", headers: { "content-type": "application/json", origin: "https://attacker.invalid", cookie: adminCookie },
        body: JSON.stringify({ username: "blocked-user", password: "a-member-initial-password", role: "viewer" }),
      }));
      expect(crossOriginCreate.status).toBe(403);
      const created = await app.handle(new Request("http://portal.test/api/admin/users", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ username: "member-one", password: "a-member-initial-password", role: "viewer" }),
      }));
      expect(created.status).toBe(201);
      const member = (await created.json()).user as { id: string; username: string; role: string; mustChange: boolean; isGlobalAdmin: boolean };
      expect(member).toMatchObject({ username: "member-one", role: "viewer", mustChange: true, isGlobalAdmin: false });
      expect((await app.handle(new Request("http://portal.test/api/admin/users", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ username: "member-one", password: "a-member-initial-password", role: "viewer" }),
      }))).status).toBe(409);

      const updated = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ username: "member-renamed", role: "operator" }),
      }));
      expect(updated.status).toBe(200);
      expect((await updated.json()).user).toMatchObject({ username: "member-renamed", role: "operator" });
      const listed = await app.handle(new Request("http://portal.test/api/admin/users", { headers: { cookie: adminCookie } }));
      expect((await listed.json()).users).toHaveLength(2);

      const memberLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "member-renamed", password: "a-member-initial-password" }),
      }));
      expect(memberLogin.status).toBe(200);
      const memberCookie = memberLogin.headers.get("set-cookie")!.split(";")[0]!;
      expect((await app.handle(new Request("http://portal.test/api/admin/users", { headers: { cookie: memberCookie } }))).status).toBe(403);
      const sessionsResponse = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}/sessions`, { headers: { cookie: adminCookie } }));
      const sessions = (await sessionsResponse.json()).sessions as { id: string; current: boolean }[];
      expect(sessionsResponse.status).toBe(200);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.current).toBe(false);
      const revoked = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}/sessions/${sessions[0]?.id}`, {
        method: "DELETE", headers: { origin: "http://portal.test", cookie: adminCookie },
      }));
      expect(revoked.status).toBe(200);
      expect((await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: memberCookie } }))).status).toBe(401);

      const issued = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}/password-reset`, {
        method: "POST", headers: { origin: "http://portal.test", cookie: adminCookie },
      }));
      expect(issued.status).toBe(200);
      const token = (await issued.json()).token as string;
      const reset = await app.handle(new Request("http://portal.test/api/auth/reset-password", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ token, newPassword: "a-member-reset-password", confirmPassword: "a-member-reset-password" }),
      }));
      expect(reset.status).toBe(200);
      const disabled = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}`, {
        method: "PATCH", headers: { "content-type": "application/json", origin: "http://portal.test", cookie: adminCookie },
        body: JSON.stringify({ enabled: false }),
      }));
      expect(disabled.status).toBe(200);
      const blockedLogin = await app.handle(new Request("http://portal.test/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" },
        body: JSON.stringify({ username: "member-renamed", password: "a-member-reset-password" }),
      }));
      expect(blockedLogin.status).toBe(401);
      const adminUsers = (await app.handle(new Request("http://portal.test/api/admin/users", { headers: { cookie: adminCookie } }))).json();
      const adminId = String((await adminUsers).users.find((user: { username: string }) => user.username === "admin").id);
      const adminSessionsResponse = await app.handle(new Request(`http://portal.test/api/admin/users/${adminId}/sessions`, { headers: { cookie: adminCookie } }));
      const adminSessions = (await adminSessionsResponse.json()).sessions as { id: string; current: boolean }[];
      expect(adminSessions.some((session) => session.current)).toBe(true);
      const selfRevoked = await app.handle(new Request(`http://portal.test/api/admin/users/${adminId}/sessions/${adminSessions.find((session) => session.current)?.id}`, {
        method: "DELETE", headers: { origin: "http://portal.test", cookie: adminCookie },
      }));
      expect(selfRevoked.headers.get("set-cookie")).toContain("Max-Age=0");
      expect((await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: adminCookie } }))).status).toBe(401);
      const logout = await app.handle(new Request("http://portal.test/api/auth/logout", { method: "POST", headers: { origin: "http://portal.test", cookie: adminCookie } }));
      expect(logout.status).toBe(200);
      await database.close();
    } finally {
      const cleanup = postgres(adminUrl);
      await cleanup.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await cleanup.end();
    }
  });

  test("groups, multi-membership and role assignment enforce valid references and refresh sessions", async () => {
    const databaseName = `portal_groups_${crypto.randomUUID().replaceAll("-", "")}`;
    const admin = postgres(adminUrl);
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    await admin.end();
    const target = new URL(adminUrl);
    target.pathname = `/${databaseName}`;
    const database = await connectPortalDatabase({ host: target.hostname, port: Number(target.port || "5432"), database: databaseName, user: decodeURIComponent(target.username), password: decodeURIComponent(target.password) || crypto.randomUUID() });
    try {
      await bootstrapAdministrator(database, "a-group-admin-bootstrap-password");
      await database.sql`UPDATE users SET must_change = false WHERE username = 'admin'`;
      const app = createPortalApp({ database, appDirectory: { list: async () => [
        { id: "notes", name: "Notes", description: "Managed notes", url: "https://notes.example.test", version: "1.2.3", state: "healthy" },
      ] } });
      const loginResponse = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "admin", password: "a-group-admin-bootstrap-password" }) }));
      const cookie = loginResponse.headers.get("set-cookie")!.split(";")[0]!;
      const adminUser = (await currentUser(database, new Request("http://portal.test", { headers: { cookie } })))!;
      await database.sql`INSERT INTO portal_permissions (permission_key, resource_type, action, description) VALUES ('identity.future.audit-export', 'identity', 'future.audit-export', 'Fixture permission added after role bootstrap') ON CONFLICT DO NOTHING`;
      expect(hasPermission(adminUser, "identity.future.audit-export")).toBe(true);
      const memberResponse = await app.handle(new Request("http://portal.test/api/admin/users", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie }, body: JSON.stringify({ username: "group-member", password: "a-group-member-password", role: "viewer" }) }));
      const member = (await memberResponse.json()).user as { id: string };
      const groupA = await createPortalGroup(database, "Engineering Team", "Operators");
      const groupB = await createPortalGroup(database, "On Call");
      expect(groupA.ok).toBe(true);
      expect(groupB.ok).toBe(true);
      if (!groupA.ok || !groupB.ok) throw new Error("Group fixture creation failed.");
      expect((await createPortalGroup(database, "Engineering Team")).reason).toBe("group_exists");
      const customRole = await createPortalRole(database, "notes-reader", "Notes Reader");
      expect(customRole.ok).toBe(true);
      if (!customRole.ok) throw new Error("Custom role fixture creation failed.");
      expect((await setPortalRolePermissions(database, customRole.id, [{ key: "application.read", resourceId: "notes" }])).ok).toBe(true);
      expect((await setPortalRolePermissions(database, customRole.id, [{ key: "application.future" }])).reason).toBe("unknown_permission");
      expect((await setPortalGroupMembership(database, groupA.group.id, member.id, true)).ok).toBe(true);
      expect((await setPortalGroupMembership(database, groupB.group.id, member.id, true)).ok).toBe(true);
      expect((await setPortalGroupMembership(database, "999999", member.id, true)).reason).toBe("not_found");
      expect((await assignPortalUserRoles(database, member.id, ["viewer"])).ok).toBe(true);
      await database.sql`UPDATE users SET must_change = false WHERE id = ${member.id}`;
      const memberLogin = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "group-member", password: "a-group-member-password" }) }));
      const memberCookie = memberLogin.headers.get("set-cookie")!.split(";")[0]!;
      expect((await assignPortalGroupRoles(database, groupA.group.id, ["operator", "notes-reader"])).ok).toBe(true);
      expect((await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: memberCookie } }))).status).toBe(401);
      expect((await assignPortalGroupRoles(database, groupB.group.id, ["missing-role"])).reason).toBe("unknown_role");
      const memberAfterRoleChange = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "group-member", password: "a-group-member-password" }) }));
      const memberCurrentCookie = memberAfterRoleChange.headers.get("set-cookie")!.split(";")[0]!;
      const accessOnlyResponse = await app.handle(new Request("http://portal.test/api/admin/users", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test", cookie }, body: JSON.stringify({ username: "app-access-only", password: "a-second-member-password", role: "viewer" }) }));
      const accessOnly = (await accessOnlyResponse.json()).user as { id: string };
      const appGrants = await app.handle(new Request("http://portal.test/api/admin/applications/notes/grants", { method: "PUT", headers: { "content-type": "application/json", origin: "http://portal.test", cookie }, body: JSON.stringify({ grants: [
        { type: "user", id: member.id, capability: "access" },
        { type: "user", id: accessOnly.id, capability: "access" },
        { type: "role", id: customRole.id, capability: "lifecycle" },
        { type: "group", id: groupB.group.id, capability: "access" },
      ] }) }));
      expect(appGrants.status).toBe(200);
      const memberPermissionUser = (await currentUser(database, new Request("http://portal.test", { headers: { cookie: memberCurrentCookie } })))!;
      expect(await canUserAccessApplication(database, memberPermissionUser, "notes", "access")).toBe(true);
      expect(await canUserAccessApplication(database, memberPermissionUser, "notes", "lifecycle")).toBe(true);
      const memberDirectory = await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: memberCurrentCookie } }));
      expect((await memberDirectory.json())).toMatchObject({ applicationsAvailable: true, applications: [{ id: "notes", url: "https://notes.example.test" }] });
      const allowedRoute = await app.handle(new Request("http://portal.test/api/applications/notes/authorize", { headers: { cookie: memberCurrentCookie } }));
      expect(allowedRoute.status).toBe(200);
      expect(allowedRoute.headers.get("cache-control")).toBe("no-store");
      const accessOnlyLogin = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "app-access-only", password: "a-second-member-password" }) }));
      const accessOnlyUser = (await currentUser(database, new Request("http://portal.test", { headers: { cookie: accessOnlyLogin.headers.get("set-cookie")!.split(";")[0]! } })))!;
      expect(await canUserAccessApplication(database, accessOnlyUser, "notes", "access")).toBe(true);
      expect(await canUserAccessApplication(database, accessOnlyUser, "notes", "lifecycle")).toBe(false);
      expect((await app.handle(new Request("http://portal.test/api/applications/notes/authorize?capability=lifecycle", { headers: { cookie: accessOnlyLogin.headers.get("set-cookie")!.split(";")[0]! } }))).status).toBe(403);
      expect((await app.handle(new Request("http://portal.test/api/applications/notes/authorize"))).status).toBe(401);
      expect(await canUserAccessApplication(database, adminUser, "notes", "access")).toBe(true);
      expect(await canUserAccessApplication(database, accessOnlyUser, "forgejo", "access")).toBe(false);
      const grantList = await app.handle(new Request("http://portal.test/api/admin/applications/notes/grants", { headers: { cookie } }));
      expect((await grantList.json()).grants).toHaveLength(4);
      const badAppGrant = await app.handle(new Request("http://portal.test/api/admin/applications/notes/grants", { method: "PUT", headers: { "content-type": "application/json", origin: "http://portal.test", cookie }, body: JSON.stringify({ grants: [{ type: "user", id: "999999", capability: "access" }] }) }));
      expect(badAppGrant.status).toBe(404);
      const memberGrantList = await app.handle(new Request("http://portal.test/api/admin/applications/notes/grants", { headers: { cookie: memberCurrentCookie } }));
      expect(memberGrantList.status).toBe(403);
      const revokeGrant = await app.handle(new Request("http://portal.test/api/admin/applications/notes/grants", { method: "PUT", headers: { "content-type": "application/json", origin: "http://portal.test", cookie }, body: JSON.stringify({ grants: [] }) }));
      expect(revokeGrant.status).toBe(200);
      expect(await canUserAccessApplication(database, memberPermissionUser, "notes", "access")).toBe(false);
      expect(await canUserAccessApplication(database, memberPermissionUser, "notes", "lifecycle")).toBe(false);
      expect((await app.handle(new Request("http://portal.test/api/applications/notes/authorize", { headers: { cookie: memberCurrentCookie } }))).status).toBe(403);
      const memberAfterRevoke = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "group-member", password: "a-group-member-password" }) }));
      const memberAfterRevokeCookie = memberAfterRevoke.headers.get("set-cookie")!.split(";")[0]!;
      const revokedDirectory = await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: memberAfterRevokeCookie } }));
      expect((await revokedDirectory.json())).toMatchObject({ applicationsAvailable: true, applications: [] });
      const userList = await app.handle(new Request("http://portal.test/api/admin/users", { headers: { cookie } }));
      const users = (await userList.json()).users as { id: string; roles: string[] }[];
      expect(users.find((user) => user.id === member.id)?.roles).toEqual(["notes-reader", "operator", "viewer"]);
      const memberAfterAssignment = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "group-member", password: "a-group-member-password" }) }));
      const memberSessionCookie = memberAfterAssignment.headers.get("set-cookie")!.split(";")[0]!;
      const effectiveSession = await app.handle(new Request("http://portal.test/api/bootstrap", { headers: { cookie: memberSessionCookie } }));
      const effectivePermissions = (await effectiveSession.json()).session.permissions as string[];
      expect(effectivePermissions).toContain("application:notes.read");
      expect(effectivePermissions).not.toContain("application:forgejo.read");
      expect((await effectivePermissionSources(database, member.id)).some((grant) => grant.permission === "application.read" && grant.resourceId === "notes" && grant.source.type === "group" && grant.source.slug === "engineering-team")).toBe(true);
      const groupList = await app.handle(new Request("http://portal.test/api/admin/groups", { headers: { cookie } }));
      const groups = (await groupList.json()).groups as { id: string; memberCount: number; roles: string[] }[];
      expect(groups.find((group) => group.id === groupA.group.id)).toMatchObject({ memberCount: 1, roles: ["notes-reader", "operator"] });
      const rolesList = await app.handle(new Request("http://portal.test/api/admin/roles", { headers: { cookie } }));
      const roleData = await rolesList.json();
      expect(roleData.roles.map((role: { key: string }) => role.key)).toEqual(["notes-reader", "operator", "viewer"]);
      expect(roleData.roles.find((role: { key: string }) => role.key === "notes-reader").permissions).toEqual([{ key: "application.read", resourceId: "notes" }]);
      const effectiveSources = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}/effective-permissions`, { headers: { cookie } }));
      expect((await effectiveSources.json()).grants.length).toBeGreaterThan(0);
      const unauthorizedLogin = await app.handle(new Request("http://portal.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://portal.test" }, body: JSON.stringify({ username: "group-member", password: "a-group-member-password" }) }));
      const unauthorized = await app.handle(new Request("http://portal.test/api/admin/groups", { headers: { cookie: unauthorizedLogin.headers.get("set-cookie")!.split(";")[0]! } }));
      expect(unauthorized.status).toBe(403);
      expect((await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}/effective-permissions`, { headers: { cookie: unauthorizedLogin.headers.get("set-cookie")!.split(";")[0]! } }))).status).toBe(403);
      const badRole = await app.handle(new Request(`http://portal.test/api/admin/users/${member.id}/roles`, { method: "PUT", headers: { "content-type": "application/json", origin: "http://portal.test", cookie }, body: JSON.stringify({ roles: ["missing-role"] }) }));
      expect(badRole.status).toBe(400);
      const localNamedAccount = await createLocalUser(database, "federated-name", "a-local-federated-password", "viewer");
      if (!localNamedAccount.ok) throw new Error("Local account fixture could not be created.");
      const externalClaims = { issuer: "https://auth.example.test/application/o/portal/", subject: "stable-subject-1", preferredUsername: "federated-name", displayName: "Federated User", email: "same@example.test" };
      const externalLogin = await authenticateExternalIdentity(database, externalClaims, true);
      if (!externalLogin.ok) throw new Error("Verified external identity could not be provisioned.");
      expect(externalLogin.user.id).not.toBe(localNamedAccount.user.id);
      expect(externalLogin.user).toMatchObject({ authSource: "authentik", displayName: "Federated User", mustChange: false, isGlobalAdmin: false, roles: ["viewer"] });
      await assignPortalGroupRoles(database, groupA.group.id, ["notes-reader"]);
      await assignPortalGroupRoles(database, groupB.group.id, ["operator"]);
      await setPortalGroupMembership(database, groupB.group.id, externalLogin.user.id, true);
      await replaceApplicationGrants(database, "notes", [{ type: "group", id: groupA.group.id, capability: "access" }], adminUser.id);
      const groupMapping = await createExternalGroupMapping(database, externalClaims.issuer, "engineering", groupA.group.id);
      expect(groupMapping.ok).toBe(true);
      const mappedLogin = await authenticateExternalIdentity(database, { ...externalClaims, groups: ["engineering"] }, true);
      if (!mappedLogin.ok) throw new Error("Mapped external group identity could not be refreshed.");
      expect(mappedLogin.user.roles).toContain("notes-reader");
      expect(mappedLogin.user.roles).toContain("operator");
      expect((await effectivePermissionSources(database, externalLogin.user.id)).some((grant) => grant.permission === "application.read" && grant.resourceId === "notes" && grant.source.type === "authentik-group" && grant.source.slug === "engineering-team")).toBe(true);
      expect((await listPortalGroups(database)).find((group) => group.id === groupA.group.id)?.members).toContain(externalLogin.user.id);
      expect(await canUserAccessApplication(database, mappedLogin.user, "notes", "access")).toBe(true);
      const mappedCurrentCookie = mappedLogin.cookie.split(";")[0]!;
      expect((await currentUser(database, new Request("https://portal.test", { headers: { cookie: mappedCurrentCookie } })))?.id).toBe(externalLogin.user.id);
      expect((await currentUser(database, new Request("https://portal.test", { headers: { cookie: mappedCurrentCookie } })))?.id).not.toBe(localNamedAccount.user.id);
      const unmappedLogin = await authenticateExternalIdentity(database, { ...externalClaims, groups: [] }, true);
      if (!unmappedLogin.ok) throw new Error("External group removal could not be synchronized.");
      expect(unmappedLogin.user.roles).not.toContain("notes-reader");
      expect(unmappedLogin.user.roles).toContain("operator");
      expect(await createExternalGroupMapping(database, externalClaims.issuer, "engineering", groupA.group.id)).toMatchObject({ ok: false, reason: "mapping_exists" });
      expect(await createExternalGroupMapping(database, externalClaims.issuer, "bad\nclaim", groupA.group.id)).toMatchObject({ ok: false, reason: "invalid_mapping" });
      expect(await createExternalGroupMapping(database, externalClaims.issuer, "unknown-target", "999999999999")).toMatchObject({ ok: false, reason: "group_not_found" });
      expect(await authenticateExternalIdentity(database, { ...externalClaims, groups: Array.from({ length: 101 }, (_, index) => `group-${index}`) }, true)).toMatchObject({ ok: false, reason: "invalid_identity" });
      expect(await authenticateExternalIdentity(database, { ...externalClaims, groups: ["engineering\nadmin"] }, true)).toMatchObject({ ok: false, reason: "invalid_identity" });
      expect(await authenticateExternalIdentity(database, { ...externalClaims, issuer: "https://user:password@auth.example.test/application/o/portal/" }, true)).toMatchObject({ ok: false, reason: "invalid_identity" });
      if (groupMapping.ok) expect(await deleteExternalGroupMapping(database, externalClaims.issuer, groupMapping.id)).toBe(true);
      expect((await currentUser(database, new Request("https://portal.test", { headers: { cookie: mappedCurrentCookie } })))?.roles).not.toContain("notes-reader");
      const oidcApp = createPortalApp({ database, oidc: {
        issuer: externalClaims.issuer,
        begin: async () => ({ state: "expected-state", nonce: "expected-nonce", codeVerifier: "expected-verifier", authorizationUrl: "https://auth.example.test/authorize" }),
        callbackUrl: (request) => new URL(`https://portal.test/api/oidc/callback${new URL(request.url).search}`),
        finish: async (_url, transaction) => {
          expect(transaction).toEqual({ state: "expected-state", nonce: "expected-nonce", codeVerifier: "expected-verifier" });
          return { issuer: externalClaims.issuer, subject: externalClaims.subject, claims: { preferred_username: "federated-name", name: "Federated User" } };
        },
      } });
      const callback = await oidcApp.handle(new Request("https://portal.test/api/oidc/callback?code=opaque&state=expected-state", {
        headers: { cookie: "hanix_portal_oidc_state=expected-state; hanix_portal_oidc_nonce=expected-nonce; hanix_portal_oidc_verifier=expected-verifier" },
      }));
      expect(callback.status).toBe(303);
      expect(callback.headers.get("location")).toBe("https://portal.test/");
      expect(callback.headers.getSetCookie()).toHaveLength(4);
      const callbackSessionCookie = callback.headers.getSetCookie().find((value) => value.startsWith("hanix_portal_session="))!.split(";")[0]!;
      expect((await currentUser(database, new Request("https://portal.test", { headers: { cookie: callbackSessionCookie } })))?.authSource).toBe("authentik");
      const mappingListDenied = await oidcApp.handle(new Request("https://portal.test/api/admin/identity/group-mappings"));
      expect(mappingListDenied.status).toBe(401);
      const mappingCreate = await oidcApp.handle(new Request("https://portal.test/api/admin/identity/group-mappings", {
        method: "POST", headers: { "content-type": "application/json", origin: "https://portal.test", cookie },
        body: JSON.stringify({ externalGroup: "support-team", groupId: groupA.group.id }),
      }));
      expect(mappingCreate.status).toBe(201);
      const mappingId = (await mappingCreate.json()).id as string;
      const mappingList = await oidcApp.handle(new Request("https://portal.test/api/admin/identity/group-mappings", { headers: { cookie } }));
      expect((await mappingList.json()).mappings).toContainEqual(expect.objectContaining({ id: mappingId, externalGroup: "support-team", groupSlug: "engineering-team" }));
      const mappingDelete = await oidcApp.handle(new Request(`https://portal.test/api/admin/identity/group-mappings/${mappingId}`, { method: "DELETE", headers: { origin: "https://portal.test", cookie } }));
      expect(mappingDelete.status).toBe(200);
      const externalCookie = externalLogin.cookie.split(";")[0]!;
      const externalCurrent = (await currentUser(database, new Request("https://portal.test", { headers: { cookie: externalCookie } })))!;
      expect(externalCurrent.authSource).toBe("authentik");
      expect((await listLocalUsers(database)).find((user) => user.id === externalLogin.user.id)).toMatchObject({ authSource: "authentik", identityIssuers: [externalClaims.issuer] });
      const externalSessions = await listLocalUserSessions(database, externalLogin.user.id, externalCurrent.sessionId);
      expect(externalSessions.every((session) => session.authSource === "authentik")).toBe(true);
      expect(externalSessions.find((session) => session.current)).toMatchObject({ authSource: "authentik", current: true });
      const repeatExternalLogin = await authenticateExternalIdentity(database, externalClaims, true);
      if (!repeatExternalLogin.ok) throw new Error("Previously linked external identity was not found.");
      expect(repeatExternalLogin.user.id).toBe(externalLogin.user.id);
      const differentIssuer = await authenticateExternalIdentity(database, { ...externalClaims, issuer: "https://other.example.test/application/o/portal/" }, true);
      if (!differentIssuer.ok) throw new Error("A distinct issuer and subject should provision a separate identity.");
      expect(differentIssuer.user.id).not.toBe(externalLogin.user.id);
      const differentIssuerCookie = differentIssuer.cookie.split(";")[0]!;
      expect((await currentUser(database, new Request("https://portal.test", { headers: { cookie: differentIssuerCookie } })))?.id).toBe(differentIssuer.user.id);
      expect((await currentUser(database, new Request("https://portal.test", { headers: { cookie: differentIssuerCookie } })))?.id).not.toBe(externalLogin.user.id);
      expect(differentIssuer.user.isGlobalAdmin).toBe(false);
      expect((await updateLocalUserAccess(database, externalLogin.user.id, { enabled: false })).ok).toBe(true);
      expect(await currentUser(database, new Request("https://portal.test", { headers: { cookie: externalCookie } }))).toBeNull();
      expect(await authenticateExternalIdentity(database, externalClaims, true)).toMatchObject({ ok: false, reason: "disabled" });
      expect(await authenticateExternalIdentity(database, { issuer: "http://auth.example.test/", subject: "unsafe" }, true)).toMatchObject({ ok: false, reason: "invalid_identity" });
      await database.close();
    } finally {
      const cleanup = postgres(adminUrl);
      await cleanup.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await cleanup.end();
    }
  });
} else {
  test.skip("PostgreSQL migration integration test requires HANIX_PORTAL_TEST_ADMIN_URL", () => {});
}
