/** Serve the portal shell and authenticated cluster snapshot API. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PortalStore } from "./store.js";
import { readCalendar, readFeed } from "./widgets.js";
import { sendPayloadFreePush, validatePushEndpoint, validateVapidCredential } from "./web-push.js";

const root = new URL("../dist/", import.meta.url);
const endpoints = (process.env.HANIX_PORTAL_ENDPOINTS ?? "127.0.0.1").split(",");
const history = [];

function randomValue() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function isPrivateControllerUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || !url.port || url.pathname !== "/" || url.search || url.hash || url.username || url.password) return false;
    const octets = url.hostname.split(".").map(Number);
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    return octets[0] === 10 || octets[0] === 127 || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31);
  } catch {
    return false;
  }
}

function record(snapshot) {
  const measured = (snapshot.nodes || []).filter((node) => Number.isFinite(node.cpuPercent));
  const average = (key) => {
    const values = measured.map((node) => key === "networkReceived" ? Number(node.network?.bytesReceived) : key === "networkSent" ? Number(node.network?.bytesSent) : Number(node[key])).filter(Number.isFinite);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  history.push({ observedAt: new Date().toISOString(), state: snapshot.state, members: snapshot.etcd?.members?.length ?? 0, cpuPercent: average("cpuPercent"), memoryBytes: average("memoryBytes"), diskBytes: average("diskBytes"), networkReceived: average("network.bytesReceived"), networkSent: average("network.bytesSent") });
  if (history.length > 120) history.shift();
  return snapshot;
}

/** Read the current cluster snapshot from the existing etcd HTTP boundary. */
async function snapshot() {
  const nodes = endpoints.map((endpoint) => ({ endpoint, state: "unknown" }));
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(`http://${endpoint}:2379/v3/cluster/member/list`, {
        signal: AbortSignal.timeout(1500),
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (response.ok) {
        const etcd = await response.json();
        const members = etcd.members ?? [];
        const observed = members.flatMap((member) => [...(member.clientURLs ?? []), ...(member.peerURLs ?? [])]);
        const memberStatuses = await Promise.all(endpoints.map(async (host) => {
          try {
            const status = await fetch(`http://${host}:2379/v3/maintenance/status`, { signal: AbortSignal.timeout(1500), method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
            return status.ok ? { host, ...(await status.json()) } : null;
          } catch { return null; }
        }));
        const healthyStatuses = memberStatuses.filter((status) => status?.header?.cluster_id === etcd.header?.cluster_id && status?.leader && status.leader !== "0");
        const quorum = members.length > 0 && healthyStatuses.length >= Math.floor(members.length / 2) + 1 && new Set(healthyStatuses.map((status) => status.leader)).size === 1;
        etcd.health = { observedMembers: healthyStatuses.length, requiredMembers: members.length ? Math.floor(members.length / 2) + 1 : null, quorum: members.length ? quorum : null };
        const resources = await resourceRecords(endpoint);
        const liveNodes = liveNodeRecords(nodes.map((node) => node.endpoint), resources, observed);
        return record({ state: "available", nodes: liveNodes, etcd });
      }
    } catch {}
  }
  return record({ state: "unknown", nodes, reason: "cluster telemetry unavailable" });
}

/** Include fresh agent-reported workers alongside the configured etcd members. */
export function liveNodeRecords(endpoints, resources, observedEtcdUrls = []) {
  const addresses = [...endpoints];
  for (const [address] of resources) {
    if (!addresses.includes(address)) addresses.push(address);
  }
  return addresses.map((endpoint) => {
    const resource = resources.get(endpoint) ?? {};
    const online = observedEtcdUrls.some((url) => url.includes(endpoint));
    const agentFresh = isFreshAgentObservation(resource);
    return {
      endpoint,
      ...resource,
      state: agentFresh ? "available" : "unknown",
      source: agentFresh
        ? online ? "etcd and fresh agent report" : "fresh HaNix agent report"
        : online ? "etcd membership only; node report stale or missing" : "unobserved",
    };
  });
}

/** Agent resource observedAt uses a monotonic clock; use its wall-clock ISO companion for freshness. */
export function isFreshAgentObservation(resource, now = Date.now()) {
  const observedAt = Date.parse(resource?.observedAtIso ?? "");
  const age = now - observedAt;
  return Number.isFinite(observedAt) && age >= -5000 && age <= 30_000;
}

/** Return the MIME type required for each supported Portal asset. */
export function staticAssetContentType(asset) {
  if (asset.endsWith(".png")) return "image/png";
  if (asset.endsWith(".webmanifest")) return "application/manifest+json";
  if (asset.endsWith(".json")) return "application/json";
  if (asset.endsWith(".js")) return "text/javascript";
  if (asset.endsWith(".css")) return "text/css";
  if (asset.endsWith(".svg")) return "image/svg+xml";
  return "text/html";
}

/** Serve only the Portal shell and checked-in, public assets. */
export function isKnownStaticAsset(asset) {
  return asset === "index.html" || asset === "main.js" || asset === "theme.css" || asset === "service-worker.js"
    || asset === "favicon.svg"
    || asset === "assets/manifest.json"
    || /^assets\/(?:brand|apps|external|ui|pwa)\/[a-z0-9.-]+(?:\/[a-z0-9.-]+)?\.(?:svg|png|webmanifest)$/.test(asset);
}

/** Accept only same-origin app icons served by the Portal's local asset pack. */
export function isRegistryIconPath(icon) {
  return typeof icon === "string" && /^\/assets\/(?:apps\/light|apps|brand)\/[a-z0-9-]+\.(?:svg|png)$/.test(icon);
}

async function resourceRecords(endpoint) {
  try {
    const prefix = btoa("/hanix/v1/nodes/");
    const response = await fetch(`http://${endpoint}:2379/v3/kv/range`, {
      signal: AbortSignal.timeout(1500), method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: prefix, range_end: btoa("/hanix/v1/nodes0") }),
    });
    if (!response.ok) return new Map();
    return parseNodeRecords(await response.json());
  } catch { return new Map(); }
}

