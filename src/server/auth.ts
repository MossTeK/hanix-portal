import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import type { TransactionSql } from "postgres";
import type { PortalDatabase } from "./db/database";

function scryptAsync(password: string, salt: Buffer, length: number, options: { N: number; r: number; p: number; maxmem: number }) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, length, options, (error, derived) => error ? reject(error) : resolve(derived));
  });
}
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const cookieName = "hanix_portal_session";
const passwordMinimum = 12;
const globalAdminStateLock = "hanix-portal-global-admin-state";

export interface AuthUser {
  id: string;
  sessionId: string;
  username: string;
  displayName: string;
  authSource: "local" | "authentik";
  roles: string[];
  mustChange: boolean;
  isGlobalAdmin: boolean;
  permissions: string[];
}

function tokenHash(value: string) {
  if (typeof value !== "string") throw new TypeError(`Token hash expected text, received ${Object.prototype.toString.call(value)}`);
  return createHash("sha256").update(value).digest("hex");
}

function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

function validUsername(value: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(value);
}

export async function hashPassword(password: string) {
  if (password.length < passwordMinimum || password.length > 256) throw new Error("Password length is outside the supported range.");
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

async function verifyPassword(password: string, encoded: string) {
  if (typeof password !== "string" || typeof encoded !== "string") throw new TypeError("Password verification requires text inputs.");
  const [algorithm, n, r, p, saltText, keyText] = encoded.split("$");
  if (algorithm !== "scrypt" || !n || !r || !p || !saltText || !keyText) return false;
  const expected = Buffer.from(keyText, "base64url");
  try {
    const actual = await scryptAsync(password, Buffer.from(saltText, "base64url"), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function sessionCookie(token: string, secure: boolean) {
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionLifetimeMs / 1000}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean) {
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}

function cookieValue(request: Request) {
  const header = request.headers.get("cookie") ?? "";
  const pair = header.split(";").map((entry) => entry.trim()).find((entry) => entry.startsWith(`${cookieName}=`));
  return pair?.slice(cookieName.length + 1) ?? null;
}

function safeEqualText(left: string, right: string) {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function permissionsFor(user: { is_global_admin: boolean; permission_keys?: string[] }) {
  // This marker keeps the client view in sync; authorization uses the
  // persisted global-admin flag, so new permissions need no catalog update.
  if (user.is_global_admin) return ["*"];
  return [...new Set(user.permission_keys ?? [])];
}

export function hasPermission(user: Pick<AuthUser, "isGlobalAdmin" | "permissions">, permission: string) {
  return permission.trim().length > 0 && (user.isGlobalAdmin || user.permissions.includes(permission));
}

export function canAccessGovernedResource(
  user: Pick<AuthUser, "isGlobalAdmin" | "permissions">,
  resourceType: string,
  resourceId: string,
  action: string,
) {
  if (!resourceType.trim() || !resourceId.trim() || !action.trim()) return false;
  if (user.isGlobalAdmin) return true;
  return user.permissions.includes(`${resourceType}.${action}`) || user.permissions.includes(`${resourceType}:${resourceId}.${action}`);
}

async function findUser(database: PortalDatabase, username: string) {
  const rows = await database.sql`
    SELECT u.id, u.username, u.password_hash, u.role, u.enabled, u.must_change, u.is_global_admin,
      ARRAY(SELECT DISTINCT assigned.role_key FROM (
        SELECT r.role_key FROM portal_user_roles ur JOIN portal_roles r ON r.id = ur.role_id WHERE ur.user_id = u.id
        UNION
        SELECT r.role_key FROM portal_group_memberships gm JOIN portal_group_roles gr ON gr.group_id = gm.group_id JOIN portal_roles r ON r.id = gr.role_id WHERE gm.user_id = u.id
        UNION
        SELECT r.role_key FROM portal_external_identities i JOIN portal_external_group_memberships egm ON egm.identity_id = i.id JOIN portal_group_roles gr ON gr.group_id = egm.group_id JOIN portal_roles r ON r.id = gr.role_id WHERE i.user_id = u.id
      ) assigned ORDER BY assigned.role_key) AS role_keys,
      ARRAY(SELECT DISTINCT CASE WHEN rp.resource_id = '' THEN rp.permission_key ELSE p.resource_type || ':' || rp.resource_id || '.' || p.action END
        FROM (SELECT ur.role_id FROM portal_user_roles ur WHERE ur.user_id = u.id UNION SELECT gr.role_id FROM portal_group_memberships gm JOIN portal_group_roles gr ON gr.group_id = gm.group_id WHERE gm.user_id = u.id UNION SELECT gr.role_id FROM portal_external_identities i JOIN portal_external_group_memberships egm ON egm.identity_id = i.id JOIN portal_group_roles gr ON gr.group_id = egm.group_id WHERE i.user_id = u.id) assigned_roles
        JOIN portal_role_permissions rp ON rp.role_id = assigned_roles.role_id JOIN portal_permissions p ON p.permission_key = rp.permission_key
        ORDER BY 1) AS permission_keys
    FROM users u WHERE u.username = ${username} LIMIT 1`;
  return rows[0] as ({ id: string; username: string; password_hash: string; role: string; enabled: boolean; must_change: boolean; is_global_admin: boolean; role_keys: string[]; permission_keys: string[] } | undefined);
}

export async function currentUser(database: PortalDatabase, request: Request): Promise<AuthUser | null> {
  const token = cookieValue(request);
  if (!token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;
  const rows = await database.sql`
    SELECT u.id, s.id AS session_id, u.username, u.role, u.must_change, u.is_global_admin,
      COALESCE(NULLIF(i.display_name, ''), NULLIF(i.preferred_username, ''), u.username) AS display_name,
      CASE WHEN i.id IS NULL THEN 'local' ELSE 'authentik' END AS auth_source,
      ARRAY(SELECT DISTINCT assigned.role_key FROM (
        SELECT r.role_key FROM portal_user_roles ur JOIN portal_roles r ON r.id = ur.role_id WHERE ur.user_id = u.id
        UNION
        SELECT r.role_key FROM portal_group_memberships gm JOIN portal_group_roles gr ON gr.group_id = gm.group_id JOIN portal_roles r ON r.id = gr.role_id WHERE gm.user_id = u.id
        UNION
        SELECT r.role_key FROM portal_external_group_memberships egm JOIN portal_group_roles gr ON gr.group_id = egm.group_id JOIN portal_roles r ON r.id = gr.role_id WHERE egm.identity_id = i.id
      ) assigned ORDER BY assigned.role_key) AS role_keys,
      ARRAY(SELECT DISTINCT CASE WHEN rp.resource_id = '' THEN rp.permission_key ELSE p.resource_type || ':' || rp.resource_id || '.' || p.action END
        FROM (SELECT ur.role_id FROM portal_user_roles ur WHERE ur.user_id = u.id UNION SELECT gr.role_id FROM portal_group_memberships gm JOIN portal_group_roles gr ON gr.group_id = gm.group_id WHERE gm.user_id = u.id UNION SELECT gr.role_id FROM portal_external_group_memberships egm JOIN portal_group_roles gr ON gr.group_id = egm.group_id WHERE egm.identity_id = i.id) assigned_roles
        JOIN portal_role_permissions rp ON rp.role_id = assigned_roles.role_id JOIN portal_permissions p ON p.permission_key = rp.permission_key
        ORDER BY 1) AS permission_keys
    FROM portal_auth_sessions s JOIN users u ON u.id = s.user_id
    LEFT JOIN portal_external_identities i ON i.id = s.external_identity_id
    WHERE s.token_hash = ${tokenHash(token)} AND s.revoked_at IS NULL AND s.expires_at > now() AND u.enabled = true
    LIMIT 1`;
  const row = rows[0] as ({ id: string; session_id: string; username: string; role: string; must_change: boolean; is_global_admin: boolean; display_name: string; auth_source: "local" | "authentik"; role_keys: string[]; permission_keys: string[] } | undefined);
  if (!row) return null;
  return { id: String(row.id), sessionId: String(row.session_id), username: row.username, displayName: row.display_name, authSource: row.auth_source, roles: row.role_keys, mustChange: row.must_change, isGlobalAdmin: row.is_global_admin, permissions: permissionsFor(row) };
}

export async function login(database: PortalDatabase, usernameInput: string, password: string, secure: boolean) {
  const username = normalizeUsername(usernameInput);
  const key = tokenHash(username);
  const [limit] = await database.sql`SELECT failed_count, window_started_at, locked_until FROM portal_login_limits WHERE username_hash = ${key}`;
  const now = Date.now();
  if (limit?.locked_until && new Date(String(limit.locked_until)).getTime() > now) return { ok: false as const, locked: true };
  const user = validUsername(username) ? await findUser(database, username) : undefined;
  // Spend comparable password-hash work for unknown users to reduce username timing leaks.
  const hash = user?.password_hash ?? "scrypt$32768$8$1$ZHVtbXlzYWx0ZHVtbXlzYWx0ZA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const matches = password.length <= 256 && await verifyPassword(password, hash);
  if (!user || !user.enabled || !matches) {
    const rows = await database.sql`
      INSERT INTO portal_login_limits (username_hash, failed_count, window_started_at, locked_until)
      VALUES (${key}, 1, now(), NULL)
      ON CONFLICT (username_hash) DO UPDATE SET
        failed_count = CASE WHEN portal_login_limits.window_started_at < now() - interval '15 minutes' THEN 1 ELSE portal_login_limits.failed_count + 1 END,
        window_started_at = CASE WHEN portal_login_limits.window_started_at < now() - interval '15 minutes' THEN now() ELSE portal_login_limits.window_started_at END,
        locked_until = CASE
          WHEN CASE WHEN portal_login_limits.window_started_at < now() - interval '15 minutes' THEN 1 ELSE portal_login_limits.failed_count + 1 END >= 5
            THEN now() + interval '15 minutes'
          ELSE NULL
        END
      RETURNING failed_count`;
    const failed = Number(rows[0]?.failed_count ?? 1);
    return { ok: false as const, locked: failed >= 5 };
  }
  await database.sql`DELETE FROM portal_login_limits WHERE username_hash = ${key}`;
  const token = randomBytes(32).toString("base64url");
  const [session] = await database.sql.begin(async (transaction) => {
    const created = await transaction`INSERT INTO portal_auth_sessions (token_hash, user_id, expires_at) VALUES (${tokenHash(token)}, ${user.id}, now() + interval '8 hours') RETURNING id`;
    await transaction`UPDATE users SET last_login_at = now() WHERE id = ${user.id}`;
    return created;
  });
  return { ok: true as const, cookie: sessionCookie(token, secure), user: { id: String(user.id), sessionId: String(session!.id), username: user.username, displayName: user.username, authSource: "local" as const, roles: user.role_keys, mustChange: user.must_change, isGlobalAdmin: user.is_global_admin, permissions: permissionsFor(user) } };
}

export async function authenticateExternalIdentity(
  database: PortalDatabase,
  identity: { issuer: string; subject: string; preferredUsername?: unknown; displayName?: unknown; groups?: unknown },
  secure: boolean,
) {
  if (typeof identity.issuer !== "string" || typeof identity.subject !== "string") return { ok: false as const, reason: "invalid_identity" as const };
  let issuerUrl: URL;
  try { issuerUrl = new URL(identity.issuer); }
  catch { return { ok: false as const, reason: "invalid_identity" as const }; }
  if (issuerUrl.protocol !== "https:" || issuerUrl.username || issuerUrl.password || issuerUrl.search || issuerUrl.hash || !identity.subject.trim() || identity.subject.length > 512) {
    return { ok: false as const, reason: "invalid_identity" as const };
  }
  if (identity.groups !== undefined && (!Array.isArray(identity.groups) || identity.groups.length > 100 || identity.groups.some((group) => typeof group !== "string" || !group.trim() || group.length > 128 || /[\u0000-\u001f\u007f]/.test(group)))) {
    return { ok: false as const, reason: "invalid_identity" as const };
  }
  const externalGroups = [...new Set((identity.groups as string[] | undefined) ?? [])];
  const claimText = (value: unknown) => typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 128)
    : "";
  const preferredUsername = claimText(identity.preferredUsername);
  const displayName = claimText(identity.displayName);
  const username = `oidc-${createHash("sha256").update(`${issuerUrl.href}\0${identity.subject}`).digest("hex").slice(0, 59)}`;
  const token = randomBytes(32).toString("base64url");
  const passwordHash = await hashPassword(randomBytes(48).toString("base64url"));
  const outcome = await database.sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(hashtext(${`hanix-portal-oidc:${issuerUrl.href}:${identity.subject}`}))`;
    let [linked] = await transaction`
      SELECT i.id AS identity_id, i.user_id, u.enabled
      FROM portal_external_identities i JOIN users u ON u.id = i.user_id
      WHERE i.issuer = ${issuerUrl.href} AND i.subject = ${identity.subject}
      FOR UPDATE OF i, u`;
    if (!linked) {
      const [created] = await transaction`
        INSERT INTO users (username, password_hash, role, enabled, must_change, is_global_admin)
        VALUES (${username}, ${passwordHash}, 'viewer', true, false, false)
        ON CONFLICT (username) DO NOTHING
        RETURNING id, enabled`;
      if (!created) return { ok: false as const, reason: "username_conflict" as const };
      const [viewer] = await transaction`SELECT id FROM portal_roles WHERE role_key = 'viewer'`;
      if (!viewer) throw new Error("Portal Viewer role is unavailable.");
      await transaction`INSERT INTO portal_user_roles (user_id, role_id) VALUES (${created.id}, ${viewer.id})`;
      const [createdIdentity] = await transaction`
        INSERT INTO portal_external_identities (issuer, subject, user_id, preferred_username, display_name)
        VALUES (${issuerUrl.href}, ${identity.subject}, ${created.id}, ${preferredUsername}, ${displayName})
        RETURNING id AS identity_id, user_id, true AS enabled`;
      linked = createdIdentity;
    } else {
      await transaction`
        UPDATE portal_external_identities
        SET preferred_username = ${preferredUsername}, display_name = ${displayName}, updated_at = now()
        WHERE id = ${linked.identity_id}`;
    }
    if (!linked.enabled) return { ok: false as const, reason: "disabled" as const };
    await transaction`DELETE FROM portal_external_group_memberships WHERE identity_id = ${linked.identity_id}`;
    if (externalGroups.length) await transaction`
      INSERT INTO portal_external_group_memberships (identity_id, group_id, external_group)
      SELECT ${linked.identity_id}, m.group_id, m.external_group
      FROM portal_external_group_mappings m
      WHERE m.issuer = ${issuerUrl.href} AND m.external_group = ANY(${externalGroups})
      ON CONFLICT (identity_id, group_id) DO UPDATE SET external_group = EXCLUDED.external_group`;
    await transaction`
      INSERT INTO portal_auth_sessions (token_hash, user_id, expires_at, external_identity_id)
      VALUES (${tokenHash(token)}, ${linked.user_id}, now() + interval '8 hours', ${linked.identity_id})`;
    await transaction`UPDATE users SET last_login_at = now() WHERE id = ${linked.user_id}`;
    return { ok: true as const, userId: String(linked.user_id) };
  });
  if (!outcome.ok) return outcome;
  const user = await currentUser(database, new Request("https://portal.invalid/", {
    headers: { cookie: sessionCookie(token, secure).split(";")[0]! },
  }));
  if (!user || user.id !== outcome.userId) throw new Error("Portal federated session could not be established.");
  return { ok: true as const, cookie: sessionCookie(token, secure), user };
}

export async function logout(database: PortalDatabase, request: Request, secure: boolean) {
  const token = cookieValue(request);
  if (token) await database.sql`UPDATE portal_auth_sessions SET revoked_at = now() WHERE token_hash = ${tokenHash(token)} AND revoked_at IS NULL`;
  return clearSessionCookie(secure);
}

export async function bootstrapAdministrator(database: PortalDatabase, password: string) {
  if (password.length < passwordMinimum || password.length > 256) throw new Error("Portal bootstrap password does not meet the password policy.");
  const passwordHash = await hashPassword(password);
  return database.sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(hashtext(${globalAdminStateLock}))`;
    const activeAdmins = await transaction`SELECT id FROM users WHERE is_global_admin = true AND enabled = true LIMIT 1`;
    if (activeAdmins.length > 0) return false;

    const existingAdmin = await transaction`SELECT id FROM users WHERE username = 'admin' FOR UPDATE`;
    if (existingAdmin.length > 0) {
      const id = existingAdmin[0]!.id;
      await transaction`UPDATE users SET password_hash = ${passwordHash}, role = 'administrator', enabled = true, must_change = true, is_global_admin = true, updated_at = now() WHERE id = ${id}`;
      await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id = ${id} AND revoked_at IS NULL`;
      await transaction`DELETE FROM portal_login_limits WHERE username_hash = ${tokenHash('admin')}`;
      return true;
    }

    const created = await transaction`INSERT INTO users (username, password_hash, role, enabled, must_change, is_global_admin) VALUES ('admin', ${passwordHash}, 'administrator', true, true, true) ON CONFLICT (username) DO NOTHING RETURNING id`;
    return created.length === 1;
  });
}

export async function updateLocalUserAccess(
  database: PortalDatabase,
  targetUserId: string,
  changes: { enabled?: boolean; isGlobalAdmin?: boolean },
) {
  return database.sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(hashtext(${globalAdminStateLock}))`;
    const rows = await transaction`SELECT id, enabled, is_global_admin FROM users WHERE id = ${targetUserId} FOR UPDATE`;
    const current = rows[0] as ({ id: string; enabled: boolean; is_global_admin: boolean } | undefined);
    if (!current) return { ok: false as const, reason: "not_found" as const };
    const nextEnabled = changes.enabled ?? current.enabled;
    const nextGlobalAdmin = changes.isGlobalAdmin ?? current.is_global_admin;

    if (current.enabled && current.is_global_admin && (!nextEnabled || !nextGlobalAdmin)) {
      const otherAdmins = await transaction`SELECT id FROM users WHERE id <> ${targetUserId} AND is_global_admin = true AND enabled = true LIMIT 1`;
      if (otherAdmins.length === 0) return { ok: false as const, reason: "last_global_admin" as const };
    }

    await transaction`UPDATE users SET enabled = ${nextEnabled}, is_global_admin = ${nextGlobalAdmin}, updated_at = now() WHERE id = ${targetUserId}`;
    if (!nextEnabled || (current.is_global_admin && !nextGlobalAdmin)) {
      await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id = ${targetUserId} AND revoked_at IS NULL`;
    }
    return { ok: true as const };
  });
}

export async function deleteLocalUser(database: PortalDatabase, targetUserId: string) {
  return database.sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(hashtext(${globalAdminStateLock}))`;
    const rows = await transaction`SELECT id, enabled, is_global_admin FROM users WHERE id = ${targetUserId} FOR UPDATE`;
    const current = rows[0] as ({ id: string; enabled: boolean; is_global_admin: boolean } | undefined);
    if (!current) return { ok: false as const, reason: "not_found" as const };
    if (current.enabled && current.is_global_admin) {
      const otherAdmins = await transaction`SELECT id FROM users WHERE id <> ${targetUserId} AND is_global_admin = true AND enabled = true LIMIT 1`;
      if (otherAdmins.length === 0) return { ok: false as const, reason: "last_global_admin" as const };
    }
    await transaction`DELETE FROM users WHERE id = ${targetUserId}`;
    return { ok: true as const };
  });
}

export type LocalUserRole = "operator" | "viewer";

export interface LocalUserRecord {
  id: string;
  username: string;
  displayName: string;
  identityUsername: string | null;
  role: string;
  roles: string[];
  enabled: boolean;
  mustChange: boolean;
  isGlobalAdmin: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  authSource: "local" | "authentik";
  identityIssuers: string[];
}

function mapLocalUser(row: Record<string, unknown>): LocalUserRecord {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name || row.username),
    identityUsername: row.identity_username ? String(row.identity_username) : null,
    role: String(row.role),
    roles: Array.isArray(row.role_keys) ? row.role_keys.map(String) : [],
    enabled: Boolean(row.enabled),
    mustChange: Boolean(row.must_change),
    isGlobalAdmin: Boolean(row.is_global_admin),
    createdAt: new Date(String(row.created_at)).toISOString(),
    lastLoginAt: row.last_login_at ? new Date(String(row.last_login_at)).toISOString() : null,
    authSource: row.auth_source === "authentik" ? "authentik" : "local",
    identityIssuers: Array.isArray(row.identity_issuers) ? row.identity_issuers.map(String) : [],
  };
}

export async function listLocalUsers(database: PortalDatabase) {
  const rows = await database.sql`
    SELECT u.id, u.username, u.role, u.enabled, u.must_change, u.is_global_admin, u.created_at, u.last_login_at,
      COALESCE((SELECT NULLIF(i.display_name, '') FROM portal_external_identities i WHERE i.user_id = u.id ORDER BY i.issuer LIMIT 1), u.username) AS display_name,
      (SELECT NULLIF(i.preferred_username, '') FROM portal_external_identities i WHERE i.user_id = u.id ORDER BY i.issuer LIMIT 1) AS identity_username,
      CASE WHEN EXISTS (SELECT 1 FROM portal_external_identities i WHERE i.user_id = u.id) THEN 'authentik' ELSE 'local' END AS auth_source,
      ARRAY(SELECT i.issuer FROM portal_external_identities i WHERE i.user_id = u.id ORDER BY i.issuer) AS identity_issuers,
      ARRAY(SELECT DISTINCT assigned.role_key FROM (
        SELECT r.role_key FROM portal_user_roles ur JOIN portal_roles r ON r.id = ur.role_id WHERE ur.user_id = u.id
        UNION
        SELECT r.role_key FROM portal_group_memberships gm JOIN portal_group_roles gr ON gr.group_id = gm.group_id JOIN portal_roles r ON r.id = gr.role_id WHERE gm.user_id = u.id
      UNION
      SELECT r.role_key FROM portal_external_identities i JOIN portal_external_group_memberships egm ON egm.identity_id = i.id JOIN portal_group_roles gr ON gr.group_id = egm.group_id JOIN portal_roles r ON r.id = gr.role_id WHERE i.user_id = u.id
      ) assigned ORDER BY assigned.role_key) AS role_keys
    FROM users u ORDER BY lower(u.username), u.id`;
  return rows.map((row) => mapLocalUser(row as Record<string, unknown>));
}

export async function createLocalUser(database: PortalDatabase, usernameInput: string, password: string, role: LocalUserRole) {
  const username = normalizeUsername(usernameInput);
  if (!validUsername(username) || username === "admin") return { ok: false as const, reason: "invalid_username" as const };
  if (role !== "operator" && role !== "viewer") return { ok: false as const, reason: "invalid_role" as const };
  if (password.length < passwordMinimum || password.length > 256) return { ok: false as const, reason: "invalid_password" as const };
  const passwordHash = await hashPassword(password);
  return database.sql.begin(async (transaction) => {
    const rows = await transaction`
      INSERT INTO users (username, password_hash, role, enabled, must_change, is_global_admin)
      VALUES (${username}, ${passwordHash}, ${role}, true, true, false)
      ON CONFLICT (username) DO NOTHING
      RETURNING id, username, role, enabled, must_change, is_global_admin, created_at, last_login_at`;
    if (rows.length === 0) return { ok: false as const, reason: "username_taken" as const };
    const user = rows[0]!;
    const roleRows = await transaction`SELECT id FROM portal_roles WHERE role_key = ${role}`;
    if (roleRows.length !== 1) throw new Error("The selected built-in role is unavailable.");
    await transaction`INSERT INTO portal_user_roles (user_id, role_id) VALUES (${user.id}, ${roleRows[0]!.id})`;
    return { ok: true as const, user: mapLocalUser({ ...user, role_keys: [role] } as Record<string, unknown>) };
  });
}

export async function updateLocalUser(
  database: PortalDatabase,
  targetUserId: string,
  changes: { username?: string; role?: LocalUserRole; enabled?: boolean },
) {
  const username = changes.username === undefined ? undefined : normalizeUsername(changes.username);
  if (username !== undefined && !validUsername(username)) return { ok: false as const, reason: "invalid_username" as const };
  if (changes.role !== undefined && changes.role !== "operator" && changes.role !== "viewer") return { ok: false as const, reason: "invalid_role" as const };

  try {
    return await database.sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(hashtext(${globalAdminStateLock}))`;
    const rows = await transaction`SELECT id, username, role, enabled, must_change, is_global_admin, created_at, last_login_at FROM users WHERE id = ${targetUserId} FOR UPDATE`;
    const current = rows[0] as (Record<string, unknown> & { username: string; role: string; enabled: boolean; is_global_admin: boolean } | undefined);
    if (!current) return { ok: false as const, reason: "not_found" as const };
    if (current.is_global_admin && changes.role !== undefined) return { ok: false as const, reason: "protected_global_admin" as const };

    const nextEnabled = changes.enabled ?? current.enabled;
    if (current.enabled && current.is_global_admin && !nextEnabled) {
      const otherAdmins = await transaction`SELECT id FROM users WHERE id <> ${targetUserId} AND is_global_admin = true AND enabled = true LIMIT 1`;
      if (otherAdmins.length === 0) return { ok: false as const, reason: "last_global_admin" as const };
    }

    const nextUsername = username ?? current.username;
    const nextRole = changes.role ?? current.role;
    if (nextUsername === "admin" && !current.is_global_admin) return { ok: false as const, reason: "reserved_username" as const };
    if (nextUsername !== current.username) {
      const existing = await transaction`SELECT id FROM users WHERE username = ${nextUsername} AND id <> ${targetUserId} LIMIT 1`;
      if (existing.length > 0) return { ok: false as const, reason: "username_taken" as const };
    }
    if (changes.role !== undefined) {
      const roleRows = await transaction`SELECT id FROM portal_roles WHERE role_key = ${nextRole}`;
      if (roleRows.length !== 1) return { ok: false as const, reason: "invalid_role" as const };
      await transaction`DELETE FROM portal_user_roles WHERE user_id = ${targetUserId}`;
      await transaction`INSERT INTO portal_user_roles (user_id, role_id) VALUES (${targetUserId}, ${roleRows[0]!.id})`;
    }
    const updated = await transaction`UPDATE users SET username = ${nextUsername}, role = ${nextRole}, enabled = ${nextEnabled}, updated_at = now() WHERE id = ${targetUserId} RETURNING id, username, role, enabled, must_change, is_global_admin, created_at, last_login_at`;
    if (nextUsername !== current.username) await transaction`DELETE FROM portal_login_limits WHERE username_hash = ${tokenHash(current.username)}`;
    if (!nextEnabled || nextRole !== current.role || nextUsername !== current.username) {
      await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id = ${targetUserId} AND revoked_at IS NULL`;
    }
      return { ok: true as const, user: mapLocalUser({ ...updated[0], role_keys: [nextRole] } as Record<string, unknown>) };
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return { ok: false as const, reason: "username_taken" as const };
    }
    throw error;
  }
}

