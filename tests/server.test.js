import { expect, test } from "bun:test";
import postgres from "postgres";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, isFreshAgentObservation, isKnownStaticAsset, isRegistryIconPath, liveNodeRecords, parseNodeRecords, registryApps, staticAssetContentType } from "../server/server.js";
import { IdentityStore } from "../server/auth.js";
import { PortalStore } from "../server/store.js";
import { validatePublicUrl } from "../server/widgets.js";
import { validateLayout, validateWidgetConfig } from "../server/store.js";
import { generateVapidCredential } from "../server/web-push.js";

function databaseUrl(name) {
  const url = new URL(process.env.HANIX_PORTAL_TEST_ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

async function createDatabase() {
  const name = `portal_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = postgres(process.env.HANIX_PORTAL_TEST_ADMIN_URL);
  await admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
  await admin.end();
  return { name, url: databaseUrl(name) };
}

async function dropDatabase(name) {
  const admin = postgres(process.env.HANIX_PORTAL_TEST_ADMIN_URL);
  await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
}

test("keeps node, application, and service-unit observations together", () => {
  const record = (key, value) => ({ key: btoa(key), value: btoa(JSON.stringify(value)) });
  const nodes = parseNodeRecords({ kvs: [
    record("/hanix/v1/nodes/node1/resources", { address: "192.168.2.201", hostname: "node1", role: "master" }),
    record("/hanix/v1/nodes/node1/apps/hanix-portal", { status: "healthy", ready: true }),
    record("/hanix/v1/nodes/node1/units/hanix-portal.service", { activeState: "active", subState: "running" }),
  ] });
  expect(nodes.get("192.168.2.201")).toMatchObject({
    hostname: "node1",
    applications: { "hanix-portal": { status: "healthy", ready: true } },
    units: { "hanix-portal.service": { activeState: "active", subState: "running" } },
  });
});

test("uses the wall-clock agent observation timestamp for node freshness", () => {
  const now = Date.now();
  expect(isFreshAgentObservation({ observedAt: 1234, observedAtIso: new Date(now - 10_000).toISOString() }, now)).toBe(true);
  expect(isFreshAgentObservation({ observedAt: 1234, observedAtIso: new Date(now - 31_000).toISOString() }, now)).toBe(false);
  expect(isFreshAgentObservation({ observedAt: 1234, observedAtIso: "invalid" }, now)).toBe(false);
});

test("shows fresh enrolled workers that are not etcd members", () => {
  const now = Date.now();
  const resources = new Map([
    ["192.168.2.201", { hostname: "node1", address: "192.168.2.201", role: "master", observedAtIso: new Date(now).toISOString() }],
    ["192.168.2.11", { hostname: "main-node", address: "192.168.2.11", role: "slave", observedAtIso: new Date(now).toISOString() }],
  ]);
  const nodes = liveNodeRecords(["192.168.2.201"], resources, ["http://192.168.2.201:2379"]);

  expect(nodes).toHaveLength(2);
  expect(nodes.find((node) => node.hostname === "main-node")).toMatchObject({
    endpoint: "192.168.2.11",
    role: "slave",
    state: "available",
    source: "fresh HaNix agent report",
  });
});

test("serves the Portal SVG icon with its image MIME type", () => {
  expect(staticAssetContentType("favicon.svg")).toBe("image/svg+xml");
  expect(isKnownStaticAsset("service-worker.js")).toBe(true);
  expect(staticAssetContentType("service-worker.js")).toBe("text/javascript");
  expect(isKnownStaticAsset("api/status")).toBe(false);
});

test("blocks non-HTTPS and local widget sources", async () => {
  await expect(validatePublicUrl("http://example.com/feed.xml")).rejects.toThrow("public HTTPS");
  await expect(validatePublicUrl("https://127.0.0.1/calendar.ics")).rejects.toThrow("private and local");
  await expect(validatePublicUrl("https://portal.local/feed.xml")).rejects.toThrow("private and local");
});

test("supports an unconfigured native calendar and RSS widget until a feed is added", () => {
  expect(validateWidgetConfig("calendar", {})).toEqual({});
  expect(validateWidgetConfig("rss", {})).toEqual({});
  expect(validateWidgetConfig("calendar", { url: "https://calendar.example.test/feed.ics" })).toEqual({ url: "https://calendar.example.test/feed.ics" });
});

test("preserves only explicit app display modes without changing legacy layouts", () => {
  const base = { id: "forgejo-1", type: "app", appId: 1, x: 0, y: 0, w: 6, h: 8 };
  expect(validateLayout([base])[0]).not.toHaveProperty("displayMode");
  expect(validateLayout([{ ...base, displayMode: "canvas" }])[0].displayMode).toBe("canvas");
  expect(validateLayout([{ ...base, displayMode: "half" }])[0].displayMode).toBe("half");
  expect(validateLayout([{ ...base, displayMode: "unexpected" }])[0]).not.toHaveProperty("displayMode");
});

test("serves only known local Portal assets with their declared MIME types", () => {
  expect(isKnownStaticAsset("assets/brand/wordmark.svg")).toBe(true);
  expect(isKnownStaticAsset("assets/apps/light/vaultwarden.svg")).toBe(true);
  expect(isKnownStaticAsset("assets/pwa/maskable-512.png")).toBe(true);
  expect(isKnownStaticAsset("assets/pwa/manifest.webmanifest")).toBe(true);
  expect(isKnownStaticAsset("assets/pwa/manifest.example.webmanifest")).toBe(true);
  expect(isKnownStaticAsset("assets/../../secrets.env")).toBe(false);
  expect(isKnownStaticAsset("assets/unknown/runtime.svg")).toBe(false);
  expect(staticAssetContentType("assets/pwa/icon-192.png")).toBe("image/png");
  expect(staticAssetContentType("assets/pwa/manifest.webmanifest")).toBe("application/manifest+json");
  expect(staticAssetContentType("assets/manifest.json")).toBe("application/json");
});

test("accepts only local catalog icon paths", () => {
  expect(isRegistryIconPath("/assets/apps/forgejo.svg")).toBe(true);
  expect(isRegistryIconPath("/assets/brand/hanix-mark.png")).toBe(true);
  expect(isRegistryIconPath("/assets/apps/light/forgejo.svg")).toBe(true);
  for (const icon of ["https://evil.example/icon.svg", "//evil.example/icon.svg", "/favicon.svg", "/assets/../../secret.svg", null]) {
    expect(isRegistryIconPath(icon)).toBe(false);
  }
});

test("projects only authorized, routed web catalog apps with registry metadata", async () => {
  const app = { instanceId: "forgejo", appId: "hanix.forgejo", title: "Forgejo", description: "Git service", icon: "/assets/apps/forgejo.svg", lightIcon: "/assets/apps/light/forgejo.svg", sourceRevision: "abc123", capabilities: { web: true }, web: { enable: true, serveVip: true, domain: "git.example.test" } };
  const invalidIcon = { ...app, instanceId: "outline", title: "Outline", icon: "https://evil.example/icon.svg", web: { ...app.web, domain: "docs.example.test" } };
  const database = { ...app, instanceId: "postgresql", capabilities: { web: false }, web: { enable: false, serveVip: false, domain: "" } };
  const now = Date.now() / 1000;
  const assignment = { desiredState: "running", node_id: "node1", generation: 7, session_id: "session-a", specDigest: "digest-a" };
  const observation = { observedAt: now, status: "healthy", ready: true, sessionId: "session-a", generation: 7, specDigest: "digest-a" };
  const record = (key, value) => ({ key: btoa(key), value: btoa(JSON.stringify(value)) });
  const payload = { kvs: [
    record("/hanix/v1/manifest/current", { applications: [app, invalidIcon, database] }),
    record("/hanix/v1/routes/current", { routes: [{ instanceId: "forgejo", generation: 7, specDigest: "digest-a", expiresAt: now + 60 }] }),
    record("/hanix/v1/assignments/forgejo", assignment),
    record("/hanix/v1/nodes/node1/apps/forgejo", observation),
  ] };
  const identity = {
    async syncRegistryApps() {},
    async apps() { return [{ id: "grant-1", registryId: "forgejo", mode: "external" }]; },
  };
  const result = await registryApps({ role: "user" }, identity, ["http://etcd.test:2379"], async () => ({ ok: true, json: async () => payload }));
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ id: "grant-1", name: "Forgejo", title: "Forgejo", description: "Git service", icon: "/assets/apps/forgejo.svg", lightIcon: "/assets/apps/light/forgejo.svg", sourceRevision: "abc123", ready: true, launchable: true });
});

test("keeps registry icon lookup separate from optional external illustrations", () => {
  const assets = JSON.parse(readFileSync(new URL("../web/assets/manifest.json", import.meta.url), "utf8"));
  expect(assets.registryIcons.map((item) => item.id)).toEqual([
    "hanix-portal", "authentik", "forgejo", "outline", "postgresql",
    "vaultwarden", "cloudflared", "pxe", "resume",
  ]);
  for (const item of assets.registryIcons) {
    expect(existsSync(new URL(`../web/${item.icon.slice(1)}`, import.meta.url))).toBe(true);
    expect(existsSync(new URL(`../web/${item.lightIcon.slice(1)}`, import.meta.url))).toBe(true);
  }
  expect(assets.registryIcons.some((item) => item.id === "grafana")).toBe(false);
  expect(assets.optionalExternalIcons.map((item) => item.id)).toContain("grafana");
});

test("imports legacy SQLite data once without changing its source", async () => {
  const { name, url } = await createDatabase();
  const directory = mkdtempSync(join(tmpdir(), "hanix-portal-import-"));
  const legacyPath = join(directory, "portal.db");
  const legacy = new IdentityStore(legacyPath);
  legacy.database.run("INSERT INTO users (username, password_hash, role, must_change) VALUES ('legacy-reader', 'fixture-hash', 'viewer', 0)");
  legacy.database.run("INSERT INTO groups (name, role) VALUES ('legacy-readers', 'viewer')");
  legacy.database.run("INSERT INTO memberships (user_id, group_id) SELECT users.id, groups.id FROM users, groups WHERE users.username = 'legacy-reader' AND groups.name = 'legacy-readers'");
  legacy.database.run("INSERT INTO apps (name, url, mode, source) VALUES ('Legacy status', 'https://status.example.test/', 'embedded', 'custom')");
  legacy.database.run("INSERT INTO audit (actor, action, created_at) VALUES ('legacy-reader', 'legacy.check', 1234)");
  legacy.database.close();

  const store = new PortalStore(url, legacyPath);
  try {
    await store.initialize();
    await store.initialize();
    expect((await store.users()).map((user) => user.username)).toContain("legacy-reader");
    expect((await store.groups()).map((group) => group.name)).toContain("legacy-readers");
    expect((await store.auditLog()).some((entry) => entry.action === "legacy.check")).toBe(true);
    expect(existsSync(legacyPath)).toBe(true);
    const source = new IdentityStore(legacyPath);
    expect(source.database.query("SELECT name FROM apps").get().name).toBe("Legacy status");
    source.database.close();
    const [marker] = await store.database`SELECT count(*)::integer AS count FROM portal_migrations WHERE name = 'sqlite-import-v1'`;
    expect(marker.count).toBe(1);
  } finally {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
    await dropDatabase(name);
  }
});

test("consumes one-time OIDC state across Portal instances", async () => {
  const { name, url } = await createDatabase();
  const first = new PortalStore(url, join(tmpdir(), "missing-oidc-legacy.db"));
  const second = new PortalStore(url, join(tmpdir(), "missing-oidc-legacy.db"));
  try {
    await first.initialize();
    await second.initialize();
    const [provider] = await first.database`INSERT INTO providers (name, issuer, client_id, redirect_uri, secret_ref, enabled) VALUES ('oidc-test', 'https://identity.example.test', 'portal-test', 'https://portal.example.test/api/oidc/callback', 'oidc-test-secret-reference', true) RETURNING id`;
    const transaction = {
      providerId: Number(provider.id),
      verifier: "v".repeat(43),
      nonce: "n".repeat(43),
      expiresAt: Date.now() + 60_000,
    };
    const state = "s".repeat(43);
    await first.createOidcTransaction(state, transaction);
    expect(await second.consumeOidcTransaction(state)).toEqual(transaction);
    expect(await first.consumeOidcTransaction(state)).toBeNull();

    const expiredState = "e".repeat(43);
    await first.createOidcTransaction(expiredState, { ...transaction, expiresAt: Date.now() - 1 });
    expect(await second.consumeOidcTransaction(expiredState)).toBeNull();
  } finally {
    await first.close();
    await second.close();
    await dropDatabase(name);
  }
});

test("enforces identity lifecycle, group grants, and backend authorization", async () => {
  const { name, url } = await createDatabase();
  const directory = mkdtempSync(join(tmpdir(), "hanix-portal-identity-"));
  const passwordFile = join(directory, "bootstrap-password");
  const bootstrapPassword = "secure-portal-bootstrap-test-password";
  writeFileSync(passwordFile, bootstrapPassword);
  const vapidCredentialFile = join(directory, "vapid-credential.json");
  writeFileSync(vapidCredentialFile, JSON.stringify(await generateVapidCredential()), { mode: 0o600 });
  const previous = Object.fromEntries(["HANIX_PORTAL_DATABASE_URL", "HANIX_PORTAL_LEGACY_DB", "HANIX_PORTAL_BOOTSTRAP", "HANIX_PORTAL_BOOTSTRAP_PASSWORD_FILE", "HANIX_PORTAL_PORT", "HANIX_PORTAL_OIDC_ISSUER", "HANIX_PORTAL_OIDC_CLIENT_ID", "HANIX_PORTAL_OIDC_REDIRECT_URI", "HANIX_PORTAL_CONTROLLER_URLS", "HANIX_PORTAL_VAPID_CREDENTIAL_FILE", "CREDENTIALS_DIRECTORY"].map((key) => [key, process.env[key]]));
  const submitted = [];
  const pushRequests = [];
  let controllerUnavailable = false;
  const controller = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (controllerUnavailable) return Response.json({ error: "controller operations are unavailable" }, { status: 503 });
    if (request.method === "POST" && new URL(request.url).pathname === "/v1/operations/move") {
      submitted.push(await request.json());
      return Response.json({ operationId: submitted.at(-1).operationId, state: "queued" }, { status: 202 });
    }
    if (new URL(request.url).pathname.startsWith("/v1/operations/")) return Response.json({ state: "moving", reason: "waiting for safe owner release" });
    return new Response("not found", { status: 404 });
  } });
  Object.assign(process.env, {
    HANIX_PORTAL_DATABASE_URL: url,
    HANIX_PORTAL_LEGACY_DB: join(directory, "missing-legacy.db"),
    HANIX_PORTAL_BOOTSTRAP: "true",
    HANIX_PORTAL_BOOTSTRAP_PASSWORD_FILE: passwordFile,
    HANIX_PORTAL_PORT: "0",
    HANIX_PORTAL_OIDC_ISSUER: "",
    HANIX_PORTAL_OIDC_CLIENT_ID: "",
    HANIX_PORTAL_OIDC_REDIRECT_URI: "",
    HANIX_PORTAL_CONTROLLER_URLS: `http://127.0.0.1:${controller.port}`,
    HANIX_PORTAL_VAPID_CREDENTIAL_FILE: vapidCredentialFile,
    CREDENTIALS_DIRECTORY: "",
  });
  let server;
  try {
    server = await createServer({ pushFetch: async (endpoint, options) => {
      pushRequests.push({ endpoint: String(endpoint), method: options.method });
      return new Response(null, { status: 201 });
    } });
    const base = `http://localhost:${server.port}`;
    const login = async (username, password) => fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
    const adminLogin = await login("admin", bootstrapPassword);
    expect(adminLogin.status).toBe(200);
    const adminCookie = adminLogin.headers.get("set-cookie").split(";", 1)[0];
    const adminHeaders = { cookie: adminCookie, "content-type": "application/json" };
    const pushConfigResponse = await fetch(`${base}/api/push/config`, { headers: adminHeaders });
    expect(pushConfigResponse.status).toBe(200);
    expect(await pushConfigResponse.json()).toMatchObject({ enabled: true });
    expect((await fetch(`${base}/api/push/test`, { method: "POST", headers: adminHeaders })).status).toBe(409);
    const adminPushEndpoint = "https://fcm.googleapis.com/fcm/send/test-admin-endpoint";
    expect((await fetch(`${base}/api/push/subscription`, { method: "PUT", headers: adminHeaders, body: JSON.stringify({ endpoint: adminPushEndpoint, keys: { auth: "not-stored", p256dh: "not-stored" } }) })).status).toBe(201);
    const secondPushEndpoint = "https://updates.push.services.mozilla.com/wpush/v2/test-admin-endpoint";
    expect((await fetch(`${base}/api/push/subscription`, { method: "PUT", headers: adminHeaders, body: JSON.stringify({ endpoint: secondPushEndpoint }) })).status).toBe(201);
    const unownedPushEndpoint = "https://web.push.apple.com/wpush/v2/not-owned";
    expect((await fetch(`${base}/api/push/test`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ endpoint: unownedPushEndpoint }) })).status).toBe(403);
    expect(pushRequests).toEqual([]);
    expect((await fetch(`${base}/api/push/test`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ endpoint: adminPushEndpoint }) })).status).toBe(200);
    expect(pushRequests).toEqual([{ endpoint: adminPushEndpoint, method: "POST" }]);
    expect(await (await fetch(`${base}/api/push/subscription`, { headers: adminHeaders })).json()).toEqual({ count: 2 });
    expect((await fetch(`${base}/api/push/subscription`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: adminPushEndpoint }) })).status).toBe(401);
    expect((await fetch(`${base}/api/push/subscription`, { headers: { cookie: adminCookie } })).status).toBe(200);
    expect((await fetch(`${base}/api/admin/users`, { headers: adminHeaders })).status).toBe(200);
    const fleetResponse = await fetch(`${base}/api/admin/fleet`, { headers: adminHeaders });
    expect(fleetResponse.status).toBe(200);
    const fleet = await fleetResponse.json();
    expect(typeof fleet.state).toBe("string");
    expect(Array.isArray(fleet.nodes)).toBe(true);
    expect((await fetch(`${base}/api/admin/operations/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instanceId: "web", targetNode: "node2", confirmed: true }) })).status).toBe(403);
    const move = await fetch(`${base}/api/admin/operations/move`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ instanceId: "web", targetNode: "node2", confirmed: true }) });
    expect(move.status).toBe(202);
    const operation = await move.json();
    expect(submitted[0]).toMatchObject({ instanceId: "web", targetNode: "node2", requestedBy: "admin", confirmed: true });
    expect((await fetch(`${base}/api/admin/operations/${operation.operationId}`, { headers: adminHeaders })).status).toBe(200);
    expect((await server.portalStore.auditLog()).some((entry) => entry.action === `fleet.application.move.request:${operation.operationId}:web:node2`)).toBe(true);
    controllerUnavailable = true;
    expect((await fetch(`${base}/api/admin/operations/move`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ instanceId: "web", targetNode: "node2", confirmed: true }) })).status).toBe(503);
    controllerUnavailable = false;

    const initialGrant = await fetch(`${base}/api/admin/groups`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ name: "project-readers", role: "viewer" }) });
    expect(initialGrant.status).toBe(201);
    const group = (await (await fetch(`${base}/api/admin/groups`, { headers: adminHeaders })).json()).find((item) => item.name === "project-readers");
    const createdApp = await fetch(`${base}/api/admin/apps`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ name: "Project board", url: "https://projects.example.test/", groupIds: [group.id] }) });
    expect(createdApp.status).toBe(201);
    const app = (await (await fetch(`${base}/api/apps`, { headers: adminHeaders })).json()).find((item) => item.name === "Project board");
    const createdUser = await fetch(`${base}/api/admin/users`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ username: "granted-reader", password: "reader-test-password-strong", role: "viewer" }) });
    expect(createdUser.status).toBe(201);
    const user = (await (await fetch(`${base}/api/admin/users`, { headers: adminHeaders })).json()).find((item) => item.username === "granted-reader");
    const updateGroup = await fetch(`${base}/api/admin/groups/${group.id}`, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ name: "project-readers", role: "viewer", userIds: [user.id], appIds: [app.id] }) });
    expect(updateGroup.status).toBe(200);
    expect((await (await fetch(`${base}/api/admin/groups`, { headers: adminHeaders })).json()).find((item) => item.id === group.id)).toMatchObject({ userIds: String(user.id), appIds: String(app.id) });
    const roleUpdate = await fetch(`${base}/api/admin/users/${user.id}`, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ role: "operator", groupIds: [group.id] }) });
    expect(roleUpdate.status).toBe(200);

    const deniedCreate = await fetch(`${base}/api/admin/users`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "attacker", password: "not-used-in-live", role: "administrator" }) });
    expect(deniedCreate.status).toBe(403);
    const readerLogin = await login("granted-reader", "reader-test-password-strong");
    expect(readerLogin.status).toBe(200);
    const readerCookie = readerLogin.headers.get("set-cookie").split(";", 1)[0];
    const readerHeaders = { cookie: readerCookie, "content-type": "application/json" };
    expect(await (await fetch(`${base}/api/push/subscription`, { headers: readerHeaders })).json()).toEqual({ count: 0 });
    const readerPushEndpoint = "https://fcm.googleapis.com/fcm/send/test-reader-endpoint";
    expect((await fetch(`${base}/api/push/subscription`, { method: "PUT", headers: readerHeaders, body: JSON.stringify({ endpoint: readerPushEndpoint }) })).status).toBe(201);
    expect((await fetch(`${base}/api/admin/operations/${operation.operationId}`, { headers: readerHeaders })).status).toBe(403);
    expect((await (await fetch(`${base}/api/apps`, { headers: readerHeaders })).json()).map((item) => item.name)).toContain("Project board");
    const grantedFrame = await fetch(`${base}/api/apps/${app.id}/frame`, { headers: readerHeaders, redirect: "manual" });
    expect(grantedFrame.status).toBe(302);
    expect(grantedFrame.headers.get("location")).toBe("https://projects.example.test/");

    const pinnedHome = [{ id: "retained-project", type: "app", appId: Number(app.id), x: 0, y: 0, w: 4, h: 3 }];
    const pinResult = await fetch(`${base}/api/preferences`, { method: "PUT", headers: readerHeaders, body: JSON.stringify({ theme: "dark", homeDesktop: pinnedHome }) });
    expect(pinResult.status).toBe(200);
    const revokeApp = await fetch(`${base}/api/admin/groups/${group.id}`, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ name: "project-readers", role: "viewer", userIds: [user.id], appIds: [] }) });
    expect(revokeApp.status).toBe(200);
    expect((await (await fetch(`${base}/api/apps`, { headers: readerHeaders })).json()).map((item) => item.name)).not.toContain("Project board");
    const retainedPreferences = await (await fetch(`${base}/api/preferences`, { headers: readerHeaders })).json();
    const themeUpdate = await fetch(`${base}/api/preferences`, { method: "PUT", headers: readerHeaders, body: JSON.stringify({ ...retainedPreferences, theme: "light" }) });
    expect(themeUpdate.status).toBe(200);
    expect(await themeUpdate.json()).toMatchObject({ theme: "light", homeDesktop: pinnedHome });
    const unauthorizedPin = await fetch(`${base}/api/preferences`, { method: "PUT", headers: readerHeaders, body: JSON.stringify({ ...retainedPreferences, homeDesktop: [...pinnedHome, { id: "new-ungranted-app", type: "app", appId: 2147483647, x: 4, y: 0, w: 4, h: 3 }] }) });
    expect(unauthorizedPin.status).toBe(400);
    const restoreApp = await fetch(`${base}/api/admin/groups/${group.id}`, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ name: "project-readers", role: "viewer", userIds: [user.id], appIds: [app.id] }) });
    expect(restoreApp.status).toBe(200);
    const reset = await fetch(`${base}/api/admin/users/${user.id}/password`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ password: "reader-reset-test-password" }) });
    expect(reset.status).toBe(200);
    expect((await fetch(`${base}/api/apps`, { headers: readerHeaders })).status).toBe(401);
    const resetLogin = await login("granted-reader", "reader-reset-test-password");
    expect(resetLogin.status).toBe(200);
    const resetCookie = resetLogin.headers.get("set-cookie").split(";", 1)[0];
    expect((await resetLogin.json()).mustChange).toBe(true);
    expect((await fetch(`${base}/api/apps`, { headers: { cookie: resetCookie } })).status).toBe(401);
    const changed = await fetch(`${base}/api/password`, { method: "POST", headers: { cookie: resetCookie, "content-type": "application/json" }, body: JSON.stringify({ password: "reader-rotated-password-2026" }) });
    expect(changed.status).toBe(200);
    expect((await fetch(`${base}/api/apps`, { headers: { cookie: resetCookie } })).status).toBe(200);

    const ungrantedCreate = await fetch(`${base}/api/admin/users`, { method: "POST", headers: adminHeaders, body: JSON.stringify({ username: "ungranted-reader", password: "reader-test-password-strong", role: "viewer" }) });
    expect(ungrantedCreate.status).toBe(201);
    const ungrantedLogin = await login("ungranted-reader", "reader-test-password-strong");
    const ungrantedCookie = ungrantedLogin.headers.get("set-cookie").split(";", 1)[0];
    expect((await (await fetch(`${base}/api/apps`, { headers: { cookie: ungrantedCookie } })).json()).map((item) => item.name)).not.toContain("Project board");
    expect((await fetch(`${base}/api/apps/${app.id}/frame`, { headers: { cookie: ungrantedCookie }, redirect: "manual" })).status).toBe(403);

    await expect(server.portalStore.updateUser(1, { role: "viewer" })).rejects.toThrow("last administrator");
    await fetch(`${base}/api/logout`, { method: "POST", headers: readerHeaders });
    expect(await server.portalStore.pushSubscriptionCount(user.id)).toBe(0);
    await fetch(`${base}/api/push/subscription`, { method: "DELETE", headers: adminHeaders, body: JSON.stringify({ endpoint: adminPushEndpoint }) });
    await fetch(`${base}/api/push/subscription`, { method: "DELETE", headers: adminHeaders, body: JSON.stringify({ endpoint: secondPushEndpoint }) });
    expect(await server.portalStore.pushSubscriptionCount(1)).toBe(0);
    expect((await fetch(`${base}/api/apps`, { headers: { cookie: readerCookie } })).status).toBe(401);
    const readerToken = (await readerLogin.json()).token;
    await server.portalStore.database`UPDATE sessions SET expires_at = ${Date.now() - 1} WHERE token = ${readerToken}`;
    expect(await server.portalStore.session(readerToken)).toBeNull();
  } finally {
    controller.stop();
    if (server) { server.stopPortalNotifications(); server.stop(); await server.portalStore.close(); }
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
    rmSync(directory, { recursive: true, force: true });
    await dropDatabase(name);
  }
});

test("persists user-owned workspaces and preferences through server restart", async () => {
  const { name, url } = await createDatabase();
  const directory = mkdtempSync(join(tmpdir(), "hanix-portal-server-"));
  const passwordFile = join(directory, "bootstrap-password");
  const password = "secure-portal-bootstrap-test-password";
  writeFileSync(passwordFile, password);
  const oldEnvironment = {
    url: process.env.HANIX_PORTAL_DATABASE_URL,
    legacy: process.env.HANIX_PORTAL_LEGACY_DB,
    bootstrap: process.env.HANIX_PORTAL_BOOTSTRAP,
    passwordFile: process.env.HANIX_PORTAL_BOOTSTRAP_PASSWORD_FILE,
    port: process.env.HANIX_PORTAL_PORT,
    oidcIssuer: process.env.HANIX_PORTAL_OIDC_ISSUER,
    oidcClientId: process.env.HANIX_PORTAL_OIDC_CLIENT_ID,
    oidcRedirectUri: process.env.HANIX_PORTAL_OIDC_REDIRECT_URI,
  };
  process.env.HANIX_PORTAL_DATABASE_URL = url;
  process.env.HANIX_PORTAL_LEGACY_DB = join(directory, "missing-legacy.db");
  process.env.HANIX_PORTAL_BOOTSTRAP = "true";
  process.env.HANIX_PORTAL_BOOTSTRAP_PASSWORD_FILE = passwordFile;
  process.env.HANIX_PORTAL_PORT = "0";
  let server;
  try {
    server = await createServer();
    const base = `http://localhost:${server.port}`;
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "admin", password }) });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const headers = { cookie, "content-type": "application/json" };
    const blockedFeed = await fetch(`${base}/api/widgets/rss?url=${encodeURIComponent("https://127.0.0.1/feed.xml")}`, { headers: { cookie } });
    expect(blockedFeed.status).toBe(400);
    const homeDesktop = [
      { id: "home-clock", type: "widget", widgetType: "clock", x: 0, y: 0, w: 4, h: 3 },
      { id: "home-calendar", type: "widget", widgetType: "calendar", config: {}, x: 0, y: 3, w: 7, h: 4 },
      { id: "home-rss", type: "widget", widgetType: "rss", config: {}, x: 7, y: 3, w: 5, h: 4 },
    ];
    const homeMobileDesktop = [{ id: "home-mobile-clock", type: "widget", widgetType: "clock", x: 0, y: 0, w: 12, h: 3 }];
    const preferences = await fetch(`${base}/api/preferences`, { method: "PUT", headers, body: JSON.stringify({ theme: "dark", homeLayout: "cards", homeDesktop, homeMobileDesktop, unexpected: "ignored" }) });
    const savedHomeDesktop = homeDesktop.map((item) => ({ ...item, config: item.config ?? {}, showTitleBar: true }));
    const savedHomeMobileDesktop = homeMobileDesktop.map((item) => ({ ...item, config: {}, showTitleBar: true }));
    expect(await preferences.json()).toEqual({ theme: "dark", homeLayout: "cards", homeDesktop: savedHomeDesktop, homeMobileDesktop: savedHomeMobileDesktop });
    const invalidHomeDesktop = await fetch(`${base}/api/preferences`, { method: "PUT", headers, body: JSON.stringify({ theme: "dark", homeLayout: "cards", homeDesktop: [{ id: "bad-widget", type: "widget", widgetType: "raw-json", x: 0, y: 0, w: 4, h: 3 }] }) });
    expect(invalidHomeDesktop.status).toBe(400);
    const groupResponse = await fetch(`${base}/api/workspaces/groups`, { method: "POST", headers, body: JSON.stringify({ name: "Dev" }) });
    expect(groupResponse.status).toBe(201);
    const group = await groupResponse.json();
    const layout = [{ id: "clock-1", type: "widget", widgetType: "clock", x: 0, y: 0, w: 4, h: 3 }];
    const mobileLayout = [{ id: "mobile-clock-1", type: "widget", widgetType: "clock", x: 0, y: 0, w: 12, h: 3 }];
    const workspaceResponse = await fetch(`${base}/api/workspaces`, { method: "POST", headers, body: JSON.stringify({ name: "Main", groupId: group.id, color: "#3478c8", layout, mobileLayout }) });
    expect(workspaceResponse.status).toBe(201);
    const workspace = await workspaceResponse.json();
    expect(workspace.color).toBe("#3478c8");
    const savedLayout = [{ ...layout[0], config: {}, showTitleBar: true }];
    const savedMobileLayout = [{ ...mobileLayout[0], config: {}, showTitleBar: true }];
    expect(workspace.layout).toEqual(savedLayout);
    expect(workspace.mobileLayout).toEqual(savedMobileLayout);
    const recolor = await fetch(`${base}/api/workspaces/${workspace.id}`, { method: "PATCH", headers, body: JSON.stringify({ color: "#a45be2" }) });
    expect((await recolor.json()).color).toBe("#a45be2");
    const invalidColor = await fetch(`${base}/api/workspaces/${workspace.id}`, { method: "PATCH", headers, body: JSON.stringify({ color: "url(javascript:alert(1))" }) });
    expect(invalidColor.status).toBe(400);
    const unfiledResponse = await fetch(`${base}/api/workspaces`, { method: "POST", headers, body: JSON.stringify({ name: "Side workspace", layout: [] }) });
    expect(unfiledResponse.status).toBe(201);
    const unfiledWorkspace = await unfiledResponse.json();
    const filedResponse = await fetch(`${base}/api/workspaces/${unfiledWorkspace.id}`, { method: "PATCH", headers, body: JSON.stringify({ groupId: group.id }) });
    expect((await filedResponse.json())).toMatchObject({ id: unfiledWorkspace.id, groupId: group.id, sortOrder: 1 });
    const earlierResponse = await fetch(`${base}/api/workspaces/${unfiledWorkspace.id}`, { method: "PATCH", headers, body: JSON.stringify({ sortOrder: 0 }) });
    expect((await earlierResponse.json())).toMatchObject({ id: unfiledWorkspace.id, groupId: group.id, sortOrder: 0 });
    const oversized = await fetch(`${base}/api/workspaces/${workspace.id}`, { method: "PATCH", headers, body: JSON.stringify({ layout: Array.from({ length: 17 }, (_, index) => ({ id: `clock-${index}`, type: "widget", widgetType: "clock", x: 0, y: 0, w: 1, h: 1 })) }) });
    expect(oversized.status).toBe(400);

    const secondUser = await fetch(`${base}/api/admin/users`, { method: "POST", headers, body: JSON.stringify({ username: "other-user", password: "other-user-secure-password", role: "viewer" }) });
    expect(secondUser.status).toBe(201);
    const otherLogin = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "other-user", password: "other-user-secure-password" }) });
    const otherCookie = otherLogin.headers.get("set-cookie").split(";", 1)[0];
    const denied = await fetch(`${base}/api/workspaces/${workspace.id}`, { method: "PATCH", headers: { cookie: otherCookie, "content-type": "application/json" }, body: JSON.stringify({ name: "stolen" }) });
    expect(denied.status).toBe(404);
    expect((await (await fetch(`${base}/api/workspaces`, { headers: { cookie: otherCookie } })).json()).workspaces).toEqual([]);
    server.stop();
    await server.portalStore.close();
    server = await createServer();
    const restartedBase = `http://localhost:${server.port}`;
    expect(await (await fetch(`${restartedBase}/api/preferences`, { headers: { cookie } })).json()).toEqual({ theme: "dark", homeLayout: "cards", homeDesktop: savedHomeDesktop, homeMobileDesktop: savedHomeMobileDesktop });
    const restored = await (await fetch(`${restartedBase}/api/workspaces`, { headers: { cookie } })).json();
    expect(restored.workspaces.find((item) => item.id === workspace.id).layout).toEqual(savedLayout);
    expect(restored.workspaces.find((item) => item.id === workspace.id).mobileLayout).toEqual(savedMobileLayout);
    expect(restored.workspaces.find((item) => item.id === workspace.id).color).toBe("#a45be2");
    expect(restored.groups.find((item) => item.id === group.id).name).toBe("Dev");
  } finally {
    if (server) {
      server.stop();
      await server.portalStore.close();
    }
    for (const [key, value] of Object.entries({
      HANIX_PORTAL_DATABASE_URL: oldEnvironment.url,
      HANIX_PORTAL_LEGACY_DB: oldEnvironment.legacy,
      HANIX_PORTAL_BOOTSTRAP: oldEnvironment.bootstrap,
      HANIX_PORTAL_BOOTSTRAP_PASSWORD_FILE: oldEnvironment.passwordFile,
      HANIX_PORTAL_PORT: oldEnvironment.port,
    })) value === undefined ? delete process.env[key] : process.env[key] = value;
    rmSync(directory, { recursive: true, force: true });
    await dropDatabase(name);
  }
});