/** Parse node resources, managed applications, and unit observations from etcd. */
export function parseNodeRecords(payload) {
  const records = new Map();
  for (const item of payload.kvs ?? []) {
    const key = atob(item.key ?? "");
    const appMatch = key.match(/\/apps\/([^/]+)$/);
    const unitMatch = key.match(/\/units\/([^/]+)$/);
    if (!key.endsWith("/resources") && !appMatch && !unitMatch) continue;
    const value = JSON.parse(atob(item.value ?? ""));
    const nodeId = key.split("/")[4];
    const current = records.get(nodeId) ?? {};
    if (key.endsWith("/resources")) records.set(nodeId, { ...current, nodeId, ...value });
    else if (appMatch) records.set(nodeId, { ...current, nodeId, applications: { ...current.applications, [appMatch[1]]: value } });
    else records.set(nodeId, { ...current, nodeId, units: { ...current.units, [unitMatch[1]]: value } });
  }
  return new Map([...records.values()].filter((value) => value.address).map((value) => [value.address, value]));
}

/** Read desired app contracts and current ownership observations from etcd. */
export async function registryApps(
  session,
  identity,
  etcdBases = endpoints.map((endpoint) => `http://${endpoint}:2379`),
  fetchImpl = fetch,
) {
  for (const base of etcdBases) {
    try {
      const response = await fetchImpl(`${base}/v3/kv/range`, {
        signal: AbortSignal.timeout(1500), method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: btoa("/hanix/v1/"), range_end: btoa("/hanix/v10") }),
      });
      if (!response.ok) continue;
      const payload = await response.json();
      const records = new Map();
      for (const item of payload.kvs ?? []) {
        try { records.set(atob(item.key), JSON.parse(atob(item.value))); } catch {}
      }
      const manifest = records.get("/hanix/v1/manifest/current");
      if (!Array.isArray(manifest?.applications)) return [];
      await identity.syncRegistryApps(manifest.applications);
      const visible = await identity.apps(session);
      const administrator = session.role === "administrator";
      return manifest.applications.map((app) => {
        const domain = app.web?.domain;
        const icon = app.icon;
        if (typeof app.instanceId !== "string" || !/^[a-z][a-z0-9-]*$/.test(app.instanceId)
          || typeof app.title !== "string" || !app.title.trim()
          || typeof app.description !== "string" || !app.description.trim()
          || !isRegistryIconPath(icon) || !isRegistryIconPath(app.lightIcon)) return null;
        const webCapable = app.capabilities?.web === true;
        const webConfigured = webCapable && app.web?.enable === true && app.web?.serveVip === true
          && typeof domain === "string" && /^[a-z0-9.-]+$/i.test(domain);
        if (!administrator && !webConfigured) return null;
        const assignment = records.get(`/hanix/v1/assignments/${app.instanceId}`);
        const observed = assignment && records.get(`/hanix/v1/nodes/${assignment.node_id}/apps/${app.instanceId}`);
        const status = records.get(`/hanix/v1/apps/${app.instanceId}/status`);
        const requiresRoute = webConfigured;
        const route = (records.get("/hanix/v1/routes/current")?.routes ?? []).find((entry) => entry.instanceId === app.instanceId);
        const observedAt = observed?.observedAt ?? status?.observedAt ?? null;
        const observedAge = Date.now() / 1000 - observedAt;
        const statusAge = Date.now() / 1000 - status?.observedAt;
        const freshObserved = Number.isFinite(observed?.observedAt) && observedAge >= -5 && observedAge <= 30;
        const freshStatus = Number.isFinite(status?.observedAt) && statusAge >= -5 && statusAge <= 30;
        const ready = Boolean(
          (!requiresRoute || route) && assignment?.desiredState === "running" &&
          freshObserved &&
          observed?.status === "healthy" && observed?.ready &&
          (!requiresRoute || (
            route.generation === assignment.generation &&
            route.specDigest === assignment.specDigest &&
            route.expiresAt > Date.now() / 1000
          )) &&
          observed.sessionId === assignment.session_id &&
          observed.generation === assignment.generation &&
          observed.specDigest === assignment.specDigest
        );
        const grant = visible.find((item) => item.registryId === app.instanceId);
        if (webConfigured && !administrator && !grant) return null;
        const launchable = webConfigured && ready;
        return {
          id: grant?.id ?? `registry:${app.instanceId}`,
          registryId: app.instanceId,
          appId: app.appId,
          name: app.title,
          title: app.title,
          description: app.description,
          icon,
          lightIcon: app.lightIcon,
          sourceRevision: app.sourceRevision,
          capabilities: app.capabilities,
          launchable,
          url: launchable ? `https://${domain}/` : "",
          mode: app.portal?.embeddable === true ? "embedded" : "external",
          source: "hanix-registry",
          enabled: true,
          registryManaged: true,
          health: ready ? "healthy" : freshStatus ? status?.state ?? "unknown" : freshObserved ? observed?.status ?? "unknown" : "unknown",
          nodeId: assignment?.node_id ?? null,
          generation: assignment?.generation ?? null,
          observedAt,
          ready,
          routeRequired: requiresRoute,
          eligibleNodes: administrator && Array.isArray(app.eligibleNodes) ? app.eligibleNodes : [],
        };
      }).filter(Boolean);
    } catch {}
  }
  return [];
}

