import { createPortalApp } from "./app";
import { readRuntimeConfig } from "./config";
import { connectPortalDatabase, type PortalDatabase } from "./db/database";
import { bootstrapAdministrator } from "./auth";
import { PortalOidcClient } from "./oidc";
import { ControllerApplicationDirectory } from "./application-directory";

const config = readRuntimeConfig(process.env);
let oidc: PortalOidcClient | undefined;
if (config.oidc) {
  let clientSecret = "";
  for (let attempt = 1; attempt <= 12 && !oidc; attempt += 1) {
    try {
      clientSecret = (await Bun.file(config.oidc.clientSecretFile).text()).trim();
      oidc = await PortalOidcClient.discover({ ...config.oidc, clientSecret });
      console.info("Portal Authentik OIDC provider discovery succeeded.");
    } catch (error) {
      const response = error instanceof Error && error.cause instanceof Response
        ? error.cause
        : undefined;
      const responseDetail = response
        ? ` HTTP ${response.status} from ${new URL(response.url).origin}${new URL(response.url).pathname}`
        : "";
      const detail = error instanceof Error
        ? `${error.name}${"code" in error && typeof error.code === "string" ? ` (${error.code})` : ""}: ${error.message.replaceAll(clientSecret, "[redacted]")}${responseDetail}`
        : `Unknown discovery error${responseDetail}`;
      console.error(`Portal Authentik OIDC discovery attempt ${attempt}/12 failed. ${detail}`);
      if (attempt < 12) await Bun.sleep(Math.min(1_000 * 2 ** (attempt - 1), 8_000));
    }
  }
  if (!oidc) {
    console.error("Portal Authentik OIDC is unavailable; local sign-in remains enabled.");
  }
}
let database: PortalDatabase | undefined;
if (config.mode === "production") {
  if (!config.database.passwordFile) throw new Error("Portal PostgreSQL credential is unavailable.");
  const password = (await Bun.file(config.database.passwordFile).text()).trim();
  database = await connectPortalDatabase({
    host: config.database.host,
    port: config.database.port,
    database: config.database.name,
    user: config.database.user,
    password,
  });
  if (process.env.HANIX_PORTAL_BOOTSTRAP === "true") {
    if (!config.database.passwordFile) throw new Error("Portal bootstrap credentials are unavailable.");
    const bootstrapFile = `${process.env.CREDENTIALS_DIRECTORY}/hanix-bootstrap-password`;
    const bootstrapPassword = (await Bun.file(bootstrapFile).text()).trim();
    if (bootstrapPassword.length < 12) throw new Error("Portal bootstrap password does not meet the minimum length.");
    const created = await bootstrapAdministrator(database, bootstrapPassword);
    if (created) console.info("Created the initial HaNix Portal administrator; change its password at first login.");
  }
}
const app = createPortalApp({
  serveClient: config.mode === "production",
  webRoot: config.webRoot,
  database,
  oidc,
  appDirectory: config.appDirectoryUrl ? new ControllerApplicationDirectory(config.appDirectoryUrl) : undefined,
});

if (database) app.onStop(() => database?.close());

app.listen({ hostname: config.host, port: config.port });
console.info(`HaNix Portal API listening on ${config.host}:${config.port}`);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void app.stop().then(() => process.exit(0));
  });
}
