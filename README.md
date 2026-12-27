# HaNix Portal

HaNix Portal is being rebuilt as a registry-managed Bun, Elysia, TypeScript,
React and PostgreSQL application. The controller remains the owner of app
placement and deployment. The Portal will consume only supported HaNix
interfaces and will not write scheduler or etcd state directly.

## Current implementation

The application shell supports Home, Workspaces, permission-aware navigation,
theme preference, responsive navigation and explicit connection states. Its
preview fixtures exist only in Vite development builds. The production
bootstrap endpoint requires authentication and returns no sample session or
infrastructure data. Authentication, persistent workspace behavior and the
administration integrations are still being implemented; this revision is not
ready to replace the running production Portal.

The PostgreSQL client uses an ordered schema migration journal. In the fleet,
the database password is supplied as a systemd credential; its value is read
only by the process at startup. Existing database files and application data
are not removed or rewritten by this source tree.

The first Portal account is the local global Administrator. Bootstrap and
break-glass recovery use the installation's systemd credential sourced from
SOPS. Startup leaves an enabled global Administrator untouched; when none
exists, it creates or recovers the reserved `admin` account, forces a password
change, revokes its old sessions, and clears its login lock. Account mutation
services serialize global Administrator changes and refuse to disable, demote,
or delete the last enabled global Administrator. Operators should repair the
SOPS credential through the fleet's reviewed path and let HaNix reconcile the
service; never edit Portal database rows as a recovery shortcut.

## Development and checks

Use Bun 1.4.4, matching the current HaNix fleet Nixpkgs input.

```sh
bun install --frozen-lockfile
bun run check
nix flake check
```

Database integration tests use a disposable local PostgreSQL instance. Set
`HANIX_PORTAL_TEST_ADMIN_URL` to its administrative connection string; tests
create and drop a uniquely named database. Never point this variable at a
production database.

The Nix package exports a native HaNix application contract and non-root
systemd service. It is activated through the registry and private fleet, never
by starting an unmanaged production service.
