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
