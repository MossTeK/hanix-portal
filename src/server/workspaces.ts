import type { PortalDatabase } from "./db/database";

export const workspaceIcons = ["home", "briefcase", "code", "server", "layout", "star", "layers", "book", "folder"] as const;
export type WorkspaceIcon = typeof workspaceIcons[number];

export interface PortalWorkspaceRecord {
  id: string;
  name: string;
  icon: WorkspaceIcon;
  isHome: boolean;
  sortOrder: number;
  layout: WorkspaceLayout;
  updatedAt: string;
}

export interface WorkspaceLayout {
  version: 1;
  gap: number;
  items: Array<{
    id: string;
    kind: "application";
    applicationId: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
}

const emptyLayout: WorkspaceLayout = { version: 1, gap: 12, items: [] };

export interface WorkspaceState {
  workspaces: PortalWorkspaceRecord[];
  selectedWorkspaceId: string;
}

export type WorkspaceResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; reason: "invalid" | "duplicate" | "not_found" | "home_reserved" };

function validName(name: unknown): name is string {
  return typeof name === "string" && name.trim().length >= 1 && name.trim().length <= 64 && !/[\u0000-\u001f\u007f]/u.test(name);
}

function validIcon(icon: unknown): icon is WorkspaceIcon {
  return typeof icon === "string" && workspaceIcons.some((item) => item === icon);
}

function validLayout(value: unknown): value is WorkspaceLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const layout = value as Record<string, unknown>;
  if (layout.version !== 1 || !Number.isInteger(layout.gap) || Number(layout.gap) < 4 || Number(layout.gap) > 32 || !Array.isArray(layout.items) || layout.items.length > 16) return false;
  const ids = new Set<string>();
  const normalized: WorkspaceLayout["items"] = [];
  const validItems = layout.items.every((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
    const item = candidate as Record<string, unknown>;
    if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id)
      || item.kind !== "application" || typeof item.applicationId !== "string" || !/^[a-z][a-z0-9-]{1,62}$/.test(item.applicationId)) return false;
    ids.add(item.id);
    const { x, y, width, height } = item;
    const validGeometry = Number.isInteger(x) && Number(x) >= 0 && Number(x) <= 11
      && Number.isInteger(y) && Number(y) >= 0 && Number(y) <= 47
      && Number.isInteger(width) && Number(width) >= 1 && Number(width) <= 12 - Number(x)
      && Number.isInteger(height) && Number(height) >= 1 && Number(height) <= 48 - Number(y);
    const validState = (item.minimized === undefined || typeof item.minimized === "boolean")
      && (item.maximized === undefined || typeof item.maximized === "boolean");
    if (!validGeometry || !validState) return false;
    normalized.push(item as unknown as WorkspaceLayout["items"][number]);
    return true;
  });
  if (!validItems) return false;
  return normalized.every((item, index) => normalized.slice(index + 1).every((other) =>
    item.x + item.width <= other.x || other.x + other.width <= item.x
    || item.y + item.height <= other.y || other.y + other.height <= item.y));
}

