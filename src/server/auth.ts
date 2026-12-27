import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import type { PortalDatabase } from "./db/database";

function scryptAsync(password: string, salt: Buffer, length: number, options: { N: number; r: number; p: number; maxmem: number }) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, length, options, (error, derived) => error ? reject(error) : resolve(derived));
  });
}
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const cookieName = "hanix_portal_session";
const passwordMinimum = 12;

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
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

function permissionsFor(user: { is_global_admin: boolean; role: string }) {
  if (user.is_global_admin) return ["portal.admin", "infrastructure.read", "workspace.read", "application.read", "identity.manage", "settings.manage"];
  if (user.role === "operator") return ["infrastructure.read", "workspace.read", "application.read"];
  return ["workspace.read", "application.read"];
}

async function findUser(database: PortalDatabase, username: string) {
  const rows = await database.sql`SELECT id, username, password_hash, role, enabled, must_change, is_global_admin FROM users WHERE username = ${username} LIMIT 1`;
  return rows[0] as ({ id: string; username: string; password_hash: string; role: string; enabled: boolean; must_change: boolean; is_global_admin: boolean } | undefined);
}

export async function currentUser(database: PortalDatabase, request: Request): Promise<AuthUser | null> {
  const token = cookieValue(request);
  if (!token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;
  const rows = await database.sql`
    SELECT u.id, u.username, u.role, u.must_change, u.is_global_admin
    FROM portal_auth_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${tokenHash(token)} AND s.revoked_at IS NULL AND s.expires_at > now() AND u.enabled = true
    LIMIT 1`;
  const row = rows[0] as ({ id: string; username: string; role: string; must_change: boolean; is_global_admin: boolean } | undefined);
  if (!row) return null;
  return { id: String(row.id), username: row.username, displayName: row.username, mustChange: row.must_change, isGlobalAdmin: row.is_global_admin, permissions: permissionsFor(row) };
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
  await database.sql.begin(async (transaction) => {
    await transaction`INSERT INTO portal_auth_sessions (token_hash, user_id, expires_at) VALUES (${tokenHash(token)}, ${user.id}, now() + interval '8 hours')`;
    await transaction`UPDATE users SET last_login_at = now() WHERE id = ${user.id}`;
  });
  return { ok: true as const, cookie: sessionCookie(token, secure), user: { id: String(user.id), username: user.username, displayName: user.username, mustChange: user.must_change, isGlobalAdmin: user.is_global_admin, permissions: permissionsFor(user) } };
}

export async function logout(database: PortalDatabase, request: Request, secure: boolean) {
  const token = cookieValue(request);
  if (token) await database.sql`UPDATE portal_auth_sessions SET revoked_at = now() WHERE token_hash = ${tokenHash(token)} AND revoked_at IS NULL`;
  return clearSessionCookie(secure);
}

export async function bootstrapAdministrator(database: PortalDatabase, password: string) {
  if (password.length < passwordMinimum || password.length > 256) throw new Error("Portal bootstrap password does not meet the password policy.");
  const existing = await database.sql`SELECT id FROM users WHERE is_global_admin = true LIMIT 1`;
  if (existing.length > 0) return false;
  const username = "admin";
  const existingAdmin = await findUser(database, username);
  if (existingAdmin) return false;
  const rows = await database.sql`INSERT INTO users (username, password_hash, role, enabled, must_change, is_global_admin) VALUES (${username}, ${await hashPassword(password)}, 'administrator', true, true, true) ON CONFLICT (username) DO NOTHING RETURNING id`;
  return rows.length === 1;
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
