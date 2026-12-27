import { useState, type FormEvent } from "react";
import { BookOpen, Briefcase, ChevronDown, ChevronRight, Code2, Copy, Folder, Home, Layers3, LayoutGrid, Pencil, Plus, Server, Star, Trash2, type LucideIcon } from "lucide-react";
import { Button } from "./button";
import type { PortalWorkspace } from "./types";

const icons: Record<string, LucideIcon> = {
  home: Home,
  briefcase: Briefcase,
  code: Code2,
  server: Server,
  layout: LayoutGrid,
  star: Star,
  layers: Layers3,
  book: BookOpen,
  folder: Folder,
};

const iconOptions = Object.keys(icons);

interface WorkspaceDirectoryProps {
  workspaces: readonly PortalWorkspace[];
  selectedWorkspaceId: string;
  onSelect: (id: string) => Promise<void>;
  onAction: (path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => Promise<void>;
}

export function WorkspaceDirectory({ workspaces, selectedWorkspaceId, onSelect, onAction }: WorkspaceDirectoryProps) {
  const [newName, setNewName] = useState("");
  const [newIcon, setNewIcon] = useState("layout");
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [deleteArmed, setDeleteArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The workspace change could not be saved."); }
    finally { setBusy(false); }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      await onAction("/api/workspaces", "POST", { name: newName, icon: newIcon });
      setNewName("");
    });
  }

  async function move(workspace: PortalWorkspace, direction: -1 | 1) {
    const current = workspaces.findIndex((item) => item.id === workspace.id);
    const target = Math.min(workspaces.length - 1, Math.max(1, current + direction));
    if (current < 1 || current === target) return;
    const ids = workspaces.map((item) => item.id);
    ids.splice(current, 1);
    ids.splice(target, 0, workspace.id);
    await run(() => onAction("/api/workspaces/order", "PUT", { workspaceIds: ids }));
  }

  return <section className="workspace-directory" aria-label="Saved workspaces">
    <form className="workspace-create" onSubmit={(event) => void create(event)}>
      <label>Workspace name<input value={newName} onChange={(event) => setNewName(event.target.value)} minLength={1} maxLength={64} required /></label>
      <label>Icon<select value={newIcon} onChange={(event) => setNewIcon(event.target.value)}>{iconOptions.map((icon) => <option value={icon} key={icon}>{icon}</option>)}</select></label>
      <Button intent="primary" type="submit" disabled={busy}><Plus size={16} aria-hidden="true" />Create workspace</Button>
    </form>
    {error && <p className="workspace-error" role="alert">{error}</p>}
    <div className="workspace-directory-list">
      {workspaces.map((workspace, index) => {
        const Icon = icons[workspace.icon ?? (workspace.isHome ? "home" : "layout")] ?? LayoutGrid;
        const isSelected = selectedWorkspaceId === workspace.id;
        return <article className={`workspace-entry${isSelected ? " is-selected" : ""}`} key={workspace.id}>
          <button className="workspace-entry-open" aria-current={isSelected ? "page" : undefined} onClick={() => void run(() => onSelect(workspace.id))}>
            <Icon size={18} aria-hidden="true" />
            <span className="workspace-entry-name">{workspace.name}</span>
            {workspace.isHome && <span className="workspace-home-tag">Default</span>}
            {isSelected ? <span className="workspace-selected-tag">Selected</span> : <ChevronRight size={16} aria-hidden="true" />}
          </button>
          <div className="workspace-entry-actions">
            <label className="workspace-icon-select">Icon
              <select aria-label={`Icon for ${workspace.name}`} value={workspace.icon ?? "layout"} disabled={busy || workspace.isHome} onChange={(event) => void run(() => onAction(`/api/workspaces/${encodeURIComponent(workspace.id)}`, "PATCH", { icon: event.target.value }))}>
                {iconOptions.map((icon) => <option value={icon} key={icon}>{icon}</option>)}
              </select>
            </label>
            {!workspace.isHome && <>
              <Button intent="quiet" size="sm" disabled={busy} onClick={() => { setEditing(editing === workspace.id ? null : workspace.id); setEditName(workspace.name); setDeleteArmed(null); }}><Pencil size={14} aria-hidden="true" />Rename</Button>
              <Button intent="quiet" size="sm" disabled={busy} onClick={() => void run(() => onAction(`/api/workspaces/${encodeURIComponent(workspace.id)}/duplicate`, "POST", {}))}><Copy size={14} aria-hidden="true" />Duplicate</Button>
              <Button intent="quiet" size="icon" aria-label={`Move ${workspace.name} up`} title="Move up" disabled={busy || index <= 1} onClick={() => void move(workspace, -1)}><ChevronDown className="move-up-icon" size={15} /></Button>
              <Button intent="quiet" size="icon" aria-label={`Move ${workspace.name} down`} title="Move down" disabled={busy || index === workspaces.length - 1} onClick={() => void move(workspace, 1)}><ChevronDown size={15} /></Button>
              {deleteArmed === workspace.id ? <>
                <Button intent="primary" size="sm" disabled={busy} onClick={() => void run(async () => { await onAction(`/api/workspaces/${encodeURIComponent(workspace.id)}`, "DELETE"); setDeleteArmed(null); })}>Confirm delete</Button>
                <Button intent="quiet" size="sm" disabled={busy} onClick={() => setDeleteArmed(null)}>Cancel</Button>
              </> : <Button intent="quiet" size="icon" aria-label={`Delete ${workspace.name}`} title="Delete workspace" disabled={busy} onClick={() => { setDeleteArmed(workspace.id); setEditing(null); }}><Trash2 size={15} /></Button>}
            </>}
          </div>
          {editing === workspace.id && <form className="workspace-rename" onSubmit={(event) => { event.preventDefault(); void run(async () => { await onAction(`/api/workspaces/${encodeURIComponent(workspace.id)}`, "PATCH", { name: editName }); setEditing(null); }); }}>
            <label>Rename {workspace.name}<input value={editName} onChange={(event) => setEditName(event.target.value)} minLength={1} maxLength={64} required /></label>
            <Button intent="primary" type="submit" disabled={busy}>Save name</Button>
            <Button intent="quiet" type="button" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
          </form>}
        </article>;
      })}
    </div>
  </section>;
}
