import type { WorkspaceApplicationItem, WorkspaceLayout } from "./types";

export type WorkspaceLayoutTemplate = "balanced" | "focus" | "stack" | "empty";

export const emptyWorkspaceLayout: WorkspaceLayout = { version: 1, gap: 12, items: [] };

export function addApplicationToLayout(layout: WorkspaceLayout, applicationId: string, id: string, allowMultiple = false): WorkspaceLayout | null {
  if (!allowMultiple && layout.items.some((item) => item.applicationId === applicationId)) return layout;
  if (layout.items.length >= 16) return null;
  const y = layout.items.reduce((bottom, item) => Math.max(bottom, item.y + item.height), 0);
  if (y + 5 > 48) return null;
  const item: WorkspaceApplicationItem = { id, kind: "application", applicationId, x: 0, y, width: 12, height: 5 };
  return { ...layout, items: [...layout.items, item] };
}

export function applyWorkspaceLayoutTemplate(layout: WorkspaceLayout, template: WorkspaceLayoutTemplate): WorkspaceLayout {
  if (template === "empty") return { ...layout, items: [] };
  const items = layout.items.map((item, index): WorkspaceApplicationItem => {
    if (template === "stack") return { ...item, x: 0, y: index * 3, width: 12, height: 3 };
    if (template === "focus") return index === 0
      ? { ...item, x: 0, y: 0, width: 8, height: 6 }
      : { ...item, x: 8, y: (index - 1) * 3, width: 4, height: 3 };
    const columns = Math.min(3, Math.max(1, layout.items.length));
    const width = 12 / columns;
    return { ...item, x: (index % columns) * width, y: Math.floor(index / columns) * 4, width, height: 4 };
  });
  return { ...layout, items };
}

export function updateWorkspaceItem(layout: WorkspaceLayout, id: string, patch: Partial<Pick<WorkspaceApplicationItem, "x" | "y" | "width" | "height" | "minimized" | "maximized">>): WorkspaceLayout | null {
  const index = layout.items.findIndex((item) => item.id === id);
  if (index < 0) return null;
  const items = layout.items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item);
  const item = items[index]!;
  if (item.x < 0 || item.y < 0 || item.x + item.width > 12 || item.y + item.height > 48 || item.width < 1 || item.height < 1) return null;
  const overlaps = items.some((other, otherIndex) => otherIndex !== index
    && item.x < other.x + other.width && item.x + item.width > other.x
    && item.y < other.y + other.height && item.y + item.height > other.y);
  return overlaps ? null : { ...layout, items };
}

export function removeWorkspaceItem(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  return { ...layout, items: layout.items.filter((item) => item.id !== id) };
}
