export interface RuntimeConfig {
  host: string;
  port: number;
  mode: "development" | "production" | "test";
  webRoot: string;
  database: {
    host: string;
    name: string;
    user: string;
    port: number;
    passwordFile: string | null;
  };
}

export function readRuntimeConfig(
  env: Record<string, string | undefined>,
): RuntimeConfig {
  const port = Number(env.HANIX_PORTAL_PORT ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("HANIX_PORTAL_PORT must be a valid TCP port");
  }
  const databasePort = Number(env.HANIX_PORTAL_DATABASE_PORT ?? "5432");
  if (!Number.isInteger(databasePort) || databasePort < 1 || databasePort > 65_535) {
    throw new Error("HANIX_PORTAL_DATABASE_PORT must be a valid TCP port");
  }

  const requestedMode = env.NODE_ENV;
  const mode = requestedMode === "production" || requestedMode === "test"
    ? requestedMode
    : "development";

  return {
    host: env.HANIX_PORTAL_HOST ?? "127.0.0.1",
    port,
    mode,
    webRoot: env.HANIX_PORTAL_WEB_ROOT ?? "dist/client",
    database: {
      host: env.HANIX_PORTAL_DATABASE_HOST ?? "127.0.0.1",
      name: env.HANIX_PORTAL_DATABASE_NAME ?? "hanix_portal",
      user: env.HANIX_PORTAL_DATABASE_USER ?? "hanix_portal",
      port: databasePort,
      passwordFile: env.CREDENTIALS_DIRECTORY
        ? `${env.CREDENTIALS_DIRECTORY}/hanix-portal-db-password`
        : null,
    },
  };
}
