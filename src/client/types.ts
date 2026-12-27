export interface PortalSession {
  username: string;
  displayName: string;
  permissions: readonly string[];
}

export interface PortalApplication {
  id: string;
  name: string;
  description: string;
  url: string;
  version: string;
  state: "healthy";
}

export interface PortalWorkspace {
  id: string;
  name: string;
  icon?: string;
  isHome?: boolean;
  sortOrder?: number;
  layout?: WorkspaceLayout;
}

export interface WorkspaceApplicationItem {
  id: string;
  kind: "application";
  applicationId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized?: boolean;
  maximized?: boolean;
}

export interface WorkspaceLayout {
  version: 1;
  gap: number;
  items: WorkspaceApplicationItem[];
}
