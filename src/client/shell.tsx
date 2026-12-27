import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Bell,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Command,
  Home,
  Layers3,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  Shield,
  Sun,
  UserRound,
  X,
} from "lucide-react";
import { Button } from "./button";
import { AdminUsersPanel } from "./admin-users";
import { AdminGovernancePanel } from "./admin-governance";
import { canSeeAdministration } from "./permissions";
import { StatePanel, type StateKind } from "./state-panel";
import { WorkspaceDirectory } from "./workspace-directory";
import { WorkspaceCanvas } from "./workspace-canvas";
import { addApplicationToLayout } from "./workspace-layout";
import type { PortalApplication, PortalSession, PortalWorkspace, WorkspaceLayout } from "./types";

type Destination =
  | { kind: "home" }
  | { kind: "workspaces" }
  | { kind: "workspace"; id: string; name: string }
  | { kind: "application"; id: string; name: string }
  | { kind: "admin"; page: string };

const adminPages = [
  "Overview",
  "Infrastructure",
  "Applications",
  "Identity & Access",
  "Integrations",
  "Workspace management",
  "Observability",
  "Audit",
  "System settings",
];

export interface PortalShellProps {
  session: PortalSession;
  applications: readonly PortalApplication[];
  applicationsAvailable: boolean;
  workspaces: readonly PortalWorkspace[];
  selectedWorkspaceId: string;
  onWorkspaceAction: (path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => Promise<void>;
  onSelectWorkspace: (id: string) => Promise<void>;
  apiState: { kind: StateKind; detail: string };
  onRetry: () => void;
  onSignOut: () => void;
}

function destinationTitle(destination: Destination, activeWorkspace: string) {
  switch (destination.kind) {
    case "home": return "Home";
    case "workspaces": return "Workspaces";
    case "workspace": return destination.name;
    case "application": return destination.name;
    case "admin": return destination.page;
    default: return activeWorkspace;
  }
}

function readTheme(): "dark" | "light" {
  if (typeof window === "undefined") return "dark";
  return window.localStorage.getItem("hanix-portal-theme") === "light" ? "light" : "dark";
}

function trapDialogKeys(event: ReactKeyboardEvent<HTMLElement>, close: () => void) {
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(
    "button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])",
  )];
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function PortalShell({
  session,
  applications,
  applicationsAvailable,
  workspaces,
  selectedWorkspaceId,
  onWorkspaceAction,
  onSelectWorkspace,
  apiState,
  onRetry,
  onSignOut,
}: PortalShellProps) {
  const [destination, setDestination] = useState<Destination>({ kind: "home" });
  const [homeExpanded, setHomeExpanded] = useState(false);
  const [workspacesExpanded, setWorkspacesExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [theme, setTheme] = useState(readTheme);
  const [workspaceError, setWorkspaceError] = useState("");
  const [workspaceEditing, setWorkspaceEditing] = useState(false);
  const [workspaceDraft, setWorkspaceDraft] = useState<{ workspaceId: string; layout: WorkspaceLayout } | null>(null);
  const hasAdmin = canSeeAdministration(session);
  const isAuthenticated = session.username.length > 0;
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? workspaces.find((workspace) => workspace.isHome);
  const activeWorkspace = selectedWorkspace?.name ?? "Home";
  const title = destinationTitle(destination, activeWorkspace);

  useEffect(() => {
    if (!isAuthenticated || !selectedWorkspace) return;
    setDestination(selectedWorkspace.isHome
      ? { kind: "home" }
      : { kind: "workspace", id: selectedWorkspace.id, name: selectedWorkspace.name });
  }, [isAuthenticated, selectedWorkspaceId]);

  useEffect(() => {
    if (workspaceDraft && workspaceDraft.workspaceId !== selectedWorkspaceId) {
      setWorkspaceDraft(null);
      setWorkspaceEditing(false);
    }
  }, [selectedWorkspaceId, workspaceDraft]);

  function openWorkspace(workspace: PortalWorkspace) {
    setDestination(workspace.isHome ? { kind: "home" } : { kind: "workspace", id: workspace.id, name: workspace.name });
    setMobileOpen(false);
    return onSelectWorkspace(workspace.id);
  }

  function openHome() {
    const home = workspaces.find((workspace) => workspace.isHome);
    setDestination({ kind: "home" });
    setMobileOpen(false);
    return home ? onSelectWorkspace(home.id) : Promise.resolve();
  }

  const searchItems = useMemo(() => [
    { label: "Home", onSelect: () => setDestination({ kind: "home" }) },
    ...workspaces.map((workspace) => ({
      label: workspace.name,
      onSelect: () => { void openWorkspace(workspace); },
    })),
    ...applications.map((application) => ({
      label: application.name,
      onSelect: () => setDestination({ kind: "application", id: application.id, name: application.name }),
    })),
    ...(hasAdmin ? adminPages.map((page) => ({
      label: `Administration · ${page}`,
      onSelect: () => setDestination({ kind: "admin", page }),
    })) : []),
  ], [applications, hasAdmin, workspaces, onSelectWorkspace]);
  const visibleSearchItems = searchItems.filter((item) => item.label.toLocaleLowerCase().includes(searchQuery.toLocaleLowerCase()));

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem("hanix-portal-theme", next);
  }

  async function openApplication(application: PortalApplication) {
    if (!selectedWorkspace) return;
    const savedLayout = selectedWorkspace.layout?.version === 1 && Array.isArray(selectedWorkspace.layout.items)
      ? selectedWorkspace.layout
      : { version: 1 as const, gap: 12, items: [] };
    const layout = workspaceDraft?.workspaceId === selectedWorkspace.id ? workspaceDraft.layout : savedLayout;
    const next = addApplicationToLayout(layout, application.id, `app-${crypto.randomUUID().slice(0, 12)}`);
    if (!next) {
      setWorkspaceError("This workspace has reached its supported application panel limit.");
      return;
    }
    if (workspaceEditing) {
      if (next !== layout) setWorkspaceDraft({ workspaceId: selectedWorkspace.id, layout: next });
    } else if (next !== layout) {
      try {
        setWorkspaceError("");
        await onWorkspaceAction(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}`, "PATCH", { layout: next });
      } catch (error) {
        setWorkspaceError(error instanceof Error ? error.message : "The application could not be added to this workspace.");
        return;
      }
    }
    setDestination(selectedWorkspace.isHome
      ? { kind: "home" }
      : { kind: "workspace", id: selectedWorkspace.id, name: selectedWorkspace.name });
    setMobileOpen(false);
    window.requestAnimationFrame(() => document.querySelector(`[data-workspace-item]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  }

  function beginWorkspaceEdit() {
    if (!selectedWorkspace) return;
    setWorkspaceDraft({ workspaceId: selectedWorkspace.id, layout: structuredClone(selectedWorkspace.layout ?? { version: 1, gap: 12, items: [] }) });
    setWorkspaceError("");
    setWorkspaceEditing(true);
  }

  function cancelWorkspaceEdit() {
    setWorkspaceDraft(null);
    setWorkspaceEditing(false);
  }

  async function saveWorkspaceEdit() {
    if (!selectedWorkspace || workspaceDraft?.workspaceId !== selectedWorkspace.id) return;
    try {
      setWorkspaceError("");
      await onWorkspaceAction(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}`, "PATCH", { layout: workspaceDraft.layout });
      setWorkspaceDraft(null);
      setWorkspaceEditing(false);
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : "The workspace layout could not be saved.");
    }
  }

  return (
    <div
      className={`portal-shell${collapsed ? " is-collapsed" : ""}${mobileOpen ? " mobile-open" : ""}${workspaceEditing ? " is-editing-workspace" : ""}`}
      onKeyDown={(event) => event.key === "Escape" && setMobileOpen(false)}
    >
      <a className="skip-link" href="#main-content">Skip to content</a>
      {mobileOpen && (
        <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />
      )}
      <aside
        className="sidebar"
        aria-label="Portal navigation"
      >
        <div className="brand-row">
          <div className="brand-lockup" aria-label="HaNix Portal">
            <span className="brand-mark" aria-hidden="true">H</span>
            {!collapsed && <span className="brand-name">HaNix</span>}
          </div>
          <Button
            className="sidebar-collapse"
            intent="quiet"
            size="icon"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </Button>
        </div>

        <nav className="primary-nav" aria-label="Primary">
          <div className={`nav-group${destination.kind === "home" ? " current-group" : ""}`}>
            <Button
              className="nav-main"
              intent="nav"
              aria-current={destination.kind === "home" ? "page" : undefined}
              onClick={() => { void openHome(); }}
              title="Home"
            >
              <Home size={18} aria-hidden="true" />
              {!collapsed && <span>Home</span>}
            </Button>
            <Button
              className="nav-expand"
              intent="quiet"
              size="icon"
              aria-label={homeExpanded ? "Collapse Home apps" : "Expand Home apps"}
              aria-expanded={homeExpanded}
              title={homeExpanded ? "Collapse Home apps" : "Expand Home apps"}
              onClick={() => setHomeExpanded((value) => !value)}
            >
              {homeExpanded ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
            </Button>
          </div>
          {homeExpanded && !collapsed && (
            <div className="subnav" aria-label="Authorized applications">
              {applications.length === 0 ? (
                <p className="subnav-empty">{applicationsAvailable ? "No authorized applications" : "Application directory unavailable"}</p>
              ) : applications.map((application) => (
                <Button
                  key={application.id}
                  className="subnav-item"
                  intent="nav"
                  aria-current={destination.kind === "application" && destination.id === application.id ? "page" : undefined}
                  title={application.name}
                  onClick={() => openApplication(application)}
                >
                  <span className="app-dot" aria-hidden="true" />
                  <span>{application.name}</span>
                </Button>
              ))}
            </div>
          )}

          <div className={`nav-group${destination.kind === "workspaces" || destination.kind === "workspace" ? " current-group" : ""}`}>
            <Button
              className="nav-main"
              intent="nav"
              aria-current={destination.kind === "workspaces" || destination.kind === "workspace" ? "page" : undefined}
              onClick={() => { setDestination({ kind: "workspaces" }); setMobileOpen(false); }}
              title="Workspaces"
            >
              <Layers3 size={18} aria-hidden="true" />
              {!collapsed && <span>Workspaces</span>}
            </Button>
            <Button
              className="nav-expand"
              intent="quiet"
              size="icon"
              aria-label={workspacesExpanded ? "Collapse workspace list" : "Expand workspace list"}
              aria-expanded={workspacesExpanded}
              title={workspacesExpanded ? "Collapse workspace list" : "Expand workspace list"}
              onClick={() => setWorkspacesExpanded((value) => !value)}
            >
              {workspacesExpanded ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
            </Button>
          </div>
          {workspacesExpanded && !collapsed && (
            <div className="subnav" aria-label="Saved workspaces">
              {workspaces.length === 0 ? (
                <p className="subnav-empty">No saved workspaces</p>
              ) : workspaces.map((workspace) => (
                <Button
                  key={workspace.id}
                  className="subnav-item"
                  intent="nav"
                  aria-current={destination.kind === "workspace" && destination.id === workspace.id ? "page" : undefined}
                  title={workspace.name}
                  onClick={() => { void openWorkspace(workspace); }}
                >
                  <span className="workspace-dot" aria-hidden="true" />
                  <span>{workspace.name}</span>
                </Button>
              ))}
            </div>
          )}
        </nav>

        <div className="sidebar-user-content">
          {!collapsed && <>
            <div className="sidebar-section">
              <h2>Communication</h2>
              <p>No connected services</p>
            </div>
            <div className="sidebar-section">
              <h2>Quick links</h2>
              <p>No links configured</p>
            </div>
          </>}
        </div>

        <div className="sidebar-footer">
          {hasAdmin && (
            <Button
              className="nav-main footer-nav"
              intent="nav"
              aria-current={destination.kind === "admin" ? "page" : undefined}
              title="Administration"
              onClick={() => { setDestination({ kind: "admin", page: "Overview" }); setMobileOpen(false); }}
            >
              <Shield size={18} aria-hidden="true" />
              {!collapsed && <span>Administration</span>}
            </Button>
          )}
          <Button className="nav-main footer-nav" intent="nav" title="Help">
            <CircleHelp size={18} aria-hidden="true" />
            {!collapsed && <span>Help</span>}
          </Button>
          {isAuthenticated && <button className="account-row" onClick={() => setAccountOpen((value) => !value)} aria-expanded={accountOpen}>
            <span className="account-avatar" aria-hidden="true"><UserRound size={18} /></span>
            {!collapsed && <span className="account-label">{session.displayName}</span>}
            {!collapsed && <ChevronDown aria-hidden="true" size={15} />}
          </button>}
        </div>
      </aside>

      <div className="shell-main">
        <header className="topbar">
          <div className="topbar-title">
            <Button
              className="mobile-menu-button"
              intent="quiet"
              size="icon"
              aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
              aria-expanded={mobileOpen}
              onClick={() => {
                if (!mobileOpen) setCollapsed(false);
                setMobileOpen((value) => !value);
              }}
            >
              {mobileOpen ? <X size={20} /> : <Menu size={20} />}
            </Button>
            <h1>{destination.kind === "application" ? activeWorkspace : title}</h1>
            {apiState.kind === "ready" ? (
              <span className="connection-state" role="status"><span className="status-dot" />Online</span>
            ) : apiState.kind === "denied" ? (
              <span className="connection-state" role="status"><span className="status-dot" />Sign in</span>
            ) : (
              <button className={`connection-state connection-${apiState.kind}`} role="status" onClick={onRetry}>
                <span className="status-dot" />{apiState.kind === "loading" ? "Checking" : "Offline"}
              </button>
            )}
          </div>
          <div className="topbar-actions">
            {isAuthenticated && destination.kind !== "admin" && (
              <Button intent="quiet" size="icon" aria-label="Search Portal" title="Search Portal" onClick={() => { setSearchQuery(""); setSearchOpen(true); }}>
                <Search size={19} />
              </Button>
            )}
            {isAuthenticated && <Button intent="quiet" size="icon" aria-label="Notifications" title="Notifications" onClick={() => setNotificationsOpen((value) => !value)}>
              <Bell size={19} />
            </Button>}
            {isAuthenticated && destination.kind !== "admin" && (
              workspaceEditing ? <>
                <Button className="edit-workspace-button workspace-edit-cancel" intent="quiet" onClick={cancelWorkspaceEdit}>Cancel</Button>
                <Button className="edit-workspace-button workspace-edit-save" intent="primary" onClick={() => void saveWorkspaceEdit()}>Save layout</Button>
              </> : <Button className="edit-workspace-button workspace-edit-entry" intent="primary" aria-pressed={false} onClick={beginWorkspaceEdit}><span className="desktop-edit-label">Edit workspace</span><span className="mobile-edit-label">Edit</span></Button>
            )}
            <span className="topbar-divider" aria-hidden="true" />
            <Button intent="quiet" size="icon" aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`} title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`} onClick={toggleTheme}>
              {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
            </Button>
          </div>
        </header>

        <div className={`content-frame${destination.kind === "admin" ? " admin-frame" : ""}`}>
          {destination.kind === "admin" && hasAdmin && (
            <nav className="admin-nav" aria-label="Administration">
              {adminPages.map((page) => (
                <Button
                  key={page}
                  className="admin-nav-item"
                  intent="nav"
                  aria-current={destination.page === page ? "page" : undefined}
                  onClick={() => setDestination({ kind: "admin", page })}
                >
                  {page}
                </Button>
              ))}
            </nav>
          )}
          <main id="main-content" className="page-content" tabIndex={-1}>
            {apiState.kind === "denied" ? (
              <StatePanel kind="denied" title="Sign in to HaNix Portal" detail={apiState.detail} />
            ) : apiState.kind === "offline" || apiState.kind === "error" ? (
              <StatePanel kind={apiState.kind} title="Portal service unavailable" detail={apiState.detail} action={{ label: "Retry connection", onClick: onRetry }} />
            ) : apiState.kind === "loading" ? (
              <StatePanel kind="loading" title="Loading Portal" detail="Checking the local service connection." />
            ) : destination.kind === "admin" && !hasAdmin ? (
              <StatePanel kind="denied" title="Administration is restricted" detail="Your account does not have permission to open this area." action={{ label: "Return to Home", onClick: () => setDestination({ kind: "home" }) }} />
            ) : destination.kind === "admin" ? (
              destination.page === "Identity & Access" ? <><AdminUsersPanel /><AdminGovernancePanel /></> :
              <section className="page-heading">
                <div>
                  <p className="eyebrow">ADMINISTRATION</p>
                  <h2>{destination.page}</h2>
                  <p className="muted-copy">Live data and controls will appear after their authorized provider is connected.</p>
                </div>
                <StatePanel kind="empty" title="No live data connected" detail="This view does not use sample infrastructure or account data." action={{ label: "Retry connection", onClick: onRetry }} />
              </section>
            ) : destination.kind === "workspaces" ? (
              <section className="page-heading">
                <div>
                  <p className="eyebrow">PERSONAL WORKSPACE DIRECTORY</p>
                  <h2>Workspaces</h2>
                  <p className="muted-copy">Create, arrange and open your saved workspaces. Your changes are private to your account.</p>
                </div>
                {workspaces.length === 0 ? (
                  <StatePanel kind="empty" title="No workspaces yet" detail="Your Home remains available while you create your first workspace." />
                ) : (
                  <WorkspaceDirectory workspaces={workspaces} selectedWorkspaceId={selectedWorkspaceId} onSelect={(id) => {
                    const workspace = workspaces.find((item) => item.id === id);
                    return workspace ? openWorkspace(workspace) : Promise.resolve();
                  }} onAction={onWorkspaceAction} />
                )}
              </section>
            ) : (
              <section className="home-canvas">
                <div className="home-welcome">
                  <div>
                    <p className="eyebrow">PERSONAL WORKSPACE</p>
                    <h2>{activeWorkspace}</h2>
                    <p className="muted-copy">Your workspace is ready for authorized applications and elements.</p>
                  </div>
                  <span className="workspace-badge"><Home size={15} aria-hidden="true" />{destination.kind === "home" ? "Default workspace" : "Saved workspace"}</span>
                </div>
                {workspaceError && <StatePanel kind="error" title="Could not open application" detail={workspaceError} />}
                {selectedWorkspace && <WorkspaceCanvas workspace={workspaceDraft?.workspaceId === selectedWorkspace.id
                  ? { ...selectedWorkspace, layout: workspaceDraft.layout }
                  : selectedWorkspace} applications={applications} editing={workspaceEditing} onLayoutChange={(layout) => {
                    if (workspaceEditing) setWorkspaceDraft({ workspaceId: selectedWorkspace.id, layout });
                  }} onSave={saveWorkspaceEdit} onCancel={cancelWorkspaceEdit} />}
              </section>
            )}
          </main>
        </div>
      </div>

      {isAuthenticated && <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <Button intent="nav" aria-current={destination.kind === "home" ? "page" : undefined} onClick={() => { void openHome(); }}>
          <Home size={18} aria-hidden="true" /><span>Home</span>
        </Button>
        <Button intent="nav" aria-current={destination.kind === "workspaces" || destination.kind === "workspace" ? "page" : undefined} onClick={() => setDestination({ kind: "workspaces" })}>
          <Layers3 size={18} aria-hidden="true" /><span>Workspaces</span>
        </Button>
        {hasAdmin && <Button intent="nav" aria-current={destination.kind === "admin" ? "page" : undefined} onClick={() => setDestination({ kind: "admin", page: "Overview" })}>
          <Shield size={18} aria-hidden="true" /><span>Admin</span>
        </Button>}
      </nav>}

      {searchOpen && (
        <div className="overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setSearchOpen(false)}>
          <section className="command-dialog" role="dialog" aria-modal="true" aria-labelledby="command-title" onKeyDown={(event) => trapDialogKeys(event, () => setSearchOpen(false))}>
            <div className="command-heading">
              <h2 id="command-title"><Command size={17} aria-hidden="true" />Search Portal</h2>
              <Button intent="quiet" size="icon" aria-label="Close search" onClick={() => setSearchOpen(false)}><X size={18} /></Button>
            </div>
            <label className="visually-hidden" htmlFor="portal-search">Search workspaces and navigation</label>
            <input id="portal-search" autoFocus placeholder="Search workspaces and navigation" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
            <div className="command-results">
              {visibleSearchItems.map((item) => (
                <button key={item.label} data-search-item={item.label} onClick={() => { item.onSelect(); setSearchOpen(false); }}>
                  <Search size={15} aria-hidden="true" /><span>{item.label}</span><ChevronRight size={15} aria-hidden="true" />
                </button>
              ))}
              {visibleSearchItems.length === 0 && <p role="status">No navigation results</p>}
            </div>
          </section>
        </div>
      )}

      {notificationsOpen && (
        <div className="overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setNotificationsOpen(false)}>
          <section className="notice-dialog" role="dialog" aria-modal="true" aria-labelledby="notice-title" onKeyDown={(event) => trapDialogKeys(event, () => setNotificationsOpen(false))}>
            <div className="command-heading">
              <h2 id="notice-title"><Bell size={17} aria-hidden="true" />Notifications</h2>
              <Button intent="quiet" size="icon" aria-label="Close notifications" onClick={() => setNotificationsOpen(false)}><X size={18} /></Button>
            </div>
            <StatePanel kind="empty" title="No notifications" detail="Authorized application notifications will appear here." />
          </section>
        </div>
      )}

      {accountOpen && (
        <div className="account-menu" role="menu" aria-label="Account menu">
          <p>{session.username}</p>
          <Button intent="quiet" onClick={toggleTheme}>{theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}Switch theme</Button>
          <Button intent="quiet" onClick={onSignOut}>Sign out</Button>
          <Button intent="quiet" onClick={() => setAccountOpen(false)}>Close menu</Button>
        </div>
      )}
    </div>
  );
}
