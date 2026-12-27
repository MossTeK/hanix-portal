import ./instance-module.nix {
  appName = "hanix-portal-stage";
  serviceName = "hanix-portal-stage";
  defaultDatabaseName = "hanix_portal_stage";
  defaultLegacyDatabasePath = "/srv/hanix/apps/hanix-portal-stage/portal.db";
}
