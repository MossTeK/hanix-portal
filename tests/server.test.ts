import { describe, expect, test } from "bun:test";
import { createPortalApp } from "../src/server/app";
import { readRuntimeConfig } from "../src/server/config";
import { PortalError, toApiProblem } from "../src/server/errors";
import { RetryingPortalOidcProvider } from "../src/server/oidc";

describe("Portal HTTP boundary", () => {
  const app = createPortalApp();

  test("exposes process health without infrastructure details", async () => {
    const response = await app.handle(new Request("http://portal.test/health"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("does not return a session or fixture data before authentication", async () => {
    const response = await app.handle(new Request("http://portal.test/api/bootstrap"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      status: 401,
      code: "unauthorized",
      title: "Sign in required",
      retryable: false,
    });
  });

  test("rejects cross-origin credential actions", async () => {
    const response = await app.handle(new Request("http://portal.test/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://attacker.invalid" },
      body: JSON.stringify({ username: "admin", password: "not-a-password" }),
    }));
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect((await response.json()).code).toBe("forbidden");
  });

  test("reports OIDC disabled and rejects an unconfigured start", async () => {
    expect(await (await app.handle(new Request("http://portal.test/api/auth/options"))).json()).toEqual({ oidcEnabled: false });
    const response = await app.handle(new Request("https://hanix.mossmsp.com/api/auth/oidc/start"));
    expect(response.status).toBe(404);
  });

  test("starts OIDC with short lived secure transaction cookies and clears incomplete callbacks", async () => {
    const flow = {
      issuer: "https://auth.example.test/",
      begin: async () => ({ state: "state-value", nonce: "nonce-value", codeVerifier: "verifier-value", authorizationUrl: "https://auth.example.test/authorize?client_id=portal" }),
      finish: async () => { throw new Error("not expected without cookies"); },
      callbackUrl: (request: Request) => new URL(`https://hanix.mossmsp.com/api/oidc/callback${new URL(request.url).search}`),
    };
    const enabled = createPortalApp({ oidc: flow });
    const start = await enabled.handle(new Request("https://hanix.mossmsp.com/api/auth/oidc/start"));
    expect(start.status).toBe(303);
    expect(start.headers.get("location")).toBe("https://auth.example.test/authorize?client_id=portal");
    const cookies = start.headers.getSetCookie();
    expect(cookies).toHaveLength(3);
    expect(cookies.every((cookie) => cookie.includes("HttpOnly; SameSite=Lax; Max-Age=300; Secure"))).toBe(true);
    expect(cookies.every((cookie) => cookie.includes("Path=/api/oidc/callback"))).toBe(true);
    const callback = await enabled.handle(new Request("https://hanix.mossmsp.com/api/oidc/callback?error=access_denied"));
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("https://hanix.mossmsp.com/?auth=failed");
    expect(callback.headers.getSetCookie()).toHaveLength(3);
    expect(callback.headers.get("cache-control")).toBe("no-store");
  });

  test("retries Authentik discovery after a temporary provider outage", async () => {
    let discoveries = 0;
    const authorizationUrl = "https://auth.example.test/authorize?client_id=portal";
    const flow = {
      issuer: "https://auth.example.test/",
      begin: async () => ({ state: "recovered-state", nonce: "recovered-nonce", codeVerifier: "recovered-verifier", authorizationUrl }),
      finish: async () => ({ issuer: "https://auth.example.test/", subject: "subject", claims: {} }),
      callbackUrl: (request: Request) => new URL(`https://hanix.mossmsp.com/api/oidc/callback${new URL(request.url).search}`),
    };
    const provider = new RetryingPortalOidcProvider(
      flow.issuer,
      "https://hanix.mossmsp.com/api/oidc/callback",
      async () => {
        discoveries += 1;
        if (discoveries === 1) throw new Error("temporary provider outage");
        return flow;
      },
      0,
    );
    const enabled = createPortalApp({ oidc: provider });

    const unavailable = await enabled.handle(new Request("https://hanix.mossmsp.com/api/auth/oidc/start"));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: "unavailable", retryable: true });

    const recovered = await enabled.handle(new Request("https://hanix.mossmsp.com/api/auth/oidc/start"));
    expect(recovered.status).toBe(303);
    expect(recovered.headers.get("location")).toBe(authorizationUrl);
    expect(discoveries).toBe(2);
  });

  test("fails closed and clears transaction cookies when OIDC rejects callback state", async () => {
    const rejected = createPortalApp({ oidc: {
      issuer: "https://auth.example.test/",
      begin: async () => ({ state: "expected-state", nonce: "expected-nonce", codeVerifier: "expected-verifier", authorizationUrl: "https://auth.example.test/authorize" }),
      finish: async (_url, transaction) => {
        if (transaction.state !== "expected-state") throw new Error("state mismatch");
        throw new Error("callback validation failed");
      },
      callbackUrl: (request: Request) => new URL(`https://hanix.mossmsp.com/api/oidc/callback${new URL(request.url).search}`),
    } });
    const response = await rejected.handle(new Request("https://hanix.mossmsp.com/api/oidc/callback?code=invalid&state=attacker-state", {
      headers: { cookie: "hanix_portal_oidc_state=expected-state; hanix_portal_oidc_nonce=expected-nonce; hanix_portal_oidc_verifier=expected-verifier" },
    }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://hanix.mossmsp.com/?auth=failed");
    expect(response.headers.getSetCookie()).toHaveLength(3);
    expect(response.headers.getSetCookie().every((cookie) => cookie.includes("Max-Age=0"))).toBe(true);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

test("rejects invalid listener ports at startup", () => {
  expect(() => readRuntimeConfig({ HANIX_PORTAL_PORT: "70000" })).toThrow("valid TCP port");
  expect(() => readRuntimeConfig({ HANIX_PORTAL_DATABASE_PORT: "0" })).toThrow("HANIX_PORTAL_DATABASE_PORT");
  expect(readRuntimeConfig({ HANIX_PORTAL_PORT: "8088", NODE_ENV: "production" })).toMatchObject({
    host: "127.0.0.1",
    port: 8088,
    mode: "production",
    webRoot: "dist/client",
    database: { host: "127.0.0.1", name: "hanix_portal", user: "hanix_portal", port: 5432, passwordFile: null },
  });
  expect(readRuntimeConfig({ CREDENTIALS_DIRECTORY: "/run/credentials/hanix-portal.service" }).database.passwordFile)
    .toBe("/run/credentials/hanix-portal.service/hanix-portal-db-password");
  expect(readRuntimeConfig({ NODE_ENV: "production" }).oidc).toBeNull();
  expect(readRuntimeConfig({
    HANIX_PORTAL_PUBLIC_ORIGIN: "https://hanix.mossmsp.com",
    HANIX_PORTAL_OIDC_ISSUER: "https://auth.mossmsp.com/application/o/hanix-portal/",
    HANIX_PORTAL_OIDC_CLIENT_ID: "hanix-portal",
    HANIX_PORTAL_OIDC_REDIRECT_URI: "https://hanix.mossmsp.com/api/oidc/callback",
    CREDENTIALS_DIRECTORY: "/run/credentials/hanix-portal.service",
  }).oidc).toEqual({
    issuer: "https://auth.mossmsp.com/application/o/hanix-portal/",
    clientId: "hanix-portal",
    redirectUri: "https://hanix.mossmsp.com/api/oidc/callback",
    clientSecretFile: "/run/credentials/hanix-portal.service/hanix-oidc",
  });
  expect(() => readRuntimeConfig({
    HANIX_PORTAL_OIDC_ISSUER: "https://auth.mossmsp.com/application/o/hanix-portal/",
  })).toThrow("Portal OIDC requires issuer");
  expect(() => readRuntimeConfig({
    HANIX_PORTAL_PUBLIC_ORIGIN: "https://hanix.mossmsp.com",
    HANIX_PORTAL_OIDC_ISSUER: "http://auth.mossmsp.com/application/o/hanix-portal/",
    HANIX_PORTAL_OIDC_CLIENT_ID: "hanix-portal",
    HANIX_PORTAL_OIDC_REDIRECT_URI: "https://hanix.mossmsp.com/api/oidc/callback",
    CREDENTIALS_DIRECTORY: "/run/credentials/hanix-portal.service",
  })).toThrow("clean HTTPS issuer URL");
});

test("requires the app directory to use the private HaNix controller endpoint", () => {
  expect(readRuntimeConfig({ HANIX_PORTAL_APP_DIRECTORY_URL: "http://192.168.2.201:8787/v1/app-directory" }).appDirectoryUrl)
    .toBe("http://192.168.2.201:8787/v1/app-directory");
  expect(() => readRuntimeConfig({ HANIX_PORTAL_APP_DIRECTORY_URL: "https://public.example/v1/app-directory" }))
    .toThrow("private HaNix controller directory URL");
});

test("keeps API error detail stable and avoids internal exception messages", () => {
  expect(toApiProblem(new PortalError(403, "forbidden", "This action is not permitted."))).toMatchObject({
    status: 403,
    body: { code: "forbidden", detail: "This action is not permitted.", retryable: false },
  });
  expect(toApiProblem(new Error("database password must not leak"))).toMatchObject({
    status: 500,
    body: { code: "internal_error", detail: "The request failed. Try again, or contact an administrator if the problem continues." },
  });
});
