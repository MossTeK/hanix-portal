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
  layout?: Record<string, unknown>;
}