function mapWorkspace(row: Record<string, unknown>): PortalWorkspaceRecord {
  const icon = String(row.icon);
  return {
    id: String(row.id),
    name: String(row.name),
    icon: validIcon(icon) ? icon : "home",
    isHome: row.is_home === true,
    sortOrder: Number(row.sort_order),
    layout: row.layout && typeof row.layout === "object" && !Array.isArray(row.layout)
      ? { ...emptyLayout, ...row.layout as Record<string, unknown> } as WorkspaceLayout
      : emptyLayout,
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

export async function getWorkspaceState(database: PortalDatabase, userId: string): Promise<WorkspaceState> {
  const rows = await database.sql`
    SELECT id, name, icon, is_home, sort_order, layout, updated_at
    FROM portal_workspaces
    WHERE user_id = ${userId}
    ORDER BY is_home DESC, sort_order, id`;
  const workspaces = rows.map((row) => mapWorkspace(row as Record<string, unknown>));
  const home = workspaces.find((workspace) => workspace.isHome);
  if (!home) throw new Error("Portal workspace invariant failed: default Home is missing.");
  const preference = await database.sql`
    INSERT INTO portal_workspace_preferences (user_id, selected_workspace_id)
    VALUES (${userId}, ${home.id})
    ON CONFLICT (user_id) DO UPDATE SET selected_workspace_id = COALESCE(
      (SELECT selected_workspace_id FROM portal_workspace_preferences WHERE user_id = ${userId}),
      ${home.id}
    )
    RETURNING selected_workspace_id`;
  const selectedWorkspaceId = String(preference[0]?.selected_workspace_id ?? home.id);
  return { workspaces, selectedWorkspaceId };
}

export async function listUserWorkspaces(database: PortalDatabase, userId: string): Promise<PortalWorkspaceRecord[]> {
  return (await getWorkspaceState(database, userId)).workspaces;
}

export async function createUserWorkspace(database: PortalDatabase, userId: string, name: unknown, icon: unknown): Promise<WorkspaceResult<PortalWorkspaceRecord>> {
  if (!validName(name) || !validIcon(icon)) return { ok: false, reason: "invalid" };
  try {
    return await database.sql.begin(async (transaction) => {
      const [row] = await transaction`
        INSERT INTO portal_workspaces (user_id, name, icon, is_home, sort_order)
        VALUES (${userId}, ${name.trim()}, ${icon}, false,
          COALESCE((SELECT max(sort_order) + 1 FROM portal_workspaces WHERE user_id = ${userId}), 1))
        RETURNING id, name, icon, is_home, sort_order, layout, updated_at`;
      if (!row) throw new Error("Workspace insert did not return a row.");
      return { ok: true as const, value: mapWorkspace(row as Record<string, unknown>) };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { ok: false, reason: "duplicate" };
    throw error;
  }
}

export async function updateUserWorkspace(database: PortalDatabase, userId: string, workspaceId: string, input: { name?: unknown; icon?: unknown; layout?: unknown }): Promise<WorkspaceResult<PortalWorkspaceRecord>> {
  if (!/^[1-9][0-9]{0,17}$/.test(workspaceId) || (input.name === undefined && input.icon === undefined && input.layout === undefined)) return { ok: false, reason: "invalid" };
  if (input.name !== undefined && !validName(input.name)) return { ok: false, reason: "invalid" };
  if (input.icon !== undefined && !validIcon(input.icon)) return { ok: false, reason: "invalid" };
  if (input.layout !== undefined && !validLayout(input.layout)) return { ok: false, reason: "invalid" };
  try {
    return await database.sql.begin(async (transaction) => {
      const [existing] = await transaction`SELECT is_home FROM portal_workspaces WHERE user_id = ${userId} AND id = ${workspaceId} FOR UPDATE`;
      if (!existing) return { ok: false as const, reason: "not_found" as const };
      if (existing.is_home && (input.name !== undefined || (input.icon !== undefined && input.icon !== "home"))) return { ok: false as const, reason: "home_reserved" as const };
      const [row] = await transaction`
        UPDATE portal_workspaces SET
          name = COALESCE(${input.name === undefined ? null : String(input.name).trim()}, name),
          icon = COALESCE(${input.icon === undefined ? null : String(input.icon)}, icon),
          layout = COALESCE(${input.layout === undefined ? null : JSON.stringify(input.layout)}::jsonb, layout),
          updated_at = now()
        WHERE user_id = ${userId} AND id = ${workspaceId}
        RETURNING id, name, icon, is_home, sort_order, layout, updated_at`;
      if (!row) return { ok: false as const, reason: "not_found" as const };
      return { ok: true as const, value: mapWorkspace(row as Record<string, unknown>) };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { ok: false, reason: "duplicate" };
    throw error;
  }
}

export async function duplicateUserWorkspace(database: PortalDatabase, userId: string, workspaceId: string, requestedName?: unknown): Promise<WorkspaceResult<PortalWorkspaceRecord>> {
  if (!/^[1-9][0-9]{0,17}$/.test(workspaceId) || (requestedName !== undefined && !validName(requestedName))) return { ok: false, reason: "invalid" };
  try {
    return await database.sql.begin(async (transaction) => {
      const [source] = await transaction`SELECT name, icon, layout FROM portal_workspaces WHERE user_id = ${userId} AND id = ${workspaceId} FOR SHARE`;
      if (!source) return { ok: false as const, reason: "not_found" as const };
      let name = requestedName === undefined ? `${String(source.name)} copy`.slice(0, 64) : String(requestedName).trim();
      if (requestedName === undefined) {
        const usedNames = await transaction`SELECT lower(name) AS name FROM portal_workspaces WHERE user_id = ${userId}`;
        const used = new Set(usedNames.map((row) => String(row.name)));
        const base = name;
        for (let suffix = 2; used.has(name.toLocaleLowerCase()); suffix += 1) name = `${base.slice(0, Math.max(1, 62 - String(suffix).length))} ${suffix}`;
      }
      const [row] = await transaction`
        INSERT INTO portal_workspaces (user_id, name, icon, is_home, sort_order, layout)
        VALUES (${userId}, ${name}, ${source.icon}, false,
          COALESCE((SELECT max(sort_order) + 1 FROM portal_workspaces WHERE user_id = ${userId}), 1), ${JSON.stringify(source.layout)}::jsonb)
        RETURNING id, name, icon, is_home, sort_order, layout, updated_at`;
      if (!row) throw new Error("Workspace duplicate did not return a row.");
      return { ok: true as const, value: mapWorkspace(row as Record<string, unknown>) };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { ok: false, reason: "duplicate" };
    throw error;
  }
}

export async function selectUserWorkspace(database: PortalDatabase, userId: string, workspaceId: string): Promise<WorkspaceResult<{ selectedWorkspaceId: string }>> {
  if (!/^[1-9][0-9]{0,17}$/.test(workspaceId)) return { ok: false, reason: "invalid" };
  const rows = await database.sql`
    INSERT INTO portal_workspace_preferences (user_id, selected_workspace_id)
    SELECT ${userId}, w.id FROM portal_workspaces w WHERE w.user_id = ${userId} AND w.id = ${workspaceId}
    ON CONFLICT (user_id) DO UPDATE SET selected_workspace_id = EXCLUDED.selected_workspace_id, updated_at = now()
    RETURNING selected_workspace_id`;
  if (rows.length === 0) return { ok: false, reason: "not_found" };
  return { ok: true, value: { selectedWorkspaceId: String(rows[0]!.selected_workspace_id) } };
}

export async function reorderUserWorkspaces(database: PortalDatabase, userId: string, workspaceIds: unknown): Promise<WorkspaceResult<PortalWorkspaceRecord[]>> {
  if (!Array.isArray(workspaceIds) || workspaceIds.some((id) => typeof id !== "string" || !/^[1-9][0-9]{0,17}$/.test(id)) || new Set(workspaceIds).size !== workspaceIds.length) return { ok: false, reason: "invalid" };
  return database.sql.begin(async (transaction) => {
    const rows = await transaction`SELECT id, is_home FROM portal_workspaces WHERE user_id = ${userId} ORDER BY id FOR UPDATE`;
    const actual = rows.map((row) => String(row.id));
    if (actual.length !== workspaceIds.length || actual.some((id) => !workspaceIds.includes(id))) return { ok: false as const, reason: "invalid" as const };
    const homeId = String(rows.find((row) => row.is_home)?.id ?? "");
    if (!homeId || workspaceIds[0] !== homeId) return { ok: false as const, reason: "invalid" as const };
    for (const [index, id] of workspaceIds.entries()) {
      await transaction`UPDATE portal_workspaces SET sort_order = ${index}, updated_at = now() WHERE user_id = ${userId} AND id = ${id}`;
    }
    const ordered = await transaction`SELECT id, name, icon, is_home, sort_order, layout, updated_at FROM portal_workspaces WHERE user_id = ${userId} ORDER BY is_home DESC, sort_order, id`;
    return { ok: true as const, value: ordered.map((row) => mapWorkspace(row as Record<string, unknown>)) };
  });
}

export async function deleteUserWorkspace(database: PortalDatabase, userId: string, workspaceId: string): Promise<WorkspaceResult> {
  if (!/^[1-9][0-9]{0,17}$/.test(workspaceId)) return { ok: false, reason: "invalid" };
  return database.sql.begin(async (transaction) => {
    const [workspace] = await transaction`SELECT is_home FROM portal_workspaces WHERE user_id = ${userId} AND id = ${workspaceId} FOR UPDATE`;
    if (!workspace) return { ok: false as const, reason: "not_found" as const };
    if (workspace.is_home) return { ok: false as const, reason: "home_reserved" as const };
    const [home] = await transaction`SELECT id FROM portal_workspaces WHERE user_id = ${userId} AND is_home`;
    if (!home) throw new Error("Portal workspace invariant failed: default Home is missing.");
    await transaction`UPDATE portal_workspace_preferences SET selected_workspace_id = ${home.id}, updated_at = now() WHERE user_id = ${userId} AND selected_workspace_id = ${workspaceId}`;
    await transaction`DELETE FROM portal_workspaces WHERE user_id = ${userId} AND id = ${workspaceId}`;
    return { ok: true as const, value: undefined };
  });
}