export async function listLocalUserSessions(database: PortalDatabase, userId: string, currentSessionId: string) {
  const rows = await database.sql`SELECT id, created_at, expires_at, revoked_at, CASE WHEN external_identity_id IS NULL THEN 'local' ELSE 'authentik' END AS auth_source FROM portal_auth_sessions WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 100`;
  return rows.map((row) => ({
    id: String(row.id),
    createdAt: new Date(String(row.created_at)).toISOString(),
    expiresAt: new Date(String(row.expires_at)).toISOString(),
    revokedAt: row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null,
    current: String(row.id) === currentSessionId,
    authSource: String(row.auth_source) as "local" | "authentik",
  }));
}

export async function revokeLocalUserSession(database: PortalDatabase, userId: string, sessionId: string) {
  const rows = await database.sql`UPDATE portal_auth_sessions SET revoked_at = now() WHERE id = ${sessionId} AND user_id = ${userId} AND revoked_at IS NULL RETURNING id`;
  return rows.length === 1;
}

export interface PortalRoleRecord { id: string; key: string; name: string; isSystem: boolean; permissions: { key: string; resourceId: string | null }[] }
export interface PortalGroupRecord { id: string; slug: string; name: string; description: string; memberCount: number; members: string[]; roles: string[] }

export async function listPortalRoles(database: PortalDatabase) {
  const rows = await database.sql`SELECT id, role_key, display_name, is_system,
    COALESCE((SELECT json_agg(json_build_object('key', rp.permission_key, 'resourceId', NULLIF(rp.resource_id, '')) ORDER BY rp.permission_key, rp.resource_id) FROM portal_role_permissions rp WHERE rp.role_id = r.id), '[]'::json) AS permissions
    FROM portal_roles r ORDER BY display_name, role_key`;
  return rows.map((row) => ({ id: String(row.id), key: String(row.role_key), name: String(row.display_name), isSystem: Boolean(row.is_system), permissions: Array.isArray(row.permissions) ? row.permissions as { key: string; resourceId: string | null }[] : [] } satisfies PortalRoleRecord));
}

