import { expect, test } from "bun:test";
import { generateVapidCredential, sendPayloadFreePush, validatePushEndpoint, validateVapidCredential } from "../server/web-push.js";
import { pollPushHealth } from "../server/server.js";

function decode(value) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")), (character) => character.charCodeAt(0));
}

test("accepts only HTTPS endpoints on supported push services", () => {
  expect(validatePushEndpoint("https://fcm.googleapis.com/fcm/send/private-token")).toBe("https://fcm.googleapis.com/fcm/send/private-token");
  expect(validatePushEndpoint("https://web.push.apple.com/abc")).toBe("https://web.push.apple.com/abc");
  expect(() => validatePushEndpoint("http://fcm.googleapis.com/a")).toThrow("approved public push service");
  expect(() => validatePushEndpoint("https://127.0.0.1/a")).toThrow("approved public push service");
  expect(() => validatePushEndpoint("https://fcm.googleapis.com.attacker.invalid/a")).toThrow("approved public push service");
});

test("creates stable-format P-256 VAPID credentials without logging their values", async () => {
  const credential = await generateVapidCredential();
  expect(validateVapidCredential(credential)).toMatchObject({ subject: "https://hanix.mossmsp.com" });
  expect(credential.privateJwk).toMatchObject({ kty: "EC", crv: "P-256" });
  expect(credential.privateJwk.d).toBeTruthy();
});

test("sends a payload-free, VAPID-authenticated Web Push request", async () => {
  const credential = await generateVapidCredential();
  let sentRequest;
  const response = await sendPayloadFreePush("https://fcm.googleapis.com/fcm/send/private-token", credential, async (url, options) => {
    sentRequest = { url, options };
    return new Response(null, { status: 201 });
  }, 1_800_000_000_000);
  expect(response.status).toBe(201);
  expect(sentRequest.url).toBe("https://fcm.googleapis.com/fcm/send/private-token");
  expect(sentRequest.options.method).toBe("POST");
  expect(sentRequest.options.body).toBeUndefined();
  expect(sentRequest.options.headers.TTL).toBe("60");
  const authorization = sentRequest.options.headers.Authorization;
  const [, token] = authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  const [header, payload, signature] = token.split(".");
  const publicJwk = { kty: "EC", crv: "P-256", x: credential.privateJwk.x, y: credential.privateJwk.y, ext: true };
  const publicKey = await crypto.subtle.importKey("jwk", publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(JSON.parse(new TextDecoder().decode(decode(header)))).toEqual({ typ: "JWT", alg: "ES256" });
  expect(JSON.parse(new TextDecoder().decode(decode(payload)))).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_800_043_200, sub: "https://hanix.mossmsp.com" });
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, decode(signature), new TextEncoder().encode(`${header}.${payload}`))).toBe(true);
});

test("rejects invalid VAPID credentials before contacting a push service", async () => {
  await expect(sendPayloadFreePush("https://fcm.googleapis.com/a", { privateJwk: {} }, async () => { throw new Error("fetch must not run"); })).rejects.toThrow("VAPID credential is invalid");
});

test("sends health-transition pushes only to users granted the affected app", async () => {
  const now = Date.now() / 1000;
  const apps = ["forgejo", "outline"].map((id) => ({
    instanceId: id,
    appId: `hanix.${id}`,
    title: id,
    description: `${id} service`,
    icon: `/assets/apps/${id}.svg`,
    lightIcon: `/assets/apps/light/${id}.svg`,
    sourceRevision: "test-revision",
    capabilities: { web: true },
    portal: { embeddable: true },
    web: { enable: true, serveVip: true, domain: `${id}.example.test` },
  }));
  const records = [
    ["/hanix/v1/manifest/current", { applications: apps }],
    ["/hanix/v1/routes/current", { routes: apps.map((app) => ({ instanceId: app.instanceId, generation: 1, specDigest: app.instanceId, expiresAt: now + 60 })) }],
    ...apps.flatMap((app) => [
      [`/hanix/v1/assignments/${app.instanceId}`, { desiredState: "running", node_id: "node1", session_id: app.instanceId, generation: 1, specDigest: app.instanceId }],
      [`/hanix/v1/nodes/node1/apps/${app.instanceId}`, { status: "unhealthy", ready: false, sessionId: app.instanceId, generation: 1, specDigest: app.instanceId, observedAt: now }],
      [`/hanix/v1/apps/${app.instanceId}/status`, { state: "unhealthy", observedAt: now }],
    ]),
  ].map(([key, value]) => ({ key: btoa(key), value: btoa(JSON.stringify(value)) }));
  const health = new Map([["1:forgejo", "healthy"], ["1:outline", "unknown"], ["2:outline", "healthy"]]);
  const sent = [];
  const identity = {
    async syncRegistryApps() {},
    async apps(user) { return user.role === "administrator" ? apps.map((app) => ({ registryId: app.instanceId })) : [{ registryId: "outline" }]; },
    async pushRecipients() { return [{ id: 1, username: "admin", role: "administrator" }, { id: 2, username: "reader", role: "viewer" }]; },
    async updatePushHealth(userId, registryId, state) {
      const key = `${userId}:${registryId}`;
      const previous = health.get(key);
      health.set(key, state);
      return Boolean(previous && previous !== state && (previous === "healthy" || state === "healthy"));
    },
    async pushEndpoints(userId) { return [{ endpoint: `https://fcm.googleapis.com/send/${userId}` }]; },
    async deleteExpiredPushEndpoint() {},
  };
  await pollPushHealth(identity, await generateVapidCredential(), async (url, options) => {
    if (url.startsWith("http://cluster-test/")) return new Response(JSON.stringify({ kvs: records }), { status: 200 });
    sent.push({ url, body: options.body, authorization: options.headers.Authorization });
    return new Response(null, { status: 201 });
  }, ["http://cluster-test"]);
  expect(sent.map((item) => item.url).sort()).toEqual(["https://fcm.googleapis.com/send/1", "https://fcm.googleapis.com/send/2"]);
  expect(sent.every((item) => item.body === undefined && item.authorization.startsWith("vapid t="))).toBe(true);
});
