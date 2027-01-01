import { expect, test } from "bun:test";
import { validateLayout } from "../server/store.js";

test("layout migration drops window state and defaults title bars on", () => {
  expect(validateLayout([{ id: "legacy", type: "widget", widgetType: "clock", x: 0, y: 0, w: 4, h: 3, minimized: true, maximized: true }])).toEqual([
    { id: "legacy", type: "widget", widgetType: "clock", config: {}, x: 0, y: 0, w: 4, h: 3, showTitleBar: true },
  ]);
});

test("layout migration preserves an explicitly hidden title bar", () => {
  expect(validateLayout([{ id: "clean", type: "app", appId: 7, x: 0, y: 0, w: 6, h: 8, showTitleBar: false }])).toEqual([
    { id: "clean", type: "app", appId: 7, displayMode: "canvas", x: 0, y: 0, w: 6, h: 8, showTitleBar: false },
  ]);
});

test("layout migration retains an explicit half-screen app preset", () => {
  expect(validateLayout([{ id: "half", type: "app", appId: 7, displayMode: "half", x: 0, y: 0, w: 6, h: 8 }])[0].displayMode).toBe("half");
});
