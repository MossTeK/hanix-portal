import { expect, test } from "bun:test";
import { registryApps } from "../server/server.js";

test("discovers generic enabled apps and applies persistent registry ACLs", async () => {
  const records = {
    "/hanix/v1/manifest/current": {
      applications: [
        { instanceId: "ready-app", appId: "hanix.ready-app", title: "Ready App", description: "Ready app fixture", icon: "/assets/apps/forgejo.svg", lightIcon: "/assets/apps/light/forgejo.svg", sourceRevision: "abc123", capabilities: { web: true }, web: { enable: true, serveVip: true, domain: "ready.example.test" } },
        { instanceId: "failed-app", appId: "hanix.failed-app", title: "Failed App", description: "Failed app fixture", icon: "/assets/apps/outline.svg", lightIcon: "/assets/apps/light/outline.svg", sourceRevision: "abc123", capabilities: { web: true }, web: { enable: true, serveVip: true, domain: "failed.example.test" } },
        { instanceId: "stale-app", appId: "hanix.stale-app", title: "Stale App", description: "Stale app fixture", icon: "/assets/apps/resume.svg", lightIcon: "/assets/apps/light/resume.svg", sourceRevision: "abc123", capabilities: { web: true }, web: { enable: false, serveVip: false } },
      ],
    },
    "/hanix/v1/assignments/ready-app": { node_id: "slave-a", session_id: "session-a", generation: 8, specDigest: "digest-a", desiredState: "running" },
    "/hanix/v1/nodes/slave-a/apps/ready-app": { status: "healthy", ready: true, sessionId: "session-a", generation: 8, specDigest: "digest-a", observedAt: Date.now() / 1000 },
    "/hanix/v1/apps/failed-app/status": { state: "blocked", reason: "no eligible node", observedAt: Date.now() / 1000 },
    "/hanix/v1/assignments/stale-app": { node_id: "slave-a", session_id: "old-session", generation: 4, specDigest: "digest-stale", desiredState: "running" },
    "/hanix/v1/nodes/slave-a/apps/stale-app": { status: "healthy", ready: true, sessionId: "old-session", generation: 4, specDigest: "digest-stale", observedAt: Date.now() / 1000 - 120 },
    "/hanix/v1/routes/current": { routes: [{ instanceId: "ready-app", nodeId: "slave-a", generation: 8, specDigest: "digest-a", expiresAt: Date.now() / 1000 + 60 }] },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({ kvs: Object.entries(records).map(([key, value]) => ({ key: btoa(key), value: btoa(JSON.stringify(value)) })) });
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const admin = await registryApps({ role: "administrator" }, { apps: () => [], syncRegistryApps() {} }, [base]);
  expect(admin.map((app) => [app.name, app.health])).toEqual([
    ["Ready App", "healthy"],
    ["Failed App", "blocked"],
    ["Stale App", "unknown"],
  ]);
  expect(admin[0].nodeId).toBe("slave-a");

  const permitted = await registryApps(
    { role: "viewer" },
    { apps: () => [{ name: "Ready", url: "https://ready.example.test/", source: "hanix-registry", registryId: "ready-app", id: 3 }], syncRegistryApps() {} },
    [base],
  );
  expect(permitted.map((app) => app.name)).toEqual(["Ready App"]);
  expect(permitted[0].mode).toBe("external");

  const customOnly = await registryApps(
    { role: "viewer" },
    { apps: () => [{ name: "Custom", url: "https://failed.example.test/", source: "custom", registryId: null, id: 4 }], syncRegistryApps() {} },
    [base],
  );
  expect(customOnly).toEqual([]);
  server.stop();
});

test("accepts healthy non-web apps without an ingress route", async () => {
  const records = {
    "/hanix/v1/manifest/current": {
      applications: [{ instanceId: "postgresql", appId: "hanix.postgresql", title: "PostgreSQL", description: "Relational database service", icon: "/assets/apps/postgresql.svg", lightIcon: "/assets/apps/light/postgresql.svg", sourceRevision: "abc123", capabilities: { web: false }, web: { enable: false, serveVip: false } }],
    },
    "/hanix/v1/assignments/postgresql": { node_id: "node2", session_id: "session-db", generation: 56, specDigest: "digest-db", desiredState: "running" },
    "/hanix/v1/nodes/node2/apps/postgresql": { status: "healthy", ready: true, sessionId: "session-db", generation: 56, specDigest: "digest-db", observedAt: Date.now() / 1000 },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({ kvs: Object.entries(records).map(([key, value]) => ({ key: btoa(key), value: btoa(JSON.stringify(value)) })) });
    },
  });
  const apps = await registryApps({ role: "administrator" }, { apps: () => [], syncRegistryApps() {} }, [`http://127.0.0.1:${server.port}`]);
  expect(apps).toHaveLength(1);
  expect(apps[0]).toMatchObject({ name: "PostgreSQL", title: "PostgreSQL", description: "Relational database service", icon: "/assets/apps/postgresql.svg", lightIcon: "/assets/apps/light/postgresql.svg", health: "healthy", nodeId: "node2", generation: 56, ready: true, launchable: false, url: "" });
  const viewer = await registryApps({ role: "viewer" }, { apps: () => [], syncRegistryApps() {} }, [`http://127.0.0.1:${server.port}`]);
  expect(viewer).toEqual([]);
  server.stop();
});

test("uses the registry's verified frame policy for permitted applications", async () => {
  const records = {
    "/hanix/v1/manifest/current": {
      applications: [{
        instanceId: "forgejo", appId: "hanix.forgejo", title: "Forgejo", description: "Git service",
        icon: "/assets/apps/forgejo.svg", lightIcon: "/assets/apps/light/forgejo.svg", sourceRevision: "abc123",
        capabilities: { web: true }, web: { enable: true, serveVip: true, domain: "forgejo.example.test" },
        portal: { embeddable: true },
      }],
    },
    "/hanix/v1/assignments/forgejo": { node_id: "node2", session_id: "session-git", generation: 56, specDigest: "digest-git", desiredState: "running" },
    "/hanix/v1/routes/current": { routes: [{ instanceId: "forgejo", generation: 56, specDigest: "digest-git", expiresAt: Date.now() / 1000 + 30 }] },
    "/hanix/v1/nodes/node2/apps/forgejo": { status: "healthy", ready: true, sessionId: "session-git", generation: 56, specDigest: "digest-git", observedAt: Date.now() / 1000 },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({ kvs: Object.entries(records).map(([key, value]) => ({ key: btoa(key), value: btoa(JSON.stringify(value)) })) });
    },
  });
  const apps = await registryApps(
    { role: "administrator" },
    { apps: () => [{ id: 3, registryId: "forgejo", mode: "external" }], syncRegistryApps() {} },
    [`http://127.0.0.1:${server.port}`],
  );
  expect(apps).toHaveLength(1);
  expect(apps[0]).toMatchObject({ name: "Forgejo", launchable: true, mode: "embedded" });

  records["/hanix/v1/manifest/current"].applications[0].portal.embeddable = false;
  const deniedByRegistry = await registryApps(
    { role: "administrator" },
    { apps: () => [{ id: 3, registryId: "forgejo", mode: "embedded" }], syncRegistryApps() {} },
    [`http://127.0.0.1:${server.port}`],
  );
  expect(deniedByRegistry).toHaveLength(1);
  expect(deniedByRegistry[0]).toMatchObject({ launchable: true, mode: "external" });
  server.stop();
});
