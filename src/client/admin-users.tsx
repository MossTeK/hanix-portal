import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "./button";

interface LocalUser {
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

interface UserSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  current: boolean;
  authSource: "local" | "authentik";
}

interface EffectiveGrant { permission: string; resourceId: string | null; role: { key: string; name: string }; source: { type: "user" | "group" | "authentik-group"; slug?: string; name?: string } }

interface PortalRole { key: string; name: string; isSystem: boolean }
interface ApiResult<T> { detail?: string; users?: LocalUser[]; user?: LocalUser; sessions?: UserSession[]; grants?: T; token?: string; roles?: PortalRole[]; expiresInSeconds?: number }

async function api<T>(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, credentials: "same-origin", headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const result = await response.json() as ApiResult<T>;
  if (!response.ok) throw new Error(result.detail ?? `Request failed with HTTP ${response.status}.`);
  return result;
}

function dateLabel(value: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function trapModalKeys(event: KeyboardEvent<HTMLElement>, close: () => void) {
  if (event.key === "Escape") { event.preventDefault(); close(); return; }
  if (event.key !== "Tab") return;
  const elements = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]")];
  if (elements.length === 0) return;
  if (event.shiftKey && document.activeElement === elements[0]) { event.preventDefault(); elements.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === elements.at(-1)) { event.preventDefault(); elements[0]?.focus(); }
}

