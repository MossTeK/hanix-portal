export interface PortalSession {
  username: string;
  displayName: string;
  permissions: readonly string[];
}

export interface PortalApplication {
  id: string;
  name: string;
  description: string;
}

export interface PortalWorkspace {
  id: string;
  name: string;
}
