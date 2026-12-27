import ./instance-module.nix {
  appName = "hanix-portal";
  serviceName = "hanix-portal";
  defaultDatabaseName = "hanix_portal";
  defaultLegacyDatabasePath = "/srv/hanix/apps/hanix-portal/portal.db";
}