export function AdminUsersPanel() {
  const [users, setUsers] = useState<LocalUser[]>([]);
  const [sessions, setSessions] = useState<{ user: LocalUser; values: UserSession[] } | null>(null);
  const [effective, setEffective] = useState<{ user: LocalUser; grants: EffectiveGrant[] } | null>(null);
  const [roleEditing, setRoleEditing] = useState<LocalUser | null>(null);
  const [roles, setRoles] = useState<PortalRole[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [editing, setEditing] = useState<LocalUser | null>(null);
  const [creating, setCreating] = useState(false);
  const [resetToken, setResetToken] = useState<{ username: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadUsers() {
    setError("");
    try {
      const [userResult, roleResult] = await Promise.all([api<LocalUser[]>("/api/admin/users"), api<PortalRole[]>("/api/admin/roles")]);
      setUsers(userResult.users ?? []); setRoles(roleResult.roles ?? []);
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load local accounts."); }
  }

  useEffect(() => { void loadUsers(); }, []);

  async function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(""); setNotice("");
    try {
      await api<LocalUser>("/api/admin/users", { method: "POST", body: JSON.stringify({ username: form.get("username"), password: form.get("password"), role: form.get("role") }) });
      setCreating(false); setNotice("Local account created. The user must change the initial password at sign in."); await loadUsers();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not create the local account."); }
    finally { setBusy(false); }
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(""); setNotice("");
    const body: Record<string, unknown> = { username: form.get("username"), enabled: form.has("enabled") };
    if (!editing.isGlobalAdmin) body.role = form.get("role");
    try {
      await api<LocalUser>(`/api/admin/users/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setEditing(null); setNotice("Account changes saved; affected sessions were revoked."); await loadUsers();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update the local account."); }
    finally { setBusy(false); }
  }

  async function openSessions(user: LocalUser) {
    setBusy(true); setError("");
    try { setSessions({ user, values: (await api<UserSession[]>(`/api/admin/users/${user.id}/sessions`)).sessions ?? [] }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load sessions."); }
    finally { setBusy(false); }
  }

  async function openEffective(user: LocalUser) {
    setBusy(true); setError("");
    try { setEffective({ user, grants: (await api<EffectiveGrant[]>(`/api/admin/users/${user.id}/effective-permissions`)).grants ?? [] }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load effective permissions."); }
    finally { setBusy(false); }
  }

  async function revokeSession(session: UserSession) {
    if (!sessions) return;
    setBusy(true); setError("");
    try {
      await api(`/api/admin/users/${sessions.user.id}/sessions/${session.id}`, { method: "DELETE" });
      if (session.current) { window.location.reload(); return; }
      await openSessions(sessions.user);
      setNotice("Session revoked.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not revoke the session."); }
    finally { setBusy(false); }
  }

  async function issueReset(user: LocalUser) {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api(`/api/admin/users/${user.id}/password-reset`, { method: "POST", body: "{}" });
      if (!result.token) throw new Error("Portal did not return a reset token.");
      setResetToken({ username: user.username, token: result.token });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not issue a password reset."); }
    finally { setBusy(false); }
  }

  async function saveRoles() {
    if (!roleEditing) return;
    setBusy(true); setError("");
    try {
      await api(`/api/admin/users/${roleEditing.id}/roles`, { method: "PUT", body: JSON.stringify({ roles: selectedRoles }) });
      setRoleEditing(null); setNotice("Role assignments saved; the user's active sessions were revoked."); await loadUsers();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save role assignments."); }
    finally { setBusy(false); }
  }

  return <section className="identity-users" aria-labelledby="local-users-title">
    <header className="identity-users-heading">
      <div><p className="eyebrow">IDENTITY & ACCESS</p><h3 id="local-users-title">Portal accounts</h3><p className="muted-copy">Review local and Authentik identities, effective roles and active sessions.</p></div>
      <Button intent="primary" onClick={() => { setError(""); setCreating(true); }}>Add user</Button>
    </header>
    {error && <p className="admin-message is-error" role="alert">{error}</p>}
    {notice && <p className="admin-message" role="status">{notice}</p>}
    <div className="admin-table-wrap"><table className="admin-table">
      <thead><tr><th scope="col">Username</th><th scope="col">Sign in</th><th scope="col">Effective roles</th><th scope="col">State</th><th scope="col">Last sign in</th><th scope="col">Actions</th></tr></thead>
      <tbody>{users.map((user) => <tr key={user.id}>
        <th scope="row"><strong>{user.displayName || user.username}</strong><small className="identity-issuer">{user.authSource === "authentik" ? `${user.identityUsername || "Authentik identity"} · federated` : user.username}</small>{user.isGlobalAdmin && <span className="user-badge">Global Administrator</span>}{user.mustChange && <span className="user-badge">Password setup required</span>}</th>
        <td><span className={`user-state${user.authSource === "authentik" ? " is-enabled" : ""}`}>{user.authSource === "authentik" ? "Authentik" : "Local"}</span>{user.identityIssuers.map((issuer) => <small className="identity-issuer" key={issuer}>{issuer}</small>)}</td>
        <td>{user.isGlobalAdmin ? "Administrator" : (user.roles?.length ? user.roles.join(", ") : "No roles")}</td>
        <td><span className={`user-state${user.enabled ? " is-enabled" : ""}`}>{user.enabled ? "Enabled" : "Disabled"}</span></td>
        <td>{dateLabel(user.lastLoginAt)}</td>
        <td><div className="user-actions">
          <Button intent="quiet" size="sm" onClick={() => { setError(""); setEditing(user); }}>Edit</Button>
          {!user.isGlobalAdmin && <Button intent="quiet" size="sm" onClick={() => { setError(""); setSelectedRoles(user.roles ?? []); setRoleEditing(user); }}>Roles</Button>}
          <Button intent="quiet" size="sm" disabled={busy} onClick={() => void issueReset(user)}>Reset password</Button>
          <Button intent="quiet" size="sm" disabled={busy} onClick={() => void openSessions(user)}>Sessions</Button>
          <Button intent="quiet" size="sm" disabled={busy} onClick={() => void openEffective(user)}>Effective access</Button>
        </div></td>
      </tr>)}</tbody>
    </table></div>
    {users.length === 0 && !error && <p className="admin-empty" role="status">No local users are available.</p>}

    {creating && <div className="admin-dialog-scrim"><form className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="create-user-title" onKeyDown={(event) => trapModalKeys(event, () => setCreating(false))} onSubmit={(event) => void submitCreate(event)}>
      <h3 id="create-user-title">Create local user</h3>
      <label>Username<input name="username" minLength={3} maxLength={64} autoComplete="username" autoFocus required /></label>
      <label>Initial password<input name="password" type="password" minLength={12} maxLength={256} autoComplete="new-password" required /></label>
      <label>Role<select name="role" defaultValue="viewer"><option value="viewer">Viewer</option><option value="operator">Operator</option></select></label>
      {error && <p className="admin-message is-error" role="alert">{error}</p>}
      <div className="admin-dialog-actions"><Button intent="quiet" type="button" onClick={() => setCreating(false)}>Cancel</Button><Button intent="primary" type="submit" disabled={busy}>{busy ? "Creating…" : "Create user"}</Button></div>
    </form></div>}

    {editing && <div className="admin-dialog-scrim"><form className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-user-title" onKeyDown={(event) => trapModalKeys(event, () => setEditing(null))} onSubmit={(event) => void submitEdit(event)}>
      <h3 id="edit-user-title">Edit {editing.username}</h3>
      <label>Username<input name="username" defaultValue={editing.username} minLength={3} maxLength={64} autoComplete="username" autoFocus required /></label>
      {!editing.isGlobalAdmin && <label>Role<select name="role" defaultValue={editing.role}><option value="viewer">Viewer</option><option value="operator">Operator</option></select></label>}
      <label className="admin-checkbox"><input name="enabled" type="checkbox" defaultChecked={editing.enabled} />Account enabled</label>
      {editing.isGlobalAdmin && <p className="muted-copy">The protected global Administrator role cannot be changed here.</p>}
      {error && <p className="admin-message is-error" role="alert">{error}</p>}
      <div className="admin-dialog-actions"><Button intent="quiet" type="button" onClick={() => setEditing(null)}>Cancel</Button><Button intent="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button></div>
    </form></div>}

    {roleEditing && <div className="admin-dialog-scrim"><section className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="user-roles-title" tabIndex={-1} onKeyDown={(event) => trapModalKeys(event, () => setRoleEditing(null))}>
      <h3 id="user-roles-title">Roles · {roleEditing.username}</h3>
      <p className="muted-copy">Role grants combine with group roles. An empty selection denies role-based permissions.</p>
      <div className="admin-choice-list">{roles.map((role) => <label className="admin-checkbox" key={role.key}><input type="checkbox" checked={selectedRoles.includes(role.key)} onChange={(event) => setSelectedRoles((current) => event.target.checked ? [...new Set([...current, role.key])] : current.filter((key) => key !== role.key))} />{role.name} <span className="muted-copy">{role.key}</span></label>)}</div>
      {error && <p className="admin-message is-error" role="alert">{error}</p>}
      <div className="admin-dialog-actions"><Button intent="quiet" onClick={() => setRoleEditing(null)}>Cancel</Button><Button intent="primary" disabled={busy} onClick={() => void saveRoles()}>{busy ? "Saving…" : "Save roles"}</Button></div>
    </section></div>}

    {sessions && <div className="admin-dialog-scrim"><section className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="sessions-title" tabIndex={-1} onKeyDown={(event) => trapModalKeys(event, () => setSessions(null))}>
      <h3 id="sessions-title">Sessions · {sessions.user.displayName || sessions.user.username}</h3>
      <ul className="session-list">{sessions.values.map((session) => <li key={session.id}>
        <div><strong>{session.current ? "Current administrator session" : `Session ${session.id}`} · {session.authSource === "authentik" ? "Authentik" : "Local"}</strong><span>{session.revokedAt ? `Revoked ${dateLabel(session.revokedAt)}` : `Expires ${dateLabel(session.expiresAt)}`}</span></div>
        {!session.revokedAt && <Button intent="quiet" size="sm" disabled={busy} onClick={() => void revokeSession(session)}>Revoke</Button>}
      </li>)}</ul>
      {sessions.values.length === 0 && <p className="muted-copy">No recorded sessions.</p>}
      <div className="admin-dialog-actions"><Button intent="quiet" onClick={() => setSessions(null)}>Close</Button></div>
    </section></div>}

    {effective && <div className="admin-dialog-scrim"><section className="admin-dialog effective-access-dialog" role="dialog" aria-modal="true" aria-labelledby="effective-access-title" tabIndex={-1} onKeyDown={(event) => trapModalKeys(event, () => setEffective(null))}>
      <h3 id="effective-access-title">Effective access · {effective.user.displayName || effective.user.username}</h3>
      <p className="muted-copy">Current permissions are computed from direct roles and local or synchronized Authentik groups.</p>
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th scope="col">Permission</th><th scope="col">Role</th><th scope="col">Source</th></tr></thead><tbody>{effective.grants.map((grant, index) => <tr key={`${grant.permission}:${grant.resourceId}:${grant.role.key}:${grant.source.type}:${index}`}><th scope="row">{grant.permission}{grant.resourceId && <span className="muted-copy">Resource: {grant.resourceId}</span>}</th><td>{grant.role.name}</td><td>{grant.source.type === "user" ? "Direct user role" : `${grant.source.type === "authentik-group" ? "Authentik group" : "Local group"} · ${grant.source.name ?? grant.source.slug}`}</td></tr>)}</tbody></table></div>
      {!effective.grants.length && <p className="muted-copy">No role-based permissions are currently assigned.</p>}
      <div className="admin-dialog-actions"><Button intent="quiet" onClick={() => setEffective(null)}>Close</Button></div>
    </section></div>}

    {resetToken && <div className="admin-dialog-scrim"><section className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="reset-token-title" tabIndex={-1} onKeyDown={(event) => trapModalKeys(event, () => setResetToken(null))}>
      <h3 id="reset-token-title">Password reset · {resetToken.username}</h3>
      <p className="muted-copy">This single-use reset token expires in ten minutes. Deliver it to the user through a secure channel.</p>
      <code className="reset-token">{resetToken.token}</code>
      <div className="admin-dialog-actions"><Button intent="quiet" onClick={() => setResetToken(null)}>Close</Button><Button intent="primary" onClick={() => void navigator.clipboard.writeText(resetToken.token).then(() => setNotice("Reset token copied."), () => setError("Clipboard access is unavailable."))}>Copy token</Button></div>
    </section></div>}
  </section>;
}