/** Send generic payload-free push notices only for authorized app health transitions. */
export async function pollPushHealth(identity, credential, fetchImpl = fetch, etcdBases) {
  if (!credential) return;
  const catalog = await registryApps({ id: 0, username: "portal-notification-worker", role: "administrator", must_change: false }, identity, etcdBases, fetchImpl);
  if (!catalog.length) return;
  for (const user of await identity.pushRecipients()) {
    const grants = user.role === "administrator" ? null : new Set((await identity.apps(user)).map((app) => String(app.registryId)).filter(Boolean));
    const visibleApps = catalog.filter((app) => app.registryManaged && (!grants || grants.has(String(app.registryId))));
    for (const app of visibleApps) {
      if (!await identity.updatePushHealth(user.id, app.registryId, app.health)) continue;
      for (const { endpoint } of await identity.pushEndpoints(user.id)) {
        try {
          const response = await sendPayloadFreePush(endpoint, credential, fetchImpl);
          if (response.status === 404 || response.status === 410) await identity.deleteExpiredPushEndpoint(user.id, endpoint);
        } catch {}
      }
    }
  }
}

/** Create the Bun HTTP application. */
export async function createServer({ pushFetch = fetch } = {}) {
  const controllerUrls = (process.env.HANIX_PORTAL_CONTROLLER_URLS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(isPrivateControllerUrl);
  const passwordFile = process.env.HANIX_PORTAL_DATABASE_PASSWORD_FILE
    ?? (process.env.CREDENTIALS_DIRECTORY ? `${process.env.CREDENTIALS_DIRECTORY}/hanix-portal-db-password` : null);
  const databaseUrl = process.env.HANIX_PORTAL_DATABASE_URL ?? await (async () => {
    if (!passwordFile) throw new Error("portal PostgreSQL password credential is not configured");
    const password = (await Bun.file(passwordFile).text()).trim();
    const host = process.env.HANIX_PORTAL_DATABASE_HOST ?? "192.168.2.206";
    const port = process.env.HANIX_PORTAL_DATABASE_PORT ?? "5432";
    const database = process.env.HANIX_PORTAL_DATABASE_NAME ?? "hanix_portal";
    return `postgres://hanix_portal:${encodeURIComponent(password)}@${host}:${port}/${database}?sslmode=disable`;
  })();
  const identity = new PortalStore(databaseUrl, process.env.HANIX_PORTAL_LEGACY_DB ?? "/srv/hanix/apps/hanix-portal/portal.db");
  await identity.initialize();
  await identity.bootstrap();
  const vapidCredentialFile = process.env.HANIX_PORTAL_VAPID_CREDENTIAL_FILE
    ?? (process.env.CREDENTIALS_DIRECTORY ? `${process.env.CREDENTIALS_DIRECTORY}/hanix-portal-vapid` : null);
  const vapidCredential = vapidCredentialFile ? validateVapidCredential(await readFile(vapidCredentialFile, "utf8")) : null;
  let pushPollTimer;
  let pushPollRunning = false;
  const pushTestLastSent = new Map();
  const schedulePushPoll = () => {
    if (!vapidCredential) return;
    pushPollTimer = setTimeout(async () => {
      if (!pushPollRunning) {
        pushPollRunning = true;
        try { await pollPushHealth(identity, vapidCredential, pushFetch); } catch {}
        pushPollRunning = false;
      }
      schedulePushPoll();
    }, 30_000);
    pushPollTimer.unref?.();
  };
  if (process.env.HANIX_PORTAL_OIDC_ISSUER && process.env.HANIX_PORTAL_OIDC_CLIENT_ID && process.env.HANIX_PORTAL_OIDC_REDIRECT_URI && process.env.CREDENTIALS_DIRECTORY) {
    await identity.saveProvider({
      name: "Authentik",
      issuer: process.env.HANIX_PORTAL_OIDC_ISSUER,
      client_id: process.env.HANIX_PORTAL_OIDC_CLIENT_ID,
      redirect_uri: process.env.HANIX_PORTAL_OIDC_REDIRECT_URI,
      secret_ref: "file:" + `${process.env.CREDENTIALS_DIRECTORY}/hanix-oidc`,
      enabled: true,
    });
  }
  const server = Bun.serve({
    hostname: process.env.HANIX_PORTAL_HOST ?? "127.0.0.1",
    port: Number(process.env.HANIX_PORTAL_PORT ?? 8080),
    async fetch(request) {
      const url = new URL(request.url);
      const origin = request.headers.get("origin");
      const configuredOrigin = process.env.HANIX_PORTAL_PUBLIC_ORIGIN;
      const protectedWrite = request.method !== "GET" && request.method !== "HEAD" && url.pathname !== "/api/login" && url.pathname !== "/health";
      if (protectedWrite && origin && origin !== url.origin && origin !== configuredOrigin) return Response.json({ error: "cross-origin request denied" }, { status: 403 });
      const session = await identity.session(request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1]);
      if (url.pathname === "/health") return Response.json({ status: "ok" });
      if (url.pathname === "/api/providers" && request.method === "GET") return Response.json((await identity.providers()).filter((provider) => provider.enabled).map(({ id, name }) => ({ id, name })));
      if (url.pathname.startsWith("/api/oidc/") && url.pathname.endsWith("/start") && request.method === "GET") {
        const provider = await identity.provider(Number(url.pathname.split("/").at(-2)));
        if (!provider) return Response.json({ error: "provider unavailable" }, { status: 404 });
        const state = randomValue();
        const nonce = randomValue();
        const verifier = randomValue();
        const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
        try {
          const discovery = await (await fetch(`${provider.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) })).json();
          const authorize = new URL(discovery.authorization_endpoint);
          authorize.search = new URLSearchParams({ response_type: "code", client_id: provider.client_id, redirect_uri: provider.redirect_uri, scope: "openid profile email", state, nonce, code_challenge: challenge, code_challenge_method: "S256" }).toString();
          await identity.createOidcTransaction(state, { providerId: Number(provider.id), verifier, nonce, expiresAt: Date.now() + 300000 });
          return Response.redirect(authorize);
        } catch { return new Response("OIDC provider unavailable", { status: 503 }); }
      }
      if (url.pathname === "/api/oidc/callback" && request.method === "GET") {
        const state = await identity.consumeOidcTransaction(url.searchParams.get("state"));
        if (!state || state.expiresAt < Date.now() || !url.searchParams.get("code")) return new Response("OIDC sign-in expired or failed", { status: 400 });
        const provider = await identity.provider(state.providerId);
          const secret = provider && (process.env[provider.secret_ref] ?? (provider.secret_ref.startsWith("file:") ? await Bun.file(provider.secret_ref.slice(5)).text() : null))?.trim();
        if (!provider || !secret) return new Response("OIDC provider is unavailable", { status: 503 });
        try {
          const discovery = await (await fetch(`${provider.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) })).json();
          const tokenResponse = await fetch(discovery.token_endpoint, { method: "POST", signal: AbortSignal.timeout(5000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: provider.redirect_uri, client_id: provider.client_id, client_secret: secret, code_verifier: state.verifier }).toString() });
          if (!tokenResponse.ok) return new Response("OIDC token exchange failed", { status: 401 });
          const token = await tokenResponse.json();
          const claims = await (await fetch(discovery.userinfo_endpoint, { headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(5000) })).json();
          if (!claims.sub || (claims.iss && claims.iss !== provider.issuer)) return new Response("OIDC claims rejected", { status: 401 });
          const result = await identity.externalLogin(provider.issuer, claims.sub, claims.preferred_username || claims.email || claims.name);
          return new Response(null, { status: 302, headers: { location: "/", "set-cookie": `hanix_session=${result.token}; HttpOnly; SameSite=Strict; Secure; Path=/` } });
        } catch { return new Response("OIDC provider unavailable", { status: 503 }); }
      }
      if (url.pathname === "/api/login" && request.method === "POST") {
        const credentials = await request.json();
        const result = await identity.login(credentials.username, credentials.password);
        if (!result) return Response.json({ error: "invalid credentials" }, { status: 401 });
        return Response.json(result, { headers: { "set-cookie": `hanix_session=${result.token}; HttpOnly; SameSite=Strict; Secure; Path=/` } });
      }
      if (url.pathname === "/api/me") {
        return session ? Response.json({ username: session.username, role: session.role, mustChange: Boolean(session.must_change) }) : Response.json({ error: "authentication required" }, { status: 401 });
      }
      if (url.pathname === "/api/push/config" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json({ enabled: Boolean(vapidCredential), publicKey: vapidCredential?.publicKey ?? null });
      }
      if (url.pathname === "/api/push/subscription" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json({ count: await identity.pushSubscriptionCount(session.id) });
      }
      if (url.pathname === "/api/push/subscription" && request.method === "PUT") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        if (!vapidCredential) return Response.json({ error: "push notifications are not configured" }, { status: 503 });
        try {
          const endpoint = validatePushEndpoint((await request.json())?.endpoint);
          await identity.savePushSubscription(session.id, endpoint);
          return Response.json({ status: "subscribed" }, { status: 201 });
        } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/push/subscription" && request.method === "DELETE") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try {
          const endpoint = validatePushEndpoint((await request.json())?.endpoint);
          await identity.deletePushSubscription(session.id, endpoint);
          return Response.json({ status: "unsubscribed" });
        } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/push/test" && request.method === "POST") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        if (!vapidCredential) return Response.json({ error: "push notifications are not configured" }, { status: 503 });
        const endpointsForUser = await identity.pushEndpoints(session.id);
        if (!endpointsForUser.length) return Response.json({ error: "this device is not subscribed" }, { status: 409 });
        let endpoint;
        try { endpoint = validatePushEndpoint((await request.json())?.endpoint); }
        catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
        if (!endpointsForUser.some((subscription) => subscription.endpoint === endpoint)) return Response.json({ error: "this device is not subscribed" }, { status: 403 });
        const previousTest = pushTestLastSent.get(session.id) ?? 0;
        if (Date.now() - previousTest < 15_000) return Response.json({ error: "wait before sending another test notification" }, { status: 429 });
        pushTestLastSent.set(session.id, Date.now());
        try {
          const response = await sendPayloadFreePush(endpoint, vapidCredential, pushFetch);
          if (response.ok) return Response.json({ status: "sent" });
          console.warn(`Portal push delivery was rejected by ${new URL(endpoint).host} with HTTP ${response.status}.`);
          if (response.status === 404 || response.status === 410) await identity.deleteExpiredPushEndpoint(session.id, endpoint);
          return Response.json({ error: "push service did not accept the notification" }, { status: 502 });
        } catch (error) {
          console.warn(`Portal push delivery failed for ${new URL(endpoint).host} (${error?.name || "unknown error"}).`);
          return Response.json({ error: "push service did not accept the notification" }, { status: 502 });
        }
      }
      if (url.pathname === "/api/password" && request.method === "POST") {
        const token = request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1];
        const body = await request.json();
        return (await identity.changePassword(token, body.password)) ? Response.json({ status: "ok" }) : Response.json({ error: "password must be at least 12 characters" }, { status: 400 });
      }
      if (url.pathname === "/api/logout" && request.method === "POST") {
        await identity.logout(request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1]);
        if (session) await identity.deletePushSubscriptions(session.id);
        return Response.json({ status: "ok" }, { headers: { "set-cookie": "hanix_session=; Max-Age=0; HttpOnly; SameSite=Strict; Secure; Path=/" } });
      }
      if (url.pathname === "/api/events") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        let timer;
        const stream = new ReadableStream({
          start(controller) {
            let closed = false;
            const send = async () => { if (closed) return; controller.enqueue(`event: snapshot\ndata: ${JSON.stringify({ ...(await snapshot()), observedAt: new Date().toISOString() })}\n\n`); };
            timer = setInterval(send, 3000);
            send();
          },
          cancel() { clearInterval(timer); },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
      }
      if (url.pathname === "/api/status") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(await snapshot());
      }
      if (url.pathname === "/api/status/history" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(history.slice(-Math.min(Number(url.searchParams.get("limit") || 30), 120)));
      }
      if (url.pathname === "/api/apps" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        const catalog = await registryApps(session, identity);
        const liveRegistryIds = new Set(catalog.map((app) => app.registryId));
        const configured = (await identity.apps(session)).filter((item) => !item.registryId || liveRegistryIds.has(item.registryId));
        const matches = (item, app) => item.registryId && item.registryId === app.registryId;
        const linked = configured.map((item) => { const runtime = catalog.find((app) => matches(item, app)); return runtime ? { ...item, ...runtime, id: item.id } : item; });
        return Response.json(session.role === "administrator" ? [...linked, ...catalog.filter((app) => !configured.some((item) => matches(item, app)))] : linked);
      }
      if (url.pathname.startsWith("/api/apps/") && url.pathname.endsWith("/frame") && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        const item = await identity.app(session, url.pathname.split("/").at(-2));
        if (!item) return Response.json({ error: "application access denied" }, { status: 403 });
        return new Response(null, { status: 302, headers: { location: item.url } });
      }
      if (url.pathname === "/api/preferences" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(await identity.preferences(session.id));
      }
      if (url.pathname === "/api/preferences" && request.method === "PUT") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try { return Response.json(await identity.savePreferences(session.id, await request.json())); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/workspaces" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(await identity.workspaceData(session.id));
      }
      if (url.pathname === "/api/widgets/rss" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try { return Response.json(await readFeed(url.searchParams.get("url"))); } catch (error) { return Response.json({ error: error.message || "feed unavailable" }, { status: 400 }); }
      }
      if (url.pathname === "/api/widgets/calendar" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try { return Response.json(await readCalendar(url.searchParams.get("url"))); } catch (error) { return Response.json({ error: error.message || "calendar unavailable" }, { status: 400 }); }
      }
      if (url.pathname === "/api/workspaces" && request.method === "POST") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try { return Response.json(await identity.createWorkspace(session.id, await request.json()), { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/workspaces/groups" && request.method === "POST") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try { return Response.json(await identity.createWorkspaceGroup(session.id, await request.json()), { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/workspaces/groups/") && ["PATCH", "DELETE"].includes(request.method)) {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try {
          const id = Number(url.pathname.split("/").pop());
          if (request.method === "DELETE") await identity.deleteWorkspaceGroup(session.id, id);
          else await identity.updateWorkspaceGroup(session.id, id, await request.json());
          return Response.json({ status: request.method === "DELETE" ? "deleted" : "updated" });
        } catch (error) { const status = /not found/.test(error.message) ? 404 : 400; return Response.json({ error: error.message }, { status }); }
      }
      if (url.pathname.startsWith("/api/workspaces/") && ["PATCH", "DELETE"].includes(request.method)) {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        try {
          const id = Number(url.pathname.split("/").pop());
          if (request.method === "DELETE") {
            await identity.deleteWorkspace(session.id, id);
            return Response.json({ status: "deleted" });
          }
          return Response.json(await identity.updateWorkspace(session.id, id, await request.json()));
        } catch (error) { const status = /not found/.test(error.message) ? 404 : 400; return Response.json({ error: error.message }, { status }); }
      }
      if (url.pathname === "/api/admin/users" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(await identity.users());
      }
      if (url.pathname === "/api/admin/users" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.createUser(await request.json()); await identity.audit(session.username, "user.create"); return Response.json({ status: "created" }, { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/admin/users/") && request.method === "PATCH") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.updateUser(Number(url.pathname.split("/").pop()), await request.json()); await identity.audit(session.username, "user.update"); return Response.json({ status: "updated" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.endsWith("/password") && url.pathname.startsWith("/api/admin/users/") && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.resetPassword(Number(url.pathname.split("/").at(-2)), (await request.json()).password); await identity.audit(session.username, "user.password-reset"); return Response.json({ status: "reset" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/admin/groups/") && ["PATCH", "DELETE"].includes(request.method)) {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { const id = Number(url.pathname.split("/").pop()); if (request.method === "DELETE") await identity.deleteGroup(id); else await identity.updateGroup(id, await request.json()); await identity.audit(session.username, `group.${request.method === "DELETE" ? "delete" : "update"}`); return Response.json({ status: "updated" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/admin/apps" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.addApp(await request.json()); await identity.audit(session.username, "application.create"); return Response.json({ status: "created" }, { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/admin/apps/") && ["PATCH", "DELETE"].includes(request.method)) {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { const id = Number(url.pathname.split("/").pop()); if (request.method === "DELETE") await identity.deleteApp(id); else await identity.updateApp(id, await request.json()); await identity.audit(session.username, `application.${request.method === "DELETE" ? "delete" : "update"}`); return Response.json({ status: "updated" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/admin/groups" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(await identity.groups());
      }
      if (url.pathname === "/api/admin/groups" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.addGroup(await request.json()); await identity.audit(session.username, "group.create"); return Response.json({ status: "created" }, { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/admin/audit" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(await identity.auditLog());
      }
      if (url.pathname === "/api/admin/providers" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(await identity.providers());
      }
      if (url.pathname === "/api/admin/fleet" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        const current = await snapshot();
        return Response.json({ state: current.state, groups: [{ name: "cluster", nodes: current.nodes }], nodes: current.nodes, members: current.etcd?.members ?? [], etcdHealth: current.etcd?.health ?? null, mutation: "fleet topology changes require the private fleet workflow" });
      }
      if (url.pathname === "/api/admin/operations/move" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        let body;
        try { body = await request.json(); } catch { return Response.json({ error: "invalid request" }, { status: 400 }); }
        if (!body || typeof body.instanceId !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(body.instanceId) || typeof body.targetNode !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(body.targetNode) || body.confirmed !== true) return Response.json({ error: "application, eligible target, and explicit confirmation are required" }, { status: 400 });
        if (!controllerUrls.length) return Response.json({ error: "private controller operations are not configured" }, { status: 503 });
        const operationId = crypto.randomUUID();
        let result;
        for (const base of controllerUrls) {
          try {
            const response = await fetch(`${base}/v1/operations/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operationId, instanceId: body.instanceId, targetNode: body.targetNode, requestedBy: session.username, confirmed: true }), signal: AbortSignal.timeout(2500) });
            const value = await response.json().catch(() => ({ error: "controller returned an invalid response" }));
            if (response.status >= 500) continue;
            if (response.ok) await identity.audit(session.username, `fleet.application.move.request:${operationId}:${body.instanceId}:${body.targetNode}`);
            return Response.json(value, { status: response.status });
          } catch {}
        }
        return Response.json({ error: "controller operations are unavailable" }, { status: 503 });
      }
      const operationMatch = url.pathname.match(/^\/api\/admin\/operations\/([0-9a-f-]{36})$/);
      if (operationMatch && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        if (!controllerUrls.length) return Response.json({ error: "private controller operations are not configured" }, { status: 503 });
        for (const base of controllerUrls) {
          try {
            const response = await fetch(`${base}/v1/operations/${operationMatch[1]}`, { signal: AbortSignal.timeout(2500) });
            const value = await response.json().catch(() => ({ error: "controller returned an invalid response" }));
            if (response.status >= 500) continue;
            return Response.json(value, { status: response.status });
          } catch {}
        }
        return Response.json({ error: "controller operations are unavailable" }, { status: 503 });
      }
      if (url.pathname === "/api/admin/providers" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.saveProvider(await request.json()); await identity.audit(session.username, "identity-provider.save"); return Response.json({ status: "saved" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      const asset = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!isKnownStaticAsset(asset)) return new Response("Not found", { status: 404 });
      try {
        const file = await readFile(join(root.pathname, asset));
        return new Response(file, { headers: { "content-type": staticAssetContentType(asset), "cache-control": "no-store, max-age=0" } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  });
  schedulePushPoll();
  server.stopPortalNotifications = () => clearTimeout(pushPollTimer);
  server.portalStore = identity;
  return server;
}

if (import.meta.main) await createServer();
