import { expect, test } from "bun:test";
import { canAccessGovernedResource, hasPermission } from "../src/server/auth";
import { canSeeAdministration } from "../src/client/permissions";

test("global Administrator includes future permissions and governed resources", () => {
  const admin = { isGlobalAdmin: true, permissions: ["*"] };
  expect(hasPermission(admin, "identity.provider.rotate-secret")).toBe(true);
  expect(canAccessGovernedResource(admin, "application", "new-registered-app", "lifecycle.reconcile")).toBe(true);
  expect(canAccessGovernedResource(admin, "node", "node4", "maintenance.run")).toBe(true);
  expect(canSeeAdministration({ username: "admin", displayName: "Administrator", permissions: admin.permissions })).toBe(true);
});

test("non-admin permission checks default deny and require an exact scoped grant", () => {
  const member = { isGlobalAdmin: false, permissions: ["workspace.read", "application:notes.access"] };
  expect(hasPermission(member, "workspace.read")).toBe(true);
  expect(hasPermission(member, "identity.provider.rotate-secret")).toBe(false);
  expect(canAccessGovernedResource(member, "application", "notes", "access")).toBe(true);
  expect(canAccessGovernedResource(member, "application", "forgejo", "access")).toBe(false);
  expect(canAccessGovernedResource(member, "application", "notes", "deploy")).toBe(false);
  expect(canAccessGovernedResource(member, "node", "node4", "maintenance.run")).toBe(false);
  expect(canAccessGovernedResource(member, "", "node4", "read")).toBe(false);
});
