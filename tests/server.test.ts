import { describe, expect, test } from "bun:test";
import { createPortalApp } from "../src/server/app";
import { readRuntimeConfig } from "../src/server/config";
import { PortalError, toApiProblem } from "../src/server/errors";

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
