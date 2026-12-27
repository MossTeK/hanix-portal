import type { PortalApplication, PortalSession, PortalWorkspace } from "./types";

export const previewSession: PortalSession = {
  username: "local-preview",
  displayName: "Local preview",
  permissions: ["portal.admin", "workspace.read", "application.read"],
};

export const previewApplications: PortalApplication[] = [
  { id: "example-docs", name: "Documentation", description: "Example registered application" },
  { id: "example-operations", name: "Operations", description: "Example registered application" },
];

export const previewWorkspaces: PortalWorkspace[] = [
  { id: "preview-work", name: "Work" },
  { id: "preview-lab", name: "Lab" },
];