export async function listPortalPermissions(database: PortalDatabase) {
  const rows = await database.sql`SELECT permission_key, resource_type, action, description FROM portal_permissions ORDER BY resource_type, action, permission_key`;
  return rows.map((row) => ({ key: String(row.permission_key), resourceType: String(row.resource_type), action: String(row.action), description: String(row.description) }));
}

export async function createPortalRole(database: PortalDatabase, keyInput: string, nameInput: string) {
  const key = keyInput.trim().toLowerCase();
  const name = nameInput.trim().replace(/\s+/g, " ");
  if (!/^[a-z][a-z0-9._-]{1,63}$/.test(key) || name.length < 2 || name.length > 80) return { ok: false as const, reason: "invalid_role" as const };
  const rows = await database.sql`INSERT INTO portal_roles (role_key, display_name, is_system) VALUES (${key}, ${name}, false) ON CONFLICT DO NOTHING RETURNING id`;
  return rows.length ? { ok: true as const, id: String(rows[0]!.id), key, name } : { ok: false as const, reason: "role_exists" as const };
}

export async function updatePortalRole(database: PortalDatabase, roleId: string, nameInput: string) {
  const name = nameInput.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 80) return { ok: false as const, reason: "invalid_role" as const };
  const rows = await database.sql`UPDATE portal_roles SET display_name = ${name}, updated_at = now() WHERE id = ${roleId} AND is_system = false RETURNING id`;
  return rows.length ? { ok: true as const } : { ok: false as const, reason: "not_found_or_system" as const };
}

