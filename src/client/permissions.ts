import type { PortalSession } from "./types";

export function canSeeAdministration(session: PortalSession) {
  return session.permissions.includes("*") || session.permissions.some((permission) =>
    ["portal.admin", "infrastructure.read", "identity.read"].includes(permission),
  );
}
