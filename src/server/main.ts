import { createPortalApp } from "./app";
import { readRuntimeConfig } from "./config";
import { connectPortalDatabase, type PortalDatabase } from "./db/database";

const config = readRuntimeConfig(process.env);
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
}
const app = createPortalApp({
  serveClient: config.mode === "production",
  webRoot: config.webRoot,
  database,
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