export async function setPortalRolePermissions(database: PortalDatabase, roleId: string, grants: { key: string; resourceId?: string }[]) {
  if (grants.length > 200 || grants.some((grant) => !/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(grant.key) || (grant.resourceId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(grant.resourceId)))) return { ok: false as const, reason: "invalid_grants" as const };
  const unique = [...new Map(grants.map((grant) => [`${grant.key}\u0000${grant.resourceId ?? ""}`, grant])).values()];
  return database.sql.begin(async (transaction) => {
    const roles = await transaction`SELECT id FROM portal_roles WHERE id = ${roleId} AND is_system = false FOR UPDATE`;
    if (roles.length === 0) return { ok: false as const, reason: "not_found_or_system" as const };
    const keys = [...new Set(unique.map((grant) => grant.key))];
    const permissions = keys.length ? await transaction`SELECT permission_key FROM portal_permissions WHERE permission_key = ANY(${keys})` : [];
    if (permissions.length !== keys.length) return { ok: false as const, reason: "unknown_permission" as const };
    await transaction`DELETE FROM portal_role_permissions WHERE role_id = ${roleId}`;
    for (const grant of unique) await transaction`INSERT INTO portal_role_permissions (role_id, permission_key, resource_id) VALUES (${roleId}, ${grant.key}, ${grant.resourceId ?? ""})`;
    await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id IN (SELECT ur.user_id FROM portal_user_roles ur WHERE ur.role_id = ${roleId} UNION SELECT gm.user_id FROM portal_group_roles gr JOIN portal_group_memberships gm ON gm.group_id = gr.group_id WHERE gr.role_id = ${roleId}) AND revoked_at IS NULL`;
    return { ok: true as const };
  });
}

export async function effectivePermissionSources(database: PortalDatabase, userId: string) {
  const rows = await database.sql`
    SELECT rp.permission_key, NULLIF(rp.resource_id, '') AS resource_id, r.role_key, r.display_name AS role_name,
      CASE WHEN direct.user_id IS NOT NULL THEN 'user' WHEN egm.identity_id IS NOT NULL THEN 'authentik-group' ELSE 'group' END AS assignment_type,
      g.slug AS group_slug, g.name AS group_name
    FROM portal_role_permissions rp JOIN portal_roles r ON r.id = rp.role_id
    LEFT JOIN portal_user_roles direct ON direct.role_id = r.id AND direct.user_id = ${userId}
    LEFT JOIN portal_group_roles gr ON gr.role_id = r.id
    LEFT JOIN portal_group_memberships gm ON gm.group_id = gr.group_id AND gm.user_id = ${userId}
    LEFT JOIN portal_external_identities i ON i.user_id = ${userId}
    LEFT JOIN portal_external_group_memberships egm ON egm.group_id = gr.group_id AND egm.identity_id = i.id
    LEFT JOIN portal_groups g ON g.id = COALESCE(gm.group_id, egm.group_id)
    WHERE direct.user_id = ${userId} OR gm.user_id = ${userId} OR egm.identity_id IS NOT NULL
    ORDER BY rp.permission_key, rp.resource_id, assignment_type, r.role_key, g.slug`;
  return rows.map((row) => ({ permission: String(row.permission_key), resourceId: row.resource_id ? String(row.resource_id) : null, role: { key: String(row.role_key), name: String(row.role_name) }, source: row.assignment_type === "user" ? { type: "user" as const } : row.assignment_type === "authentik-group" ? { type: "authentik-group" as const, slug: String(row.group_slug), name: String(row.group_name) } : { type: "group" as const, slug: String(row.group_slug), name: String(row.group_name) } }));
}

export type ApplicationCapability = "access" | "lifecycle";

export async function canUserAccessApplication(database: PortalDatabase, user: Pick<AuthUser, "id" | "isGlobalAdmin">, applicationId: string, capability: ApplicationCapability = "access") {
  if (user.isGlobalAdmin) return true;
  if (!/^[a-z][a-z0-9-]{1,62}$/.test(applicationId)) return false;
  const rows = await database.sql`SELECT EXISTS (
    SELECT 1 FROM portal_application_grants g
    WHERE g.application_id = ${applicationId} AND g.capability = ${capability}
      AND (g.user_id = ${user.id}
        OR g.group_id IN (SELECT group_id FROM portal_group_memberships WHERE user_id = ${user.id}
          UNION SELECT egm.group_id FROM portal_external_identities i JOIN portal_external_group_memberships egm ON egm.identity_id = i.id WHERE i.user_id = ${user.id})
        OR g.role_id IN (SELECT role_id FROM portal_user_roles WHERE user_id = ${user.id}
          UNION SELECT gr.role_id FROM portal_group_memberships gm JOIN portal_group_roles gr ON gr.group_id = gm.group_id WHERE gm.user_id = ${user.id}
          UNION SELECT gr.role_id FROM portal_external_identities i JOIN portal_external_group_memberships egm ON egm.identity_id = i.id JOIN portal_group_roles gr ON gr.group_id = egm.group_id WHERE i.user_id = ${user.id}))
  ) AS allowed`;
  return Boolean(rows[0]?.allowed);
}

export interface ApplicationGrantInput { type: "user" | "group" | "role"; id: string; capability: ApplicationCapability }

export async function listApplicationGrants(database: PortalDatabase, applicationId: string) {
  const rows = await database.sql`SELECT application_id, capability,
    CASE WHEN user_id IS NOT NULL THEN 'user' WHEN group_id IS NOT NULL THEN 'group' ELSE 'role' END AS principal_type,
    COALESCE(user_id, group_id, role_id)::text AS principal_id,
    COALESCE(u.username, g.name, r.display_name) AS principal_name
    FROM portal_application_grants ag
    LEFT JOIN users u ON u.id = ag.user_id LEFT JOIN portal_groups g ON g.id = ag.group_id LEFT JOIN portal_roles r ON r.id = ag.role_id
    WHERE application_id = ${applicationId} ORDER BY capability, principal_type, principal_name`;
  return rows.map((row) => ({ applicationId: String(row.application_id), capability: String(row.capability) as ApplicationCapability, principal: { type: String(row.principal_type) as ApplicationGrantInput["type"], id: String(row.principal_id), name: String(row.principal_name) } }));
}

export async function replaceApplicationGrants(database: PortalDatabase, applicationId: string, grants: ApplicationGrantInput[], grantedBy: string) {
  if (!/^[a-z][a-z0-9-]{1,62}$/.test(applicationId) || grants.length > 500 || grants.some((grant) => !["user", "group", "role"].includes(grant.type) || !/^[1-9][0-9]{0,17}$/.test(grant.id) || !["access", "lifecycle"].includes(grant.capability))) return { ok: false as const, reason: "invalid_grants" as const };
  const unique = [...new Map(grants.map((grant) => [`${grant.type}:${grant.id}:${grant.capability}`, grant])).values()];
  return database.sql.begin(async (transaction) => {
    for (const grant of unique) {
      const table = grant.type === "user" ? "users" : grant.type === "group" ? "portal_groups" : "portal_roles";
      const rows = await transaction.unsafe(`SELECT id FROM ${table} WHERE id = $1`, [grant.id]);
      if (rows.length !== 1) return { ok: false as const, reason: "principal_not_found" as const };
    }
    await transaction`DELETE FROM portal_application_grants WHERE application_id = ${applicationId}`;
    for (const grant of unique) {
      if (grant.type === "user") await transaction`INSERT INTO portal_application_grants (application_id, user_id, capability, granted_by) VALUES (${applicationId}, ${grant.id}, ${grant.capability}, ${grantedBy})`;
      else if (grant.type === "group") await transaction`INSERT INTO portal_application_grants (application_id, group_id, capability, granted_by) VALUES (${applicationId}, ${grant.id}, ${grant.capability}, ${grantedBy})`;
      else await transaction`INSERT INTO portal_application_grants (application_id, role_id, capability, granted_by) VALUES (${applicationId}, ${grant.id}, ${grant.capability}, ${grantedBy})`;
    }
    return { ok: true as const };
  });
}

export async function listPortalGroups(database: PortalDatabase) {
  const rows = await database.sql`
    SELECT g.id, g.slug, g.name, g.description,
      (SELECT count(DISTINCT members.user_id)::int FROM (
        SELECT gm.user_id FROM portal_group_memberships gm WHERE gm.group_id = g.id
        UNION SELECT i.user_id FROM portal_external_group_memberships egm JOIN portal_external_identities i ON i.id = egm.identity_id WHERE egm.group_id = g.id
      ) members) AS member_count,
      ARRAY(SELECT members.user_id::text FROM (
        SELECT gm.user_id FROM portal_group_memberships gm WHERE gm.group_id = g.id
        UNION SELECT i.user_id FROM portal_external_group_memberships egm JOIN portal_external_identities i ON i.id = egm.identity_id WHERE egm.group_id = g.id
      ) members ORDER BY members.user_id) AS member_ids,
      ARRAY(SELECT r.role_key FROM portal_group_roles gr JOIN portal_roles r ON r.id = gr.role_id WHERE gr.group_id = g.id ORDER BY r.role_key) AS role_keys
    FROM portal_groups g ORDER BY lower(g.name), g.id`;
  return rows.map((row) => ({
    id: String(row.id), slug: String(row.slug), name: String(row.name), description: String(row.description),
    memberCount: Number(row.member_count), members: Array.isArray(row.member_ids) ? row.member_ids.map(String) : [], roles: Array.isArray(row.role_keys) ? row.role_keys.map(String) : [],
  } satisfies PortalGroupRecord));
}

export async function listExternalGroupMappings(database: PortalDatabase, issuer: string) {
  const rows = await database.sql`SELECT m.id, m.external_group, m.group_id, g.slug, g.name
    FROM portal_external_group_mappings m JOIN portal_groups g ON g.id = m.group_id
    WHERE m.issuer = ${issuer} ORDER BY m.external_group`;
  return rows.map((row) => ({ id: String(row.id), externalGroup: String(row.external_group), groupId: String(row.group_id), groupSlug: String(row.slug), groupName: String(row.name) }));
}

export async function createExternalGroupMapping(database: PortalDatabase, issuer: string, externalGroup: string, groupId: string) {
  if (!/^https:\/\/[^\s/]+(?:\/[^\s]*)?$/.test(issuer) || !/^[1-9][0-9]{0,17}$/.test(groupId) || typeof externalGroup !== "string" || !externalGroup.trim() || externalGroup.length > 128 || /[\u0000-\u001f\u007f]/.test(externalGroup)) return { ok: false as const, reason: "invalid_mapping" as const };
  return database.sql.begin(async (transaction) => {
    const [group] = await transaction`SELECT id FROM portal_groups WHERE id = ${groupId}`;
    if (!group) return { ok: false as const, reason: "group_not_found" as const };
    const rows = await transaction`INSERT INTO portal_external_group_mappings (issuer, external_group, group_id)
      VALUES (${issuer}, ${externalGroup}, ${groupId}) ON CONFLICT DO NOTHING RETURNING id`;
    return rows.length === 1 ? { ok: true as const, id: String(rows[0]!.id) } : { ok: false as const, reason: "mapping_exists" as const };
  });
}

export async function deleteExternalGroupMapping(database: PortalDatabase, issuer: string, mappingId: string) {
  if (!/^[1-9][0-9]{0,17}$/.test(mappingId)) return false;
  return database.sql.begin(async (transaction) => {
    const [mapping] = await transaction`SELECT id, external_group FROM portal_external_group_mappings WHERE id = ${mappingId} AND issuer = ${issuer} FOR UPDATE`;
    if (!mapping) return false;
    await transaction`DELETE FROM portal_external_group_memberships egm USING portal_external_identities i
      WHERE egm.identity_id = i.id AND i.issuer = ${issuer} AND egm.external_group = ${mapping.external_group}`;
    await transaction`DELETE FROM portal_external_group_mappings WHERE id = ${mappingId}`;
    return true;
  });
}

function groupNameAndSlug(value: string) {
  const name = value.trim().replace(/\s+/g, " ");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return name.length >= 2 && name.length <= 80 && /^[a-z][a-z0-9-]{1,62}$/.test(slug) ? { name, slug } : null;
}

export async function createPortalGroup(database: PortalDatabase, nameInput: string, descriptionInput = "") {
  const values = groupNameAndSlug(nameInput);
  const description = descriptionInput.trim();
  if (!values || description.length > 500) return { ok: false as const, reason: "invalid_group" as const };
  const rows = await database.sql`INSERT INTO portal_groups (slug, name, description) VALUES (${values.slug}, ${values.name}, ${description}) ON CONFLICT DO NOTHING RETURNING id, slug, name, description`;
  if (rows.length === 0) return { ok: false as const, reason: "group_exists" as const };
  return { ok: true as const, group: { id: String(rows[0]!.id), slug: String(rows[0]!.slug), name: String(rows[0]!.name), description: String(rows[0]!.description), memberCount: 0, members: [], roles: [] } satisfies PortalGroupRecord };
}

export async function updatePortalGroup(database: PortalDatabase, groupId: string, nameInput: string, descriptionInput = "") {
  const values = groupNameAndSlug(nameInput);
  const description = descriptionInput.trim();
  if (!values || description.length > 500) return { ok: false as const, reason: "invalid_group" as const };
  try {
    const rows = await database.sql`UPDATE portal_groups SET slug = ${values.slug}, name = ${values.name}, description = ${description}, updated_at = now() WHERE id = ${groupId} RETURNING id`;
    return rows.length === 1 ? { ok: true as const } : { ok: false as const, reason: "not_found" as const };
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") return { ok: false as const, reason: "group_exists" as const };
    throw error;
  }
}

export async function setPortalGroupMembership(database: PortalDatabase, groupId: string, userId: string, member: boolean) {
  return database.sql.begin(async (transaction) => {
    const group = await transaction`SELECT id FROM portal_groups WHERE id = ${groupId}`;
    const user = await transaction`SELECT id FROM users WHERE id = ${userId}`;
    if (!group.length || !user.length) return { ok: false as const, reason: "not_found" as const };
    if (member) await transaction`INSERT INTO portal_group_memberships (group_id, user_id) VALUES (${groupId}, ${userId}) ON CONFLICT DO NOTHING`;
    else await transaction`DELETE FROM portal_group_memberships WHERE group_id = ${groupId} AND user_id = ${userId}`;
    return { ok: true as const };
  });
}

async function replaceRoles(transaction: TransactionSql, roleTable: "portal_user_roles" | "portal_group_roles", targetColumn: "user_id" | "group_id", targetId: string, roleKeys: string[]) {
  const uniqueKeys = [...new Set(roleKeys)];
  if (uniqueKeys.length > 50 || uniqueKeys.some((key) => !/^[a-z][a-z0-9._-]{1,63}$/.test(key))) return { ok: false as const, reason: "invalid_roles" as const };
  const roles = uniqueKeys.length === 0
    ? []
    : await transaction`SELECT id, role_key FROM portal_roles WHERE role_key = ANY(${uniqueKeys})`;
  if (roles.length !== uniqueKeys.length) return { ok: false as const, reason: "unknown_role" as const };
  await transaction.unsafe(`DELETE FROM ${roleTable} WHERE ${targetColumn} = $1`, [targetId]);
  for (const role of roles) {
    await transaction.unsafe(`INSERT INTO ${roleTable} (${targetColumn}, role_id) VALUES ($1, $2)`, [targetId, role.id]);
  }
  return { ok: true as const, roles: roles.map((role) => String(role.role_key)) };
}

export async function assignPortalUserRoles(database: PortalDatabase, userId: string, roleKeys: string[]) {
  return database.sql.begin(async (transaction) => {
    await transaction`SELECT pg_advisory_xact_lock(hashtext(${globalAdminStateLock}))`;
    const users = await transaction`SELECT is_global_admin FROM users WHERE id = ${userId} FOR UPDATE`;
    if (users.length === 0) return { ok: false as const, reason: "not_found" as const };
    const result = await replaceRoles(transaction, "portal_user_roles", "user_id", userId, roleKeys);
    if (!result.ok) return result;
    if (!users[0]!.is_global_admin) {
      const legacyRole = result.roles.includes("operator") ? "operator" : "viewer";
      await transaction`UPDATE users SET role = ${legacyRole}, updated_at = now() WHERE id = ${userId}`;
    }
    await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL`;
    return result;
  });
}