test("migrates stored workspace window state without changing layout or widget data", async () => {
  const { name, url } = await createDatabase();
  let store;
  try {
    store = new PortalStore(url, join(tmpdir(), "hanix-portal-missing-legacy.db"));
    await store.initialize();
    const [user] = await store.database`INSERT INTO users (username, password_hash, role, must_change) VALUES ('layout-migration-user', 'test-hash', 'viewer', false) RETURNING id`;
    const legacyElement = { id: "legacy-clock", type: "widget", widgetType: "clock", config: { zone: "local" }, x: 2, y: 3, w: 4, h: 5, minimized: true, maximized: false };
    const [workspace] = await store.database`INSERT INTO workspaces (user_id, name, layout) VALUES (${user.id}, 'Legacy layout', ${store.database.json([legacyElement])}) RETURNING id`;
    await store.database`INSERT INTO user_preferences (user_id, preferences) VALUES (${user.id}, ${store.database.json({ theme: "dark", homeDesktop: [legacyElement] })})`;
    await store.database`DELETE FROM portal_migrations WHERE name = 'workspace-title-bar-v1'`;
    await store.close();
    store = new PortalStore(url, join(tmpdir(), "hanix-portal-missing-legacy.db"));
    await store.initialize();
    const [savedWorkspace] = await store.database`SELECT layout FROM workspaces WHERE id = ${workspace.id}`;
    const savedPreferences = await store.preferences(user.id);
    const expected = [{ id: "legacy-clock", type: "widget", widgetType: "clock", config: { zone: "local" }, x: 2, y: 3, w: 4, h: 5, showTitleBar: true }];
    expect(savedWorkspace.layout).toEqual(expected);
    expect(savedPreferences.homeDesktop).toEqual(expected);
  } finally {
    if (store) await store.close();
    await dropDatabase(name);
  }
});
