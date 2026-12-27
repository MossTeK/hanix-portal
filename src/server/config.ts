export interface RuntimeConfig {
  host: string;
  port: number;
  mode: "development" | "production" | "test";
  webRoot: string;
  publicOrigin: string | null;
  oidc: {
    issuer: string;
    clientId: string;
    redirectUri: string;
    clientSecretFile: string;
  } | null;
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
  const issuer = env.HANIX_PORTAL_OIDC_ISSUER?.trim() ?? "";
  const clientId = env.HANIX_PORTAL_OIDC_CLIENT_ID?.trim() ?? "";
  const redirectUri = env.HANIX_PORTAL_OIDC_REDIRECT_URI?.trim() ?? "";
  const configuredOidc = [issuer, clientId, redirectUri].some(Boolean);
  const credentialDirectory = env.CREDENTIALS_DIRECTORY?.trim() ?? "";
  if (configuredOidc && (!issuer || !clientId || !redirectUri || !credentialDirectory)) {
    throw new Error("Portal OIDC requires issuer, client ID, redirect URI, and a systemd client secret credential.");
  }
  if (configuredOidc) {
    const issuerUrl = new URL(issuer);
    const redirectUrl = new URL(redirectUri);
    if (issuerUrl.protocol !== "https:" || issuerUrl.username || issuerUrl.password || issuerUrl.search || issuerUrl.hash) {
      throw new Error("HANIX_PORTAL_OIDC_ISSUER must be a clean HTTPS issuer URL.");
    }
    if (redirectUrl.protocol !== "https:" || redirectUrl.username || redirectUrl.password || redirectUrl.search || redirectUrl.hash) {
      throw new Error("HANIX_PORTAL_OIDC_REDIRECT_URI must be a clean HTTPS callback URL.");
    }
    const publicOrigin = env.HANIX_PORTAL_PUBLIC_ORIGIN?.trim();
    if (!publicOrigin || redirectUrl.origin !== new URL(publicOrigin).origin) {
      throw new Error("Portal OIDC redirect URI must use the configured public Portal origin.");
    }
  }

  return {
    host: env.HANIX_PORTAL_HOST ?? "127.0.0.1",
    port,
    mode,
    webRoot: env.HANIX_PORTAL_WEB_ROOT ?? "dist/client",
    publicOrigin: env.HANIX_PORTAL_PUBLIC_ORIGIN ?? null,
    oidc: configuredOidc ? {
      issuer,
      clientId,
      redirectUri,
      clientSecretFile: `${credentialDirectory}/hanix-oidc`,
    } : null,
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