export async function assignPortalGroupRoles(database: PortalDatabase, groupId: string, roleKeys: string[]) {
  return database.sql.begin(async (transaction) => {
    const groups = await transaction`SELECT id FROM portal_groups WHERE id = ${groupId} FOR UPDATE`;
    if (groups.length === 0) return { ok: false as const, reason: "not_found" as const };
    const result = await replaceRoles(transaction, "portal_group_roles", "group_id", groupId, roleKeys);
    if (!result.ok) return result;
    await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id IN (
      SELECT user_id FROM portal_group_memberships WHERE group_id = ${groupId}
      UNION SELECT i.user_id FROM portal_external_group_memberships egm JOIN portal_external_identities i ON i.id = egm.identity_id WHERE egm.group_id = ${groupId}
    ) AND revoked_at IS NULL`;
    return result;
  });
}

export async function changePassword(database: PortalDatabase, user: AuthUser, currentPassword: string, nextPassword: string, confirmation: string) {
  if (nextPassword.length < passwordMinimum || nextPassword.length > 256) return { ok: false as const, message: `Choose a password between ${passwordMinimum} and 256 characters.` };
  if (!safeEqualText(nextPassword, confirmation)) return { ok: false as const, message: "The new password entries do not match." };
  const rows = await database.sql`SELECT password_hash FROM users WHERE id = ${user.id} AND enabled = true`;
  const row = rows[0] as ({ password_hash: string } | undefined);
  if (!row || !(await verifyPassword(currentPassword, row.password_hash))) return { ok: false as const, message: "The current password is incorrect." };
  const newHash = await hashPassword(nextPassword);
  await database.sql.begin(async (transaction) => {
    await transaction`UPDATE users SET password_hash = ${newHash}, must_change = false, updated_at = now() WHERE id = ${user.id}`;
    await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id = ${user.id} AND revoked_at IS NULL`;
  });
  return { ok: true as const };
}

