import { useEffect, useState, type FormEvent } from "react";
import { Button } from "./button";

interface User { id: string; username: string; roles: string[]; enabled: boolean }
interface Group { id: string; slug: string; name: string; description: string; memberCount: number; members: string[]; roles: string[] }
interface Role { id: string; key: string; name: string; isSystem: boolean; permissions: { key: string; resourceId: string | null }[] }
interface Permission { key: string; resourceType: string; action: string; description: string }
interface Grant { type: "user" | "group" | "role"; id: string; capability: "access" | "lifecycle" }
interface ExternalGroupMapping { id: string; externalGroup: string; groupId: string; groupSlug: string; groupName: string }
interface ApiResult { detail?: string; users?: User[]; groups?: Group[]; group?: Group; roles?: Role[]; role?: { id: string }; permissions?: Permission[]; grants?: { principal: { type: Grant["type"]; id: string; name: string }; capability: Grant["capability"] }[]; issuer?: string | null; mappings?: ExternalGroupMapping[] }

async function api(path: string, init?: RequestInit): Promise<ApiResult> {
  const response = await fetch(path, { ...init, credentials: "same-origin", headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const result = await response.json() as ApiResult;
  if (!response.ok) throw new Error(result.detail ?? `Request failed with HTTP ${response.status}.`);
  return result;
}

function Message({ error, notice }: { error: string; notice: string }) {
  return <>{error && <p className="admin-message is-error" role="alert">{error}</p>}{notice && <p className="admin-message" role="status">{notice}</p>}</>;
}

function GroupsPanel() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setError("");
    try {
      const [groupData, userData, roleData] = await Promise.all([api("/api/admin/groups"), api("/api/admin/users"), api("/api/admin/roles")]);
      setGroups(groupData.groups ?? []); setUsers(userData.users ?? []); setRoles(roleData.roles ?? []);
      if (!selected && groupData.groups?.length) setSelected(groupData.groups[0]!.id);
      else if (selected && !groupData.groups?.some((group) => group.id === selected)) setSelected(groupData.groups?.[0]?.id ?? "");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load groups."); }
  }
  useEffect(() => { void load(); }, []);
  const group = groups.find((item) => item.id === selected);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const formElement = event.currentTarget; const form = new FormData(formElement); setBusy(true); setError(""); setNotice("");
    try { const result = await api("/api/admin/groups", { method: "POST", body: JSON.stringify({ name: form.get("name"), description: form.get("description") }) }); setNotice("Group created."); await load(); if (result.group) setSelected(result.group.id); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not create the group."); }
    finally { setBusy(false); }
  }
  async function membership(user: User, member: boolean) {
    if (!group) return; setBusy(true); setError("");
    try { await api(`/api/admin/groups/${group.id}/members/${user.id}`, { method: "PUT", body: JSON.stringify({ member }) }); setNotice(`${user.username} ${member ? "added to" : "removed from"} ${group.name}.`); await load(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update membership."); }
    finally { setBusy(false); }
  }
  async function assignRoles(next: string[]) {
    if (!group) return; setBusy(true); setError("");
    try { await api(`/api/admin/groups/${group.id}/roles`, { method: "PUT", body: JSON.stringify({ roles: next }) }); setNotice("Group roles saved; affected sessions were revoked."); await load(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save group roles."); }
    finally { setBusy(false); }
  }
  return <section className="governance-panel" aria-labelledby="groups-heading">
    <header className="identity-users-heading"><div><p className="eyebrow">IDENTITY & ACCESS</p><h3 id="groups-heading">Groups and membership</h3><p className="muted-copy">Combine users and roles through explicit, revocable group membership.</p></div></header>
    <Message error={error} notice={notice} />
    <form className="governance-create" onSubmit={(event) => void create(event)}><label>Group name<input name="name" minLength={2} maxLength={80} required /></label><label>Description<input name="description" maxLength={500} /></label><Button intent="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Create group"}</Button></form>
    <label className="governance-select">Selected group<select value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">Choose a group</option>{groups.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.memberCount} members</option>)}</select></label>
    {group && <div className="governance-columns"><section><h4>Members</h4><div className="admin-choice-list">{users.map((user) => <label className="admin-checkbox" key={user.id}><input type="checkbox" disabled={busy || !user.enabled} checked={group.members.includes(user.id)} onChange={(event) => void membership(user, event.target.checked)} />{user.username}{!user.enabled && <span className="muted-copy">disabled</span>}</label>)}</div></section><section><h4>Assigned roles</h4><div className="admin-choice-list">{roles.map((role) => <label className="admin-checkbox" key={role.id}><input type="checkbox" disabled={busy} checked={group.roles.includes(role.key)} onChange={(event) => void assignRoles(event.target.checked ? [...group.roles, role.key] : group.roles.filter((key) => key !== role.key))} />{role.name}</label>)}</div></section></div>}
    {!groups.length && !error && <p className="admin-empty">No groups have been created.</p>}
  </section>;
}

function RolesPanel() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [selected, setSelected] = useState("");
  const [grants, setGrants] = useState<{ key: string; resourceId: string }[]>([]);
  const [scope, setScope] = useState<Record<string, string>>({});
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  async function load() {
    setError("");
    try { const result = await api("/api/admin/roles"); setRoles(result.roles ?? []); setPermissions(result.permissions ?? []); if (!selected && result.roles?.length) setSelected(result.roles[0]!.id); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load roles."); }
  }
  useEffect(() => { void load(); }, []);
  const role = roles.find((item) => item.id === selected);
  useEffect(() => { setGrants((role?.permissions ?? []).map((grant) => ({ key: grant.key, resourceId: grant.resourceId ?? "" }))); }, [selected, roles]);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setError("");
    try { const result = await api("/api/admin/roles", { method: "POST", body: JSON.stringify({ key: form.get("key"), name: form.get("name") }) }); setNotice("Custom role created."); await load(); if (result.role && "id" in result.role) setSelected(String(result.role.id)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not create role."); }
    finally { setBusy(false); }
  }
  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!role || role.isSystem) return;
    const form = new FormData(event.currentTarget); setBusy(true); setError("");
    try { await api(`/api/admin/roles/${role.id}`, { method: "PATCH", body: JSON.stringify({ name: form.get("name") }) }); setNotice("Role name updated."); await load(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update role name."); }
    finally { setBusy(false); }
  }
  function toggleGrant(key: string, checked: boolean) {
    setGrants((current) => checked ? [...current.filter((grant) => grant.key !== key), { key, resourceId: scope[key] ?? "" }] : current.filter((grant) => grant.key !== key));
  }
  async function save() {
    if (!role || role.isSystem) return; setBusy(true); setError("");
    try { await api(`/api/admin/roles/${role.id}/permissions`, { method: "PUT", body: JSON.stringify({ grants: grants.map((grant) => ({ key: grant.key, ...(grant.resourceId ? { resourceId: grant.resourceId } : {}) })) }) }); setNotice("Role permissions saved; affected sessions were revoked."); await load(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save role permissions."); }
    finally { setBusy(false); }
  }
  return <section className="governance-panel" aria-labelledby="roles-heading">
    <header className="identity-users-heading"><div><p className="eyebrow">IDENTITY & ACCESS</p><h3 id="roles-heading">Roles and permissions</h3><p className="muted-copy">Define reusable permission sets and optionally scope grants to one resource.</p></div></header>
    <Message error={error} notice={notice} />
    <form className="governance-create" onSubmit={(event) => void create(event)}><label>Role key<input name="key" minLength={2} maxLength={64} pattern="[a-z][a-z0-9._\-]+" required /></label><label>Display name<input name="name" minLength={2} maxLength={80} required /></label><Button intent="primary" type="submit" disabled={busy}>Create role</Button></form>
    <label className="governance-select">Selected role<select value={selected} onChange={(event) => setSelected(event.target.value)}>{roles.map((item) => <option key={item.id} value={item.id}>{item.name}{item.isSystem ? " · system" : ""}</option>)}</select></label>
    {role && <><p className="muted-copy">{role.isSystem ? "Built-in roles are managed by Portal and cannot be edited." : `Role key: ${role.key}`}</p>{!role.isSystem && <form className="governance-create" onSubmit={(event) => void rename(event)}><label>Display name<input name="name" defaultValue={role.name} minLength={2} maxLength={80} required /></label><Button intent="quiet" type="submit" disabled={busy}>Rename role</Button></form>}<div className="admin-table-wrap"><table className="admin-table"><thead><tr><th scope="col">Permission</th><th scope="col">Grant</th><th scope="col">Resource scope (optional)</th></tr></thead><tbody>{permissions.map((permission) => {
      const grant = grants.find((item) => item.key === permission.key);
      return <tr key={permission.key}><th scope="row"><strong>{permission.key}</strong><span className="muted-copy">{permission.description}</span></th><td><label className="admin-checkbox"><input type="checkbox" disabled={busy || role.isSystem} checked={Boolean(grant)} onChange={(event) => toggleGrant(permission.key, event.target.checked)} />Allowed</label></td><td><input aria-label={`${permission.key} resource scope`} disabled={busy || role.isSystem || !grant} value={grant?.resourceId ?? scope[permission.key] ?? ""} onChange={(event) => { const resourceId = event.target.value; setScope((current) => ({ ...current, [permission.key]: resourceId })); setGrants((current) => current.map((item) => item.key === permission.key ? { ...item, resourceId } : item)); }} placeholder="All resources" /></td></tr>;
    })}</tbody></table></div>{!role.isSystem && <div className="admin-dialog-actions"><Button intent="primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save permissions"}</Button></div>}</>}
  </section>;
}

function ApplicationsPanel() {
  const [users, setUsers] = useState<User[]>([]); const [groups, setGroups] = useState<Group[]>([]); const [roles, setRoles] = useState<Role[]>([]);
  const [applicationId, setApplicationId] = useState(""); const [principalType, setPrincipalType] = useState<Grant["type"]>("user"); const [principalId, setPrincipalId] = useState(""); const [capability, setCapability] = useState<Grant["capability"]>("access"); const [grants, setGrants] = useState<Grant[]>([]);
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { void Promise.all([api("/api/admin/users"), api("/api/admin/groups"), api("/api/admin/roles")]).then(([userData, groupData, roleData]) => { setUsers(userData.users ?? []); setGroups(groupData.groups ?? []); setRoles(roleData.roles ?? []); }).catch((failure) => setError(failure instanceof Error ? failure.message : "Could not load grant principals.")); }, []);
  const principals = principalType === "user" ? users.map((item) => ({ id: item.id, name: item.username })) : principalType === "group" ? groups.map((item) => ({ id: item.id, name: item.name })) : roles.map((item) => ({ id: item.id, name: item.name }));
  async function loadGrants() {
    if (!applicationId.trim()) return; setBusy(true); setError("");
    try { const result = await api(`/api/admin/applications/${encodeURIComponent(applicationId.trim())}/grants`); setGrants((result.grants ?? []).map((item) => ({ type: item.principal.type, id: item.principal.id, capability: item.capability }))); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load application grants."); }
    finally { setBusy(false); }
  }
  function addGrant() {
    if (!principalId) return;
    const grant = { type: principalType, id: principalId, capability } as Grant;
    setGrants((current) => current.some((item) => item.type === grant.type && item.id === grant.id && item.capability === grant.capability) ? current : [...current, grant]);
  }
  async function save() {
    setBusy(true); setError("");
    try { await api(`/api/admin/applications/${encodeURIComponent(applicationId.trim())}/grants`, { method: "PUT", body: JSON.stringify({ grants }) }); setNotice("Application grants saved."); await loadGrants(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save application grants."); }
    finally { setBusy(false); }
  }
  function principalName(grant: Grant) {
    if (grant.type === "user") return users.find((item) => item.id === grant.id)?.username ?? grant.id;
    if (grant.type === "group") return groups.find((item) => item.id === grant.id)?.name ?? grant.id;
    return roles.find((item) => item.id === grant.id)?.name ?? grant.id;
  }
  return <section className="governance-panel" aria-labelledby="application-grants-heading">
    <header className="identity-users-heading"><div><p className="eyebrow">APPLICATION ACCESS</p><h3 id="application-grants-heading">Application grants</h3><p className="muted-copy">Grant app access and lifecycle control independently to users, groups, or roles.</p></div></header>
    <Message error={error} notice={notice} />
    <form className="governance-create" onSubmit={(event) => { event.preventDefault(); void loadGrants(); }}><label>Application ID<input value={applicationId} onChange={(event) => setApplicationId(event.target.value)} pattern="[a-z][a-z0-9\-]+" minLength={2} maxLength={63} placeholder="for example, notes" required /></label><Button intent="quiet" type="submit" disabled={busy}>Load grants</Button></form>
    <div className="governance-create"><label>Principal type<select value={principalType} onChange={(event) => { setPrincipalType(event.target.value as Grant["type"]); setPrincipalId(""); }}><option value="user">User</option><option value="group">Group</option><option value="role">Role</option></select></label><label>Principal<select value={principalId} onChange={(event) => setPrincipalId(event.target.value)}><option value="">Choose a principal</option>{principals.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Capability<select value={capability} onChange={(event) => setCapability(event.target.value as Grant["capability"])}><option value="access">Application access</option><option value="lifecycle">Lifecycle authority</option></select></label><Button intent="quiet" type="button" onClick={addGrant}>Add grant</Button></div>
    <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th scope="col">Principal</th><th scope="col">Capability</th><th scope="col">Actions</th></tr></thead><tbody>{grants.map((grant) => <tr key={`${grant.type}:${grant.id}:${grant.capability}`}><th scope="row">{principalName(grant)} <span className="muted-copy">{grant.type}</span></th><td>{grant.capability === "access" ? "Application access" : "Lifecycle authority"}</td><td><Button intent="quiet" size="sm" onClick={() => setGrants((current) => current.filter((item) => item !== grant))}>Remove</Button></td></tr>)}</tbody></table></div>
    <div className="admin-dialog-actions"><Button intent="primary" disabled={busy || !applicationId.trim()} onClick={() => void save()}>{busy ? "Saving…" : "Save grants"}</Button></div>
  </section>;
}

function IdentityProviderPanel() {
  const [issuer, setIssuer] = useState<string | null>(null);
  const [mappings, setMappings] = useState<ExternalGroupMapping[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  async function load() {
    setError("");
    try {
      const [mappingData, groupData] = await Promise.all([api("/api/admin/identity/group-mappings"), api("/api/admin/groups")]);
      setIssuer(mappingData.issuer ?? null); setMappings(mappingData.mappings ?? []); setGroups(groupData.groups ?? []);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load identity provider settings."); }
  }
  useEffect(() => { void load(); }, []);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const formElement = event.currentTarget; const form = new FormData(formElement); setBusy(true); setError(""); setNotice("");
    try {
      await api("/api/admin/identity/group-mappings", { method: "POST", body: JSON.stringify({ externalGroup: form.get("externalGroup"), groupId: form.get("groupId") }) });
      setNotice("Exact group mapping saved. It applies at the next successful Authentik sign in."); formElement.reset(); await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save the group mapping."); }
    finally { setBusy(false); }
  }
  async function remove(mapping: ExternalGroupMapping) {
    setBusy(true); setError(""); setNotice("");
    try { await api(`/api/admin/identity/group-mappings/${mapping.id}`, { method: "DELETE" }); setNotice("Mapping and its synchronized memberships were removed."); await load(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not remove the mapping."); }
    finally { setBusy(false); }
  }
  return <section className="governance-panel" aria-labelledby="identity-provider-heading">
    <header className="identity-users-heading"><div><p className="eyebrow">FEDERATED IDENTITY</p><h3 id="identity-provider-heading">Authentik provider</h3><p className="muted-copy">Local sign in remains independent. Authentik groups receive only the Portal group roles configured below.</p></div></header>
    <Message error={error} notice={notice} />
    {issuer ? <><div className="provider-summary"><span className="user-state is-enabled">OIDC enabled</span><code>{issuer}</code></div>
      <p className="muted-copy">Mappings match verified group claim values exactly. External memberships sync on sign in; removing a mapping removes only memberships managed by Authentik.</p>
      <form className="governance-create" onSubmit={(event) => void create(event)}><label>Exact Authentik group claim<input name="externalGroup" minLength={1} maxLength={128} autoComplete="off" required /></label><label>Portal group<select name="groupId" required defaultValue=""><option value="" disabled>Select a Portal group</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label><Button intent="primary" type="submit" disabled={busy || groups.length === 0}>{busy ? "Saving…" : "Add mapping"}</Button></form>
      <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th scope="col">Authentik group</th><th scope="col">Portal group and roles</th><th scope="col">Actions</th></tr></thead><tbody>{mappings.map((mapping) => <tr key={mapping.id}><th scope="row">{mapping.externalGroup}</th><td>{mapping.groupName} <span className="muted-copy">{mapping.groupSlug}</span></td><td><Button intent="quiet" size="sm" disabled={busy} onClick={() => void remove(mapping)}>Remove</Button></td></tr>)}</tbody></table></div>
      {!mappings.length && <p className="admin-empty">No external groups are mapped. Authentik accounts receive only their local direct roles.</p>}
    </> : <div className="provider-summary"><span className="user-state">OIDC disabled</span><p className="muted-copy">Only local Portal sign in is configured for this installation.</p></div>}
  </section>;
}

const pages = ["Groups", "Roles & permissions", "Application access", "Identity provider"];

export function AdminGovernancePanel() {
  const [page, setPage] = useState(pages[0]!);
  return <div className="admin-governance"><nav className="governance-tabs" aria-label="Identity and access views">{pages.map((item) => <button key={item} type="button" aria-current={page === item ? "page" : undefined} className={`governance-tab${page === item ? " is-active" : ""}`} onClick={() => setPage(item)}>{item}</button>)}</nav>{page === "Groups" ? <GroupsPanel /> : page === "Roles & permissions" ? <RolesPanel /> : page === "Application access" ? <ApplicationsPanel /> : <IdentityProviderPanel />}</div>;
}
