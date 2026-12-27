import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceCanvas } from "../src/client/workspace-canvas";
import { addApplicationToLayout, applyWorkspaceLayoutTemplate, emptyWorkspaceLayout, removeWorkspaceItem, updateWorkspaceItem } from "../src/client/workspace-layout";

test("adds an application to the active workspace layout without duplicating an existing panel", () => {
  const first = addApplicationToLayout(emptyWorkspaceLayout, "vaultwarden", "app-one");
  expect(first).toMatchObject({ version: 1, gap: 12, items: [{ id: "app-one", applicationId: "vaultwarden", x: 0, y: 0, width: 12, height: 5 }] });
  const repeated = addApplicationToLayout(first!, "vaultwarden", "app-two");
  expect(repeated).toBe(first);
  const explicitSecond = addApplicationToLayout(first!, "vaultwarden", "app-two", true);
  expect(explicitSecond?.items).toHaveLength(2);
  expect(explicitSecond?.items[1]).toMatchObject({ applicationId: "vaultwarden", y: 5 });
  expect(addApplicationToLayout({ ...emptyWorkspaceLayout, items: Array.from({ length: 16 }, (_, index) => ({ id: `app-${index}`, kind: "application" as const, applicationId: `service-${index}`, x: 0, y: index * 3, width: 12, height: 3 })) }, "another-app", "app-full")).toBeNull();
});

test("workspace templates preserve every app while producing bounded non-overlapping tiles", () => {
  const single = addApplicationToLayout(emptyWorkspaceLayout, "single-app", "single")!;
  expect(applyWorkspaceLayoutTemplate(single, "balanced").items[0]).toMatchObject({ x: 0, width: 12 });
  const initial = {
    ...emptyWorkspaceLayout,
    gap: 20,
    items: Array.from({ length: 4 }, (_, index) => ({ id: `app-${index}`, kind: "application" as const, applicationId: `service-${index}`, x: 0, y: index * 5, width: 12, height: 5 })),
  };
  const layouts = ["balanced", "focus", "stack"] as const;
  for (const template of layouts) {
    const result = applyWorkspaceLayoutTemplate(initial, template);
    expect(result.items).toHaveLength(initial.items.length);
    expect(result.gap).toBe(20);
    for (const [index, item] of result.items.entries()) {
      expect(item.x + item.width).toBeLessThanOrEqual(12);
      expect(item.y + item.height).toBeLessThanOrEqual(48);
      for (const other of result.items.slice(index + 1)) {
        const overlaps = item.x < other.x + other.width && other.x < item.x + item.width && item.y < other.y + other.height && other.y < item.y + item.height;
        expect(overlaps).toBe(false);
      }
    }
  }
  expect(applyWorkspaceLayoutTemplate(initial, "empty")).toMatchObject({ gap: 20, items: [] });
});

test("workspace item controls preserve valid geometry and remove only a panel", () => {
  const layout = { version: 1 as const, gap: 12, items: [{ id: "a", kind: "application" as const, applicationId: "docs", x: 0, y: 0, width: 6, height: 4 }, { id: "b", kind: "application" as const, applicationId: "mail", x: 6, y: 0, width: 6, height: 4 }] };
  expect(updateWorkspaceItem(layout, "a", { x: 1 })).toBeNull();
  expect(updateWorkspaceItem(layout, "a", { minimized: true })?.items[0]?.minimized).toBe(true);
  expect(updateWorkspaceItem(layout, "b", { width: 7 })).toBeNull();
  expect(removeWorkspaceItem(layout, "a").items.map((item) => item.applicationId)).toEqual(["mail"]);
});

test("workspace canvas renders only authorized application panels and exposes edit-only layout controls", () => {
  const markup = renderToStaticMarkup(<WorkspaceCanvas
    workspace={{ id: "home", name: "Home", isHome: true, layout: {
      version: 1,
      gap: 20,
      items: [
        { id: "app-one", kind: "application", applicationId: "vaultwarden", x: 0, y: 0, width: 8, height: 5 },
        { id: "app-hidden", kind: "application", applicationId: "not-authorized", x: 8, y: 0, width: 4, height: 5 },
      ],
    } }}
    applications={[{ id: "vaultwarden", name: "Vaultwarden", description: "Password manager", url: "https://vaultwarden.example.invalid", version: "test", state: "healthy" }]}
    editing
  />);
  expect(markup).toContain("Vaultwarden application panel");
  expect(markup).toContain('title="Vaultwarden"');
  expect(markup).toContain("grid-column:1 / span 8");
  expect(markup).toContain("--phone-rows:3");
  expect(markup).not.toContain("not-authorized");
  expect(markup).toContain("Balanced grid");
  expect(markup).toContain("Focus and sidebar");
  expect(markup).toContain("Tile spacing");
  expect(markup).toContain("Remove Vaultwarden from this workspace");
  expect(markup).toContain("Close Vaultwarden panel");
  expect(markup).toContain("Add another Vaultwarden instance");
  expect(markup).toContain("Make Vaultwarden wider");
  expect(markup).toContain('draggable="true"');
});

test("maximized workspace panels focus one app while retaining the other saved panels", () => {
  const markup = renderToStaticMarkup(<WorkspaceCanvas
    workspace={{ id: "work", name: "Work", layout: { version: 1, gap: 12, items: [
      { id: "one", kind: "application", applicationId: "docs", x: 0, y: 0, width: 6, height: 4, maximized: true },
      { id: "two", kind: "application", applicationId: "mail", x: 6, y: 0, width: 6, height: 4 },
    ] } }}
    applications={[
      { id: "docs", name: "Docs", description: "Docs", url: "https://docs.example.invalid", version: "test", state: "healthy" },
      { id: "mail", name: "Mail", description: "Mail", url: "https://mail.example.invalid", version: "test", state: "healthy" },
    ]}
    editing
  />);
  expect(markup).toContain('title="Docs"');
  expect(markup).not.toContain('title="Mail"');
  expect(markup).toContain("Restore Docs");
});
