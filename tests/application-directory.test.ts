import { describe, expect, test } from "bun:test";
import { ControllerApplicationDirectory } from "../src/server/application-directory";

describe("controller app directory", () => {
  test("accepts only a private IPv4 controller endpoint", () => {
    expect(() => new ControllerApplicationDirectory("https://controller.example/v1/app-directory")).toThrow("private HTTP endpoint");
    expect(() => new ControllerApplicationDirectory("http://203.0.113.9:8787/v1/app-directory")).toThrow("private HTTP endpoint");
    expect(() => new ControllerApplicationDirectory("http://192.168.2.201:8787/other")).toThrow("private HTTP endpoint");
  });

  test("validates and maps live registered applications to HTTPS routes", async () => {
    let requested = "";
    const directory = new ControllerApplicationDirectory(
      "http://192.168.2.201:8787/v1/app-directory",
      async (input) => {
        requested = String(input);
        return Response.json({
          schemaVersion: 1,
          revision: "a".repeat(40),
          applications: [
            { instanceId: "outline", appId: "hanix.outline", title: "Outline", description: "Notes", version: "2.0", domain: "notes.example.test", state: "healthy" },
            { instanceId: "stale", appId: "hanix.stale", title: "Stale", version: "1", domain: "stale.example.test", state: "unknown" },
            { instanceId: "bad-domain", appId: "hanix.bad", title: "Bad", version: "1", domain: "evil.test/path", state: "healthy" },
          ],
        });
      },
    );

    expect(await directory.list()).toEqual([{
      id: "outline",
      name: "Outline",
      description: "Notes",
      url: "https://notes.example.test",
      version: "2.0",
      state: "healthy",
    }]);
    expect(requested).toBe("http://192.168.2.201:8787/v1/app-directory");
  });

  test("fails closed when the controller directory is unavailable or malformed", async () => {
    const unavailable = new ControllerApplicationDirectory(
      "http://192.168.2.201:8787/v1/app-directory",
      async () => new Response("", { status: 503 }),
    );
    await expect(unavailable.list()).rejects.toThrow("unavailable");
    const malformed = new ControllerApplicationDirectory(
      "http://192.168.2.201:8787/v1/app-directory",
      async () => new Response("not-json"),
    );
    await expect(malformed.list()).rejects.toThrow("invalid");
  });
});
