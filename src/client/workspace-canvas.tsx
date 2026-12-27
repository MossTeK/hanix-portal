import type { CSSProperties } from "react";
import type { PortalApplication, PortalWorkspace, WorkspaceApplicationItem, WorkspaceLayout } from "./types";
import { StatePanel } from "./state-panel";
import { addApplicationToLayout, applyWorkspaceLayoutTemplate, removeWorkspaceItem, updateWorkspaceItem, type WorkspaceLayoutTemplate } from "./workspace-layout";
import { Button } from "./button";

const defaultLayout: WorkspaceLayout = { version: 1, gap: 12, items: [] };

function workspaceLayout(value: PortalWorkspace["layout"]): WorkspaceLayout {
  if (!value || value.version !== 1 || !Array.isArray(value.items)) return defaultLayout;
  return {
    version: 1,
    gap: Number.isInteger(value.gap) && value.gap >= 4 && value.gap <= 32 ? value.gap : 12,
    items: value.items.filter((item): item is WorkspaceApplicationItem =>
      item.kind === "application" && typeof item.id === "string" && typeof item.applicationId === "string"
      && [item.x, item.y, item.width, item.height].every(Number.isInteger)),
  };
}

function safeApplicationUrl(application: PortalApplication): string | null {
  try {
    const url = new URL(application.url);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function ApplicationPanel({ application }: { application: PortalApplication }) {
  const url = safeApplicationUrl(application);
  if (!url) return <StatePanel kind="error" title="Application route unavailable" detail="The registered application does not have an approved HTTPS route." />;
  return (
    <section className="workspace-app-panel" aria-label={application.name}>
      <iframe
        title={application.name}
        src={url}
        loading="lazy"
        referrerPolicy="no-referrer"
        sandbox="allow-forms allow-scripts allow-same-origin allow-popups allow-downloads"
      />
      <a className="workspace-app-fallback" href={url} target="_blank" rel="noopener noreferrer">
        Open {application.name} in a new tab
      </a>
    </section>
  );
}

export function WorkspaceCanvas({ workspace, applications, editing = false, onLayoutChange, onSave, onCancel }: {
  workspace: PortalWorkspace;
  applications: readonly PortalApplication[];
  editing?: boolean;
  onLayoutChange?: (layout: WorkspaceLayout) => void;
  onSave?: () => void;
  onCancel?: () => void;
}) {
  const layout = workspaceLayout(workspace.layout);
  const maximizedId = layout.items.find((item) => item.maximized)?.id;
  const visibleItems = layout.items.filter((item) => !maximizedId || item.id === maximizedId).flatMap((item) => {
    const application = applications.find((candidate) => candidate.id === item.applicationId);
    return application ? [{ item, application }] : [];
  });

  return (
    <div className={`workspace-layout${editing ? " is-editing" : ""}`}>
      <div className="workspace-layout-canvas">
        {visibleItems.length === 0 ? <div className="workspace-canvas-empty">
          <StatePanel
            kind="empty"
            title={layout.items.length ? "Some applications are no longer available" : "Start with an empty canvas"}
            detail={layout.items.length ? "Unavailable applications have been removed from view; ask an administrator to restore access if needed." : "Add an authorized application from the Home list to place it in this workspace."}
          />
        </div> : <div className="workspace-canvas-grid" aria-label={`${workspace.name} workspace canvas`} style={{ "--workspace-gap": `${layout.gap}px` } as CSSProperties}
          onDragOver={(event) => { if (editing) event.preventDefault(); }}
          onDrop={(event) => {
            if (!editing) return;
            event.preventDefault();
            const draggedId = event.dataTransfer.getData("text/plain");
            const dragged = layout.items.find((candidate) => candidate.id === draggedId);
            if (!dragged) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            const style = getComputedStyle(event.currentTarget);
            const gap = Number.parseFloat(style.columnGap) || layout.gap;
            const columnWidth = (bounds.width - gap * 11) / 12;
            const rowHeight = Number.parseFloat(style.gridAutoRows) || 110;
            const x = Math.max(0, Math.min(12 - dragged.width, Math.floor((event.clientX - bounds.left) / (columnWidth + gap))));
            const y = Math.max(0, Math.min(48 - dragged.height, Math.floor((event.clientY - bounds.top) / (rowHeight + gap))));
            onLayoutChange?.(updateWorkspaceItem(layout, draggedId, { x, y }) ?? layout);
          }}>
          {visibleItems.map(({ item, application }) => (
            <article
              className={`workspace-canvas-tile${item.minimized ? " is-minimized" : ""}${item.maximized ? " is-maximized" : ""}`}
              key={item.id}
              data-workspace-item={item.id}
              aria-label={`${application.name} application panel`}
              style={{
                gridColumn: item.maximized ? "1 / -1" : `${item.x + 1} / span ${item.width}`,
                gridRow: item.minimized ? "auto / span 1" : item.maximized ? "1 / span 12" : `${item.y + 1} / span ${item.height}`,
                "--tablet-span": Math.max(1, Math.ceil(item.width * 2 / 3)),
                "--phone-span": Math.max(1, Math.ceil(item.width / 3)),
                "--tablet-rows": item.minimized ? 1 : Math.max(3, Math.ceil(item.height * 2 / 3)),
                "--phone-rows": item.minimized ? 1 : Math.max(3, Math.ceil(item.height / 2)),
              } as CSSProperties}
            >
              {editing && <div className="workspace-tile-editor" draggable onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", item.id);
                event.dataTransfer.effectAllowed = "move";
              }}>
                <span className="workspace-tile-label">{application.name}</span>
                <span className="workspace-tile-actions">
                  <button type="button" aria-label={`Move ${application.name} left`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { x: Math.max(0, item.x - 1) }) ?? layout)}>←</button>
                  <button type="button" aria-label={`Move ${application.name} right`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { x: Math.min(12 - item.width, item.x + 1) }) ?? layout)}>→</button>
                  <button type="button" aria-label={`Move ${application.name} up`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { y: Math.max(0, item.y - 1) }) ?? layout)}>↑</button>
                  <button type="button" aria-label={`Move ${application.name} down`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { y: Math.min(48 - item.height, item.y + 1) }) ?? layout)}>↓</button>
                  <button type="button" aria-label={`Make ${application.name} narrower`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { width: Math.max(1, item.width - 1) }) ?? layout)}>−W</button>
                  <button type="button" aria-label={`Make ${application.name} wider`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { width: Math.min(12 - item.x, item.width + 1) }) ?? layout)}>+W</button>
                  <button type="button" aria-label={`Make ${application.name} shorter`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { height: Math.max(1, item.height - 1) }) ?? layout)}>−H</button>
                  <button type="button" aria-label={`Make ${application.name} taller`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { height: Math.min(48 - item.y, item.height + 1) }) ?? layout)}>+H</button>
                  <button type="button" aria-label={`${item.minimized ? "Restore" : "Minimize"} ${application.name}`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { minimized: !item.minimized }) ?? layout)}>{item.minimized ? "Restore" : "Minimize"}</button>
                  <button type="button" aria-label={`${item.maximized ? "Restore" : "Maximize"} ${application.name}`} onClick={() => onLayoutChange?.(updateWorkspaceItem(layout, item.id, { maximized: !item.maximized }) ?? layout)}>{item.maximized ? "Restore" : "Maximize"}</button>
                  <button type="button" aria-label={`Close ${application.name} panel`} onClick={() => onLayoutChange?.(removeWorkspaceItem(layout, item.id))}>Close</button>
                  <button type="button" aria-label={`Add another ${application.name} instance`} disabled={layout.items.length >= 16} onClick={() => {
                    const next = addApplicationToLayout(layout, application.id, `app-${crypto.randomUUID().slice(0, 12)}`, true);
                    if (next) onLayoutChange?.(next);
                  }}>Add instance</button>
                  <button type="button" aria-label={`Remove ${application.name} from this workspace`} onClick={() => onLayoutChange?.(removeWorkspaceItem(layout, item.id))}>Remove</button>
                </span>
              </div>}
              {!item.minimized && <ApplicationPanel application={application} />}
            </article>
          ))}
        </div>}
      </div>
      {editing && <aside className="workspace-layout-inspector" aria-label="Workspace layout options">
        <div className="workspace-editor-actions">
          <Button intent="quiet" onClick={onCancel}>Cancel edits</Button>
          <Button intent="primary" onClick={onSave}>Save layout</Button>
        </div>
        <p className="eyebrow">LAYOUT</p>
        <h2>Workspace templates</h2>
        <p>Choose a layout for the applications already in this workspace.</p>
        <div className="workspace-template-actions">
          {([
            ["balanced", "Balanced grid"],
            ["focus", "Focus and sidebar"],
            ["stack", "Stacked"],
            ["empty", "Empty canvas"],
          ] as const).map(([template, label]) => <button type="button" key={template} onClick={() => {
            if (template === "empty" && layout.items.length && !window.confirm("Remove all application panels from this workspace? Installed applications and their access remain unchanged.")) return;
            onLayoutChange?.(applyWorkspaceLayoutTemplate(layout, template as WorkspaceLayoutTemplate));
          }}>{label}</button>)}
        </div>
        <label className="workspace-gap-control">Tile spacing
          <select value={layout.gap} onChange={(event) => onLayoutChange?.({ ...layout, gap: Number(event.target.value) })}>
            {[8, 12, 16, 20, 24].map((gap) => <option key={gap} value={gap}>{gap} px</option>)}
          </select>
        </label>
      </aside>}
    </div>
  );
}
