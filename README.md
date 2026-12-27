# HaNix Portal

HaNix Portal is a registry-managed Bun, Elysia, TypeScript, React and
PostgreSQL application. The controller remains the owner of app placement and
deployment. The Portal consumes supported HaNix interfaces and never writes
scheduler or etcd state directly.

## Current implementation

The application shell supports Home, Workspaces, permission-aware navigation,
theme preference, responsive navigation and explicit connection states. Its
preview fixtures exist only in Vite development builds. The production
bootstrap endpoint requires authentication and returns no sample session or
infrastructure data. Local and Authentik sign-in, administration, groups,
roles, permissions and per-application access/lifecycle grants are implemented.
Workspace persistence and live HaNix resource integrations remain separate
workbook requirements.

The dynamic app directory reads registry metadata and fresh routes from HaNix's
private read-only controller interface. Portal filters those records through
the signed-in user's app grants; directory outages fail closed for apps while
workspace and account functions remain available. The PostgreSQL client uses an ordered schema migration journal. In the fleet,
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

## Application ingress and authorization boundary

Portal OIDC authenticates Portal sessions. Its application grant API authorizes
Portal-mediated access and lifecycle requests; it does not add a credential to
another application's native URL or automatically protect that app's direct
ingress. Native app accounts and app-level authorization remain authoritative
unless that app or an explicitly configured ingress integration enforces an
additional policy.

HaNix can render Caddy `forward_auth` for an app that declares SSO support and
has `sso.enable`, provider and private `authUrl` configured. That integration
enforces the configured provider's authentication at the route. It does not
evaluate Portal per-user/group application grants. The currently evaluated
fleet manifest has forward-auth disabled for every app, so current direct app
routes do not inherit Portal permissions. Enable a supported app's ingress SSO
only through its reviewed fleet configuration, and describe its native app
authorization separately; never treat hidden Portal navigation as direct-route
access control.
