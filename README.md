# HaNix Portal

The Portal is a registry-managed HaNix app. It presents authorized apps,
personal workspaces, and normalized live HaNix observations; it does not own
fleet configuration or scheduling.

## Runtime data

The service stores accounts, access grants, preferences, workspace folders,
layouts, and audit records in its dedicated `hanix_portal` PostgreSQL database.
The fleet supplies the database password through a systemd credential. The old
`/srv/hanix/apps/hanix-portal/portal.db` file is opened read-only and imported
once; it is retained as the migration source. Current cluster observations are
read by the server from etcd. RSS and calendar sources are fetched through
authenticated server endpoints that require HTTPS and reject local/private
destinations. Grafana frames require an administrator-approved origin.

## Checks

`nix flake check` builds the browser bundle and Bun server bundle and evaluates
the NixOS module. `bun test` exercises a PostgreSQL-backed test database; set
`HANIX_PORTAL_TEST_ADMIN_URL` to a disposable PostgreSQL administrative URL.
Tests create and drop uniquely named databases and do not connect to production.

### Browser acceptance suite

Run `bun install --frozen-lockfile` before the browser checks.
`bun run test:browser` launches a separate Google Chrome process with an
isolated persistent profile so the Push API can create a real device
subscription; the profile is removed after the run. The suite uses Playwright to
drive the Portal through its public route. Set `PORTAL_BASE_URL` to the
deployed Portal and optionally `PORTAL_STAGING_URL` to an isolated staging
instance. Set `AKADMIN_EMAIL` and `AKADMIN_PASS` for the Authentik sign-in flow;
the optional `PORTAL_LOGIN_USERNAME` and `PORTAL_LOGIN_PASSWORD` pair is only
for isolated local-login test accounts when no Authentik provider is configured;
set `CHROME_BIN` when Chrome is not at `/run/current-system/sw/bin/google-chrome`.
Set `PORTAL_BROWSER_MUTATIONS=1` only when `PORTAL_STAGING_URL` points to an
isolated instance; it creates a uniquely named workspace and embedded app fixture
there, then deletes both in cleanup. By default the deployed target remains
read-only. Set `PORTAL_BROWSER_PRODUCTION_MUTATIONS=1` only when the production
workspace persistence acceptance is explicitly in scope; it creates a uniquely
named temporary workspace for the authenticated user and deletes that exact
workspace in cleanup. It never edits an existing workspace or app record.
Results include redacted console and network
diagnostics, assertion summaries, a sanitized action timing trace, and cropped
page-heading and masked login screenshots under `test-results/browser/`.

`bun run test:browser:prove-failure` performs an intentional false assertion;
it must exit nonzero to verify that failures are reported to the caller.

The package expects `HANIX_PORTAL_DATABASE_URL` only for local development. In
the fleet, the module reads the database password from a protected systemd
credential and builds the connection string in the Portal process.
