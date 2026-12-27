import postgres, { type Sql } from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";

export interface DatabaseOptions {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export interface PortalDatabase {
  sql: Sql;
  orm: PostgresJsDatabase;
  check: () => Promise<void>;
  close: () => Promise<void>;
}

const migrations: { version: string; name: string; statements: string[] }[] = [
  {
    version: "0001",
    name: "portal system settings",
    statements: ["CREATE TABLE IF NOT EXISTS portal_system_settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())"],
  },
  {
    version: "0002",
    name: "local authentication and sessions",
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id bigserial PRIMARY KEY,
        username text UNIQUE NOT NULL,
        password_hash text NOT NULL,
        role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('administrator','operator','viewer')),
        enabled boolean NOT NULL DEFAULT true,
        must_change boolean NOT NULL DEFAULT true,
        is_global_admin boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        last_login_at timestamptz
      )`,
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_global_admin boolean NOT NULL DEFAULT false",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()",
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz",
      "UPDATE users SET is_global_admin = true WHERE role = 'administrator' AND is_global_admin = false",
      `CREATE TABLE IF NOT EXISTS portal_auth_sessions (
        token_hash text PRIMARY KEY,
        user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz
      )`,
      "CREATE INDEX IF NOT EXISTS portal_auth_sessions_user_idx ON portal_auth_sessions (user_id)",
      `CREATE TABLE IF NOT EXISTS portal_login_limits (
        username_hash text PRIMARY KEY,
        failed_count integer NOT NULL DEFAULT 0,
        window_started_at timestamptz NOT NULL DEFAULT now(),
        locked_until timestamptz
      )`,
    ],
  },
  {
    version: "0003",
    name: "single-use password reset tokens",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_password_reset_tokens (
        token_hash text PRIMARY KEY,
        user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        issued_by bigint REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz
      )`,
      "CREATE INDEX IF NOT EXISTS portal_password_reset_user_idx ON portal_password_reset_tokens (user_id)",
    ],
  },
  {
    version: "0004",
    name: "stable session identifiers for administration",
    statements: [
      "ALTER TABLE portal_auth_sessions ADD COLUMN IF NOT EXISTS id bigserial",
      "CREATE UNIQUE INDEX IF NOT EXISTS portal_auth_sessions_id_idx ON portal_auth_sessions (id)",
    ],
  },
  {
    version: "0005",
    name: "groups and normalized role assignments",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_roles (
        id bigserial PRIMARY KEY,
        role_key text NOT NULL UNIQUE CHECK (role_key ~ '^[a-z][a-z0-9._-]{1,63}$'),
        display_name text NOT NULL,
        is_system boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      "INSERT INTO portal_roles (role_key, display_name, is_system) VALUES ('viewer', 'Viewer', true), ('operator', 'Operator', true) ON CONFLICT (role_key) DO NOTHING",
      `CREATE TABLE IF NOT EXISTS portal_groups (
        id bigserial PRIMARY KEY,
        slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9-]{1,62}$'),
        name text NOT NULL UNIQUE,
        description text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS portal_user_roles (
        user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role_id bigint NOT NULL REFERENCES portal_roles(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, role_id)
      )`,
      `CREATE TABLE IF NOT EXISTS portal_group_memberships (
        group_id bigint NOT NULL REFERENCES portal_groups(id) ON DELETE CASCADE,
        user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_id, user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS portal_group_roles (
        group_id bigint NOT NULL REFERENCES portal_groups(id) ON DELETE CASCADE,
        role_id bigint NOT NULL REFERENCES portal_roles(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_id, role_id)
      )`,
      "CREATE INDEX IF NOT EXISTS portal_group_memberships_user_idx ON portal_group_memberships (user_id)",
      "CREATE INDEX IF NOT EXISTS portal_group_roles_role_idx ON portal_group_roles (role_id)",
      `INSERT INTO portal_user_roles (user_id, role_id)
        SELECT u.id, r.id FROM users u JOIN portal_roles r ON r.role_key = u.role
        WHERE u.is_global_admin = false AND u.role IN ('viewer', 'operator')
        ON CONFLICT DO NOTHING`,
    ],
  },
  {
    version: "0006",
    name: "permission catalog and role grants",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_permissions (
        permission_key text PRIMARY KEY CHECK (permission_key ~ '^[a-z][a-z0-9_-]*(\\.[a-z][a-z0-9_-]*)+$'),
        resource_type text NOT NULL CHECK (resource_type ~ '^[a-z][a-z0-9_-]*$'),
        action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_-]*(\\.[a-z][a-z0-9_-]*)*$'),
        description text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS portal_role_permissions (
        role_id bigint NOT NULL REFERENCES portal_roles(id) ON DELETE CASCADE,
        permission_key text NOT NULL REFERENCES portal_permissions(permission_key) ON DELETE RESTRICT,
        resource_id text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (role_id, permission_key, resource_id),
        CHECK (length(resource_id) <= 128)
      )`,
      "CREATE INDEX IF NOT EXISTS portal_role_permissions_permission_idx ON portal_role_permissions (permission_key, resource_id)",
      `INSERT INTO portal_permissions (permission_key, resource_type, action, description) VALUES
        ('identity.users.read', 'identity', 'users.read', 'View and manage Portal accounts'),
        ('workspace.read', 'workspace', 'read', 'View assigned workspaces'),
        ('application.read', 'application', 'read', 'View assigned applications'),
        ('infrastructure.read', 'infrastructure', 'read', 'View infrastructure status'),
        ('portal.groups.manage', 'portal', 'groups.manage', 'Manage Portal groups'),
        ('portal.roles.manage', 'portal', 'roles.manage', 'Manage Portal roles and grants')
        ON CONFLICT (permission_key) DO NOTHING`,
      `INSERT INTO portal_role_permissions (role_id, permission_key)
        SELECT r.id, p.permission_key FROM portal_roles r CROSS JOIN portal_permissions p
        WHERE (r.role_key = 'viewer' AND p.permission_key IN ('workspace.read', 'application.read'))
           OR (r.role_key = 'operator' AND p.permission_key IN ('workspace.read', 'application.read', 'infrastructure.read'))
        ON CONFLICT DO NOTHING`,
    ],
  },
  {
    version: "0007",
    name: "per-application principal grants",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_application_grants (
        application_id text NOT NULL CHECK (application_id ~ '^[a-z][a-z0-9-]{1,62}$'),
        user_id bigint REFERENCES users(id) ON DELETE CASCADE,
        group_id bigint REFERENCES portal_groups(id) ON DELETE CASCADE,
        role_id bigint REFERENCES portal_roles(id) ON DELETE CASCADE,
        capability text NOT NULL CHECK (capability IN ('access', 'lifecycle')),
        granted_by bigint REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((user_id IS NOT NULL)::int + (group_id IS NOT NULL)::int + (role_id IS NOT NULL)::int = 1)
      )`,
      "CREATE UNIQUE INDEX IF NOT EXISTS portal_application_grants_user_idx ON portal_application_grants (application_id, user_id, capability) WHERE user_id IS NOT NULL",
      "CREATE UNIQUE INDEX IF NOT EXISTS portal_application_grants_group_idx ON portal_application_grants (application_id, group_id, capability) WHERE group_id IS NOT NULL",
      "CREATE UNIQUE INDEX IF NOT EXISTS portal_application_grants_role_idx ON portal_application_grants (application_id, role_id, capability) WHERE role_id IS NOT NULL",
    ],
  },
  {
    version: "0008",
    name: "verified external identities",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_external_identities (
        id bigserial PRIMARY KEY,
        issuer text NOT NULL CHECK (length(issuer) BETWEEN 8 AND 512),
        subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 512),
        user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        preferred_username text NOT NULL DEFAULT '' CHECK (length(preferred_username) <= 128),
        display_name text NOT NULL DEFAULT '' CHECK (length(display_name) <= 128),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (issuer, subject),
        UNIQUE (issuer, user_id)
      )`,
      "CREATE INDEX IF NOT EXISTS portal_external_identities_user_idx ON portal_external_identities (user_id)",
      "ALTER TABLE portal_auth_sessions ADD COLUMN IF NOT EXISTS external_identity_id bigint REFERENCES portal_external_identities(id) ON DELETE CASCADE",
      "CREATE INDEX IF NOT EXISTS portal_auth_sessions_identity_idx ON portal_auth_sessions (external_identity_id)",
    ],
  },
  {
    version: "0009",
    name: "scoped external group mappings",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_external_group_mappings (
        id bigserial PRIMARY KEY,
        issuer text NOT NULL CHECK (length(issuer) BETWEEN 8 AND 512),
        external_group text NOT NULL CHECK (length(external_group) BETWEEN 1 AND 128),
        group_id bigint NOT NULL REFERENCES portal_groups(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (issuer, external_group),
        UNIQUE (issuer, group_id)
      )`,
      `CREATE TABLE IF NOT EXISTS portal_external_group_memberships (
        identity_id bigint NOT NULL REFERENCES portal_external_identities(id) ON DELETE CASCADE,
        group_id bigint NOT NULL REFERENCES portal_groups(id) ON DELETE CASCADE,
        external_group text NOT NULL CHECK (length(external_group) BETWEEN 1 AND 128),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (identity_id, group_id)
      )`,
      "CREATE INDEX IF NOT EXISTS portal_external_group_memberships_group_idx ON portal_external_group_memberships (group_id)",
    ],
  },
  {
    version: "0010",
    name: "persistent default Home workspaces",
    statements: [
      `CREATE TABLE IF NOT EXISTS portal_workspaces (
        id bigserial PRIMARY KEY,
        user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 64),
        icon text NOT NULL DEFAULT 'home' CHECK (length(icon) BETWEEN 1 AND 64),
        is_home boolean NOT NULL DEFAULT false,
        sort_order integer NOT NULL DEFAULT 0,
        layout jsonb NOT NULL DEFAULT '{"version":1,"items":[]}'::jsonb CHECK (jsonb_typeof(layout) = 'object'),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      "CREATE UNIQUE INDEX IF NOT EXISTS portal_workspaces_one_home_per_user_idx ON portal_workspaces (user_id) WHERE is_home",
      `CREATE OR REPLACE FUNCTION portal_create_default_home_workspace() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO portal_workspaces (user_id, name, icon, is_home, sort_order)
          VALUES (NEW.id, 'Home', 'home', true, 0)
          ON CONFLICT DO NOTHING;
          RETURN NEW;
        END;
        $$`,
      "DROP TRIGGER IF EXISTS portal_users_create_home_workspace ON users",
      "CREATE TRIGGER portal_users_create_home_workspace AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION portal_create_default_home_workspace()",
      `INSERT INTO portal_workspaces (user_id, name, icon, is_home, sort_order)
        SELECT id, 'Home', 'home', true, 0 FROM users
        ON CONFLICT DO NOTHING`,
      "CREATE INDEX IF NOT EXISTS portal_workspaces_user_order_idx ON portal_workspaces (user_id, is_home DESC, sort_order, id)",
    ],
  },
  {
    version: "0011",
    name: "workspace selection and ownership constraints",
    statements: [
      "ALTER TABLE portal_workspaces ADD CONSTRAINT portal_workspaces_user_id_unique UNIQUE (user_id, id)",
      "CREATE UNIQUE INDEX IF NOT EXISTS portal_workspaces_user_name_unique_idx ON portal_workspaces (user_id, lower(name))",
      `CREATE TABLE IF NOT EXISTS portal_workspace_preferences (
        user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        selected_workspace_id bigint,
        updated_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (user_id, selected_workspace_id)
          REFERENCES portal_workspaces (user_id, id)
          ON DELETE SET NULL (selected_workspace_id)
      )`,
      `INSERT INTO portal_workspace_preferences (user_id, selected_workspace_id)
        SELECT user_id, id FROM portal_workspaces WHERE is_home
        ON CONFLICT (user_id) DO NOTHING`,
      `CREATE OR REPLACE FUNCTION portal_create_default_home_workspace() RETURNS trigger
        LANGUAGE plpgsql AS $$
        DECLARE home_id bigint;
        BEGIN
          INSERT INTO portal_workspaces (user_id, name, icon, is_home, sort_order)
          VALUES (NEW.id, 'Home', 'home', true, 0)
          ON CONFLICT DO NOTHING;
          SELECT id INTO home_id FROM portal_workspaces WHERE user_id = NEW.id AND is_home;
          INSERT INTO portal_workspace_preferences (user_id, selected_workspace_id)
          VALUES (NEW.id, home_id)
          ON CONFLICT (user_id) DO NOTHING;
          RETURN NEW;
        END;
        $$`,
    ],
  },
];

export async function connectPortalDatabase(options: DatabaseOptions): Promise<PortalDatabase> {
  if (!options.host || !options.database || !options.user || !options.password) {
    throw new Error("Portal PostgreSQL connection settings are incomplete.");
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) {
    throw new Error("Portal PostgreSQL port must be a valid TCP port.");
  }

  const sql = postgres({
    host: options.host,
    port: options.port,
    database: options.database,
    username: options.user,
    password: options.password,
    max: 8,
    connect_timeout: 5,
    idle_timeout: 30,
    onnotice: () => undefined,
    connection: { application_name: "hanix-portal" },
  });

  try {
    await sql`SELECT 1`;
    await sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(hashtext('hanix-portal-schema-migrations'))`;
      await transaction`CREATE TABLE IF NOT EXISTS portal_schema_journal (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
      for (const migration of migrations) {
        const [applied] = await transaction`SELECT version FROM portal_schema_journal WHERE version = ${migration.version}`;
        if (applied) continue;
        for (const statement of migration.statements) await transaction.unsafe(statement);
        await transaction`INSERT INTO portal_schema_journal (version) VALUES (${migration.version})`;
      }
    });
  } catch (error) {
    await sql.end({ timeout: 2 }).catch(() => undefined);
    throw new Error("Portal PostgreSQL connection or migration failed.", { cause: error });
  }

  return {
    sql,
    orm: drizzle(sql),
    check: async () => { await sql`SELECT 1`; },
    close: () => sql.end({ timeout: 5 }),
  };
}
