import { expect, test } from "bun:test";
import { canSeeAdministration } from "../src/client/permissions";

test("shows administration only when the session has an allowed read permission", () => {
  expect(canSeeAdministration({ username: "member", displayName: "Member", permissions: ["workspace.read"] })).toBe(false);
  expect(canSeeAdministration({ username: "operator", displayName: "Operator", permissions: ["infrastructure.read"] })).toBe(true);
  expect(canSeeAdministration({ username: "admin", displayName: "Admin", permissions: ["portal.admin"] })).toBe(true);
});
