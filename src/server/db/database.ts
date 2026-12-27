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

const migrations = [
  {
    version: "0001",
    name: "portal system settings",
    sql: "CREATE TABLE IF NOT EXISTS portal_system_settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())",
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
        await transaction.unsafe(migration.sql);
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
