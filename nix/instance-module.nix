{ appName, serviceName, defaultDatabaseName, defaultLegacyDatabasePath }:
{ config, lib, ... }:
let settings = config.services.hanix.hanixapp.${appName};
in {
  options.services.hanix.hanixapp.${appName} = {
    package = lib.mkOption { type = lib.types.nullOr lib.types.package; default = null; };
    tokenFile = lib.mkOption { type = lib.types.nullOr lib.types.path; default = "/run/secrets/hanix-portal-token"; };
    host = lib.mkOption { type = lib.types.str; default = "0.0.0.0"; };
    endpoints = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ ]; description = "Deprecated compatibility option; listener addresses are owned by the node firewall and HaNix route contract."; };
    legacyDatabasePath = lib.mkOption { type = lib.types.nullOr lib.types.str; default = defaultLegacyDatabasePath; description = "Optional read-only SQLite source retained for compatibility with the one-time migration."; };
    databaseHost = lib.mkOption { type = lib.types.str; default = "127.0.0.1"; };
    databaseName = lib.mkOption { type = lib.types.str; default = defaultDatabaseName; };
    databaseUser = lib.mkOption { type = lib.types.str; default = "hanix_portal"; };
    databasePasswordFile = lib.mkOption { type = lib.types.nullOr lib.types.path; default = null; };
    grafanaOrigins = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ ]; };
    user = lib.mkOption { type = lib.types.str; default = "hanix-portal"; };
    group = lib.mkOption { type = lib.types.str; default = "hanix-portal"; };
    oidcIssuer = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    oidcClientId = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    oidcRedirectUri = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    oidcSecretFile = lib.mkOption { type = lib.types.nullOr lib.types.path; default = null; };
    publicOrigin = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; };
    appDirectoryUrl = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; description = "Private read-only HaNix controller app-directory endpoint."; };
    bootstrap = lib.mkOption { type = lib.types.bool; default = false; };
    bootstrapPasswordFile = lib.mkOption { type = lib.types.nullOr lib.types.path; default = null; };
  };

  config = lib.mkIf settings.enabled {
    users.groups.${settings.group} = { gid = 992; };
    users.users.${settings.user} = { isSystemUser = true; uid = 992; group = settings.group; };
    systemd.services.${serviceName} = {
      description = "HaNix Portal (${appName})";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      unitConfig.RequiresMountsFor = lib.optionals (settings.legacyDatabasePath != null) [ settings.legacyDatabasePath ];
      serviceConfig = {
        ExecStart = "${settings.package}/bin/hanix-portal";
        Environment = [
          "NODE_ENV=production"
          "HANIX_PORTAL_HOST=${settings.host}"
          "HANIX_PORTAL_PORT=${toString settings.port}"
          "HANIX_PORTAL_DATABASE_HOST=${settings.databaseHost}"
          "HANIX_PORTAL_DATABASE_NAME=${settings.databaseName}"
          "HANIX_PORTAL_DATABASE_USER=${settings.databaseUser}"
          "HANIX_PORTAL_GRAFANA_ORIGINS=${lib.concatStringsSep "," settings.grafanaOrigins}"
          "HANIX_PORTAL_BOOTSTRAP=${if settings.bootstrap then "true" else "false"}"
        ] ++ lib.optional (settings.publicOrigin != null) "HANIX_PORTAL_PUBLIC_ORIGIN=${settings.publicOrigin}"
          ++ lib.optional (settings.appDirectoryUrl != null) "HANIX_PORTAL_APP_DIRECTORY_URL=${settings.appDirectoryUrl}"
          ++ lib.optional (settings.oidcIssuer != null) "HANIX_PORTAL_OIDC_ISSUER=${settings.oidcIssuer}"
          ++ lib.optional (settings.oidcClientId != null) "HANIX_PORTAL_OIDC_CLIENT_ID=${settings.oidcClientId}"
          ++ lib.optional (settings.oidcRedirectUri != null) "HANIX_PORTAL_OIDC_REDIRECT_URI=${settings.oidcRedirectUri}";
        User = settings.user;
        Group = settings.group;
        Restart = "on-failure";
        RestartSec = "3s";
        TimeoutStopSec = "30s";
        KillSignal = "SIGTERM";
        UMask = "0077";
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        CapabilityBoundingSet = "";
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
        ReadOnlyPaths = lib.optionals (settings.legacyDatabasePath != null) [ (builtins.dirOf settings.legacyDatabasePath) ];
        LoadCredential = lib.optionals (settings.oidcSecretFile != null) [ "hanix-oidc:${settings.oidcSecretFile}" ]
          ++ lib.optionals (settings.bootstrapPasswordFile != null) [ "hanix-bootstrap-password:${settings.bootstrapPasswordFile}" ]
          ++ lib.optionals (settings.databasePasswordFile != null) [ "hanix-portal-db-password:${settings.databasePasswordFile}" ];
      };
    };
    assertions = [
      { assertion = !settings.enabled || settings.package != null; message = "enabled ${appName} requires its package"; }
      { assertion = !settings.enabled || settings.tokenFile != null; message = "enabled ${appName} requires its token file"; }
      { assertion = !settings.bootstrap || settings.bootstrapPasswordFile != null; message = "${appName} bootstrap requires a protected password file"; }
      { assertion = !settings.enabled || settings.databasePasswordFile != null; message = "enabled ${appName} requires a PostgreSQL password credential"; }
      { assertion = !settings.enabled || (builtins.all (value: value == null) [ settings.oidcIssuer settings.oidcClientId settings.oidcRedirectUri settings.oidcSecretFile ] || builtins.all (value: value != null) [ settings.oidcIssuer settings.oidcClientId settings.oidcRedirectUri settings.oidcSecretFile ]); message = "${appName} OIDC requires issuer, client ID, redirect URI, and secret file together"; }
    ];
  };
}