export async function issuePasswordReset(database: PortalDatabase, targetUserId: string, issuedBy: string) {
  const token = randomBytes(32).toString("base64url");
  const issued = await database.sql.begin(async (transaction) => {
    await transaction`UPDATE portal_password_reset_tokens SET consumed_at = now() WHERE user_id = ${targetUserId} AND consumed_at IS NULL`;
    return await transaction`INSERT INTO portal_password_reset_tokens (token_hash, user_id, issued_by, expires_at)
      SELECT ${tokenHash(token)}, id, ${issuedBy}, now() + interval '10 minutes' FROM users WHERE id = ${targetUserId} RETURNING token_hash`;
  });
  return issued.length === 1 ? token : null;
}

export async function resetPasswordWithToken(database: PortalDatabase, token: string, nextPassword: string, confirmation: string) {
  if (nextPassword.length < passwordMinimum || nextPassword.length > 256) return { ok: false as const, message: `Choose a password between ${passwordMinimum} and 256 characters.` };
  if (!safeEqualText(nextPassword, confirmation)) return { ok: false as const, message: "The new password entries do not match." };
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return { ok: false as const, message: "This reset link is invalid or expired. Ask an administrator for a new one." };
  const available = await database.sql`SELECT 1 FROM portal_password_reset_tokens WHERE token_hash = ${tokenHash(token)} AND consumed_at IS NULL AND expires_at > now()`;
  if (available.length === 0) return { ok: false as const, message: "This reset link is invalid or expired. Ask an administrator for a new one." };
  const newHash = await hashPassword(nextPassword);
  const result = await database.sql.begin(async (transaction) => {
    const rows = await transaction`UPDATE portal_password_reset_tokens SET consumed_at = now()
      WHERE token_hash = ${tokenHash(token)} AND consumed_at IS NULL AND expires_at > now()
      RETURNING user_id`;
    const row = rows[0] as ({ user_id: string } | undefined);
    if (!row) return false;
    await transaction`UPDATE users SET password_hash = ${newHash}, must_change = true, updated_at = now() WHERE id = ${row.user_id}`;
    await transaction`UPDATE portal_auth_sessions SET revoked_at = now() WHERE user_id = ${row.user_id} AND revoked_at IS NULL`;
    return true;
  });
  return result ? { ok: true as const } : { ok: false as const, message: "This reset link is invalid or expired. Ask an administrator for a new one." };
}

export async function rotateSession(database: PortalDatabase, user: AuthUser, secure: boolean) {
  const token = randomBytes(32).toString("base64url");
  await database.sql`INSERT INTO portal_auth_sessions (token_hash, user_id, expires_at) VALUES (${tokenHash(token)}, ${user.id}, now() + interval '8 hours')`;
  return sessionCookie(token, secure);
}

export function requestIsSecure(request: Request) {
  return new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

export function requestHasSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const configured = process.env.HANIX_PORTAL_PUBLIC_ORIGIN;
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const requestUrl = new URL(request.url);
  const expected = configured
    ? new URL(configured).origin
    : `${forwardedProto ?? requestUrl.protocol.replace(":", "") }://${forwardedHost ?? requestUrl.host}`;
  try { return new URL(origin).origin === expected; }
  catch { return false; }
}
