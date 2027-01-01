const app = document.querySelector("#app");
const request = async (url, options) => {
  if (options?.method && options.method.toUpperCase() !== "GET" && !navigator.onLine) {
    return { response: new Response(JSON.stringify({ error: "Offline; reconnect before saving changes." }), { status: 503, headers: { "content-type": "application/json" } }), body: { error: "Offline; reconnect before saving changes." } };
  }
  let response;
  try { response = await fetch(url, options); } catch {
    return { response: new Response(JSON.stringify({ error: "Portal is unavailable; reconnect before retrying." }), { status: 503, headers: { "content-type": "application/json" } }), body: { error: "Portal is unavailable; reconnect before retrying." } };
  }
  let body = {};
  try {
    body = await response.json();
  } catch {}
  return { response, body };
};

function renderLogin(message = "") {
  app.innerHTML = `<main class="login"><div class="login-card"><div class="brand"><img class="brand-wordmark" src="/assets/brand/wordmark.svg" alt="HaNix"></div><p class="eyebrow">CONTROL PLANE</p><h1>Sign in</h1><p class="muted">Use your HaNix administrator account.</p>${message ? `<p class="error" role="alert">${message}</p>` : ""}<form id="login-form"><label>Username<input name="username" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Continue</button></form></div></main>`;
  document
    .querySelector("#login-form")
    .addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = await request("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(event.target))),
      });
      if (!result.response.ok)
        return renderLogin("Invalid username or password.");
      const identity = await request("/api/me");
      if (identity.body.mustChange) return renderPasswordChange();
      startShell(identity.body);
    });
  request("/api/providers").then((result) => {
    if (!result.response.ok || !result.body.length) return;
    const form = document.querySelector("#login-form");
    const section = document.createElement("div");
    section.className = "provider-login";
    result.body.forEach((provider) => { const link = document.createElement("a"); link.href = `/api/oidc/${provider.id}/start`; link.textContent = `Continue with ${provider.name}`; section.append(link); });
    form.after(section);
  });
}

function renderPasswordChange() {
  app.innerHTML = `<main class="login"><div class="login-card"><div class="brand"><img class="brand-wordmark" src="/assets/brand/wordmark.svg" alt="HaNix"></div><p class="eyebrow">FIRST SIGN IN</p><h1>Set your password</h1><p class="muted">Choose at least 12 characters before continuing.</p><form id="password-form"><label>New password<input name="password" type="password" minlength="12" autocomplete="new-password" required autofocus></label><p id="password-feedback" class="error" role="alert" hidden></p><button type="submit">Save password</button></form></div></main>`;
  document
    .querySelector("#password-form")
    .addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target;
      const button = form.querySelector("button[type=submit]");
      const feedback = form.querySelector("#password-feedback");
      button.disabled = true;
      button.textContent = "Saving…";
      const result = await request("/api/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          password: new FormData(form).get("password"),
        }),
      });
      if (!result.response.ok) {
        feedback.textContent = result.body.error || "Unable to save the password.";
        feedback.hidden = false;
        button.disabled = false;
        button.textContent = "Save password";
        return;
      }
      startShell((await request("/api/me")).body);
    });
}

function formatBytes(value) {
  if (!Number.isFinite(value)) return "unknown";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1; }
  return `${amount.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function startShell(user) {
  const uiIcon = (name) => `<svg class="ui-icon" aria-hidden="true"><use href="/assets/ui/sprite.svg#${name}"></use></svg>`;
  const workspaceStorageScope = encodeURIComponent(String(user.id ?? user.username));
  const activeWorkspaceStorageKey = `hanix-active-workspace:${workspaceStorageScope}`;
  const workspaceEditStorageKey = (id) => `hanix-workspace-edit:${workspaceStorageScope}:${id}`;
  app.innerHTML = `<aside class="sidebar"><div class="brand"><img class="brand-mark" src="/assets/brand/mark.svg" alt=""><img class="brand-wordmark" src="/assets/brand/wordmark.svg" alt="HaNix"><button id="collapse" aria-label="Collapse sidebar" title="Collapse sidebar">${uiIcon("panel-left-close")}</button></div><nav aria-label="Primary navigation"><div class="home-navigation"><button class="active" data-view="home" title="Home">${uiIcon("house")}<span>Home</span></button><button id="home-apps-toggle" aria-expanded="false" aria-controls="home-app-list" aria-label="Expand authorized apps" title="Expand authorized apps">${uiIcon("chevron-down")}</button><div id="home-app-list" role="group" aria-label="Authorized apps" hidden></div></div><div class="sidebar-home-tools"><button type="button" data-home-search-toggle aria-label="Search applications" title="Search applications">${uiIcon("search")}<span>Search</span></button><input type="search" data-home-search placeholder="Search applications" aria-label="Search applications" hidden><button type="button" data-home-notifications aria-label="Notification settings" title="Notification settings">${uiIcon("bell")}<span>Notifications</span></button></div><button data-view="workspaces" title="Workspaces">${uiIcon("layers")}<span>Workspaces</span></button><div id="workspace-nav" class="workspace-nav"></div><button data-view="status" title="Cluster status">${uiIcon("activity")}<span>Cluster status</span></button>${user.role === "administrator" ? `<button data-view="admin" title="Administration">${uiIcon("settings")}<span>Administration</span></button>` : ""}</nav><div class="account"><button id="home-edit-sidebar" class="sidebar-editor-launch" type="button" data-home-edit aria-pressed="false" aria-label="Edit workspace" title="Edit workspace" hidden>${uiIcon("pencil")}<span>Edit workspace</span></button><div class="sidebar-home-edit-actions" hidden></div><button id="workspace-edit-sidebar" class="sidebar-editor-launch workspace-edit-launch" type="button" aria-label="Edit workspace" title="Edit workspace" hidden>${uiIcon("pencil")}<span>Edit workspace</span></button><button id="theme" aria-label="Toggle theme" title="Toggle theme">◐ <span>Theme</span></button><button id="profile" aria-label="Open profile" title="Open profile">${uiIcon("circle-user-round")}<span>${user.username}</span></button><button id="logout" aria-label="Sign out" title="Sign out">${uiIcon("log-out")}<span>Sign out</span></button></div></aside><main class="workspace"><section id="view"></section><section id="apps" hidden></section><div id="frame-parking" hidden aria-hidden="true"></div></main><dialog id="notification-settings" class="home-element-picker" aria-labelledby="notification-settings-title"><h2 id="notification-settings-title">Notifications</h2><p class="muted">Service health stays available in the Home widget. Push notices contain no app names or account data.</p><p data-push-status role="status">Checking notification support…</p><div class="home-picker-actions"><button type="button" data-push-enable hidden>Enable push</button><button type="button" data-push-test hidden>Send test notification</button><button type="button" data-push-disable hidden>Disable this device</button><button type="button" data-push-close>Close</button></div></dialog>`;
  const networkStatus = document.createElement("div");
  networkStatus.className = "network-status";
  networkStatus.setAttribute("role", "status");
  networkStatus.hidden = true;
  app.prepend(networkStatus);
  const updateNetworkStatus = () => {
    networkStatus.hidden = navigator.onLine;
    networkStatus.textContent = navigator.onLine ? "" : "Offline. Live telemetry is unavailable and changes will not be saved until you reconnect.";
  };
  window.addEventListener("online", updateNetworkStatus);
  window.addEventListener("offline", updateNetworkStatus);
  updateNetworkStatus();
  const view = document.querySelector("#view");
  const apps = document.querySelector("#apps");
  const frameParking = document.querySelector("#frame-parking");
  const opened = new Map();
  const workspaceFrames = new Map();
  let sessionActive = true;
  let workspaceState = { groups: [], workspaces: [] };
  let workspaceLoadSequence = 0;
  let selectedWorkspace = null;
  let workspaceEditing = false;
  let workspaceToolboxOpen = false;
  let workspaceDraft = null;
  let workspaceFullscreenElementId = null;
  let workspaceFullscreenDismissedElementId = null;
  let workspaceSelectedElementId = null;
  let workspaceRestoreDismissed = false;
  let cancelWorkspaceSnap = null;
  window.addEventListener("keydown", (event) => { if (event.key === "Escape") cancelWorkspaceSnap?.(); });
  let preferences = {};
  let applicationDirectory = [];
  let registryIconAssets = new Map();
  const isPortalCatalogEntry = (item) => item?.registryId === "hanix-portal";
  let preferencesLoaded = false;
  let applicationDirectoryLoaded = false;
  let homeDesktopLoaded = false;
  let homeEditing = false;
  let homeDraft = null;
  let homeEditingLayoutKey = "homeDesktop";
  let preferredSidebarCollapsed = false;
  let homePickerKind = "app";
  let homeConfiguredIndex = -1;
  let draggedHomeIndex = -1;
  let homeInspectorCategory = "all";
  const usesMobileLayout = () => window.matchMedia("(max-width: 700px)").matches;
  const homeLayoutKey = () => usesMobileLayout() ? "homeMobileDesktop" : "homeDesktop";
  const stackForMobile = (layout) => {
    let nextRow = 0;
    const ordered = [...layout].sort((a, b) => a.y - b.y || a.x - b.x);
    return ordered.map((element) => {
      const maxHeight = Math.max(1, Math.floor(37 / ordered.length));
      const h = Math.max(1, Math.min(Number(element.h) || 1, maxHeight));
      const stacked = { ...element, x: 0, y: nextRow, w: 12, h };
      nextRow += h;
      return stacked;
    });
  };
  const savedHomeLayout = (key = homeLayoutKey()) => {
    if (Array.isArray(preferences[key])) return preferences[key];
    const desktop = Array.isArray(preferences.homeDesktop) ? preferences.homeDesktop : [];
    return key === "homeMobileDesktop" ? stackForMobile(desktop) : desktop;
  };
  const homeDraftLayout = () => homeDraft?.[homeDraft.editLayoutKey] ?? savedHomeLayout(homeEditingLayoutKey);
  const workspaceLayoutKey = (workspace = selectedWorkspace, forEditing = false) => usesMobileLayout() && (forEditing || Array.isArray(workspace?.mobileLayout)) ? "mobileLayout" : "layout";
  const currentWorkspaceLayout = (workspace = selectedWorkspace) => {
    if (usesMobileLayout()) return Array.isArray(workspace?.mobileLayout) ? workspace.mobileLayout : stackForMobile(workspace?.layout ?? []);
    return workspace?.layout ?? [];
  };
  const draftWorkspaceLayout = () => workspaceDraft?.[workspaceDraft.editLayoutKey] ?? currentWorkspaceLayout();
  function findCanvasPosition(layout, width, height, mobile = usesMobileLayout()) {
    const paneWidth = mobile ? 12 : width;
    for (let y = 0; y <= Math.min(36, 48 - height); y++) {
      for (let x = 0; x <= 12 - paneWidth; x++) {
        const overlaps = layout.some((item) => x < item.x + item.w && x + paneWidth > item.x && y < item.y + item.h && y + height > item.y);
        if (!overlaps) return { x, y, w: paneWidth, h: height };
      }
    }
    return null;
  }
  let mobileBreakpointActive = usesMobileLayout();
  window.addEventListener("resize", () => {
    const next = usesMobileLayout();
    if (next === mobileBreakpointActive) return;
    mobileBreakpointActive = next;
    if (!homeEditing && !view.hidden && document.querySelector("#home-desktop-elements")) renderHomeDesktop();
    if (!workspaceEditing && selectedWorkspace) renderWorkspace("workspaces");
  });
  const collapsedFolders = new Set();
  const pushStatus = () => document.querySelector("[data-push-status]");
  const setPushStatus = (message) => { if (pushStatus()) pushStatus().textContent = message; };
  let pushConfiguration = null;
  const pushBytes = (value) => {
    const bytes = value.replaceAll("-", "+").replaceAll("_", "/");
    return Uint8Array.from(atob(bytes.padEnd(Math.ceil(bytes.length / 4) * 4, "=")), (character) => character.charCodeAt(0));
  };
  const refreshPushSettings = async () => {
    const enable = document.querySelector("[data-push-enable]");
    const test = document.querySelector("[data-push-test]");
    const disable = document.querySelector("[data-push-disable]");
    if (!enable || !test || !disable) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushStatus("This browser does not support push; service notices remain available in the Home widget.");
      enable.hidden = test.hidden = disable.hidden = true;
      return;
    }
    const configResult = await request("/api/push/config");
    if (!configResult.response.ok || !configResult.body.enabled) {
      setPushStatus("Push delivery is not configured. Service notices remain available in the Home widget.");
      enable.hidden = test.hidden = disable.hidden = true;
      return;
    }
    pushConfiguration = configResult.body;
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    const storedResult = await request("/api/push/subscription");
    const enabled = Boolean(subscription && storedResult.response.ok && storedResult.body.count > 0);
    enable.hidden = enabled || Notification.permission === "denied";
    test.hidden = disable.hidden = !enabled;
    setPushStatus(enabled
      ? "Push notifications are enabled on this device."
      : Notification.permission === "denied"
        ? "Notifications are blocked in browser settings. You can keep using the in-app service notices."
        : storedResult.body.count > 0
          ? "Push is enabled on another device; enable it here to register this device."
          : "Push is off. Enable it to receive generic notices when authorized app health changes.");
  };
  const enablePush = async () => {
    if (!navigator.onLine) { setPushStatus("Reconnect before enabling push notifications."); return; }
    try {
      const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
      if (permission !== "granted") { await refreshPushSettings(); return; }
      const configResult = await request("/api/push/config");
      if (!configResult.response.ok || !configResult.body.enabled || !configResult.body.publicKey) throw new Error("Push delivery is not configured.");
      pushConfiguration = configResult.body;
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushBytes(pushConfiguration.publicKey) });
      const saved = await request("/api/push/subscription", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
      if (!saved.response.ok) { await subscription.unsubscribe(); throw new Error(saved.body.error || "The notification subscription could not be saved."); }
      setPushStatus("Push notifications are enabled on this device.");
      await refreshPushSettings();
    } catch (error) { setPushStatus(error.message || "Push notifications could not be enabled."); }
  };
  const disablePush = async () => {
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const removed = await request("/api/push/subscription", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
        if (!removed.response.ok) throw new Error(removed.body.error || "The notification subscription could not be removed.");
        await subscription.unsubscribe();
      }
      setPushStatus("Push notifications are disabled on this device.");
      await refreshPushSettings();
    } catch (error) { setPushStatus(error.message || "Push notifications could not be disabled."); }
  };
  const parkWorkspaceFrames = () => {
    document.querySelectorAll("#workspace-editor iframe[data-workspace-frame], #home-desktop-elements iframe[data-workspace-frame]").forEach((frame) => frameParking.append(frame));
  };
  const formatClockTime = (date = new Date()) => new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  const widgetTimer = setInterval(() => {
    const now = new Date();
    document.querySelectorAll("[data-widget-clock]").forEach((target) => { target.textContent = formatClockTime(now); });
    document.querySelectorAll("[data-widget-date]").forEach((target) => { target.textContent = now.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" }); });
  }, 1000);
  window.addEventListener("pagehide", () => clearInterval(widgetTimer), { once: true });
  const render = (name, { skipWorkspaceLoad = false } = {}) => {
    parkWorkspaceFrames();
    if (name !== "home" && homeEditing) {
      homeEditing = false; homeDraft = null;
      document.querySelector("#home-edit-sidebar").setAttribute("aria-pressed", "false");
      document.querySelector("#home-edit-sidebar").setAttribute("aria-label", "Edit workspace");
      document.querySelector("#home-edit-sidebar").title = "Edit workspace";
      document.querySelector("#home-edit-sidebar span").textContent = "Edit workspace";
      document.querySelector(".sidebar-home-edit-actions").hidden = true;
      document.querySelector(".sidebar-home-edit-actions").replaceChildren();
    }
    if (name !== "workspaces" || !selectedWorkspace) workspaceFullscreenElementId = null;
    view.hidden = false;
    apps.hidden = true;
    view.classList.toggle("workspace-canvas-page", name === "workspaces" && Boolean(selectedWorkspace));
    view.classList.toggle("workspace-app-fullscreen", name === "workspaces" && Boolean(selectedWorkspace && workspaceFullscreenElementId));
    const workspaceEditButton = document.querySelector("#workspace-edit-sidebar");
    workspaceEditButton.hidden = name !== "workspaces" || !selectedWorkspace;
    document.querySelector("#home-edit-sidebar").hidden = name !== "home";
    workspaceEditButton.setAttribute("aria-pressed", String(name === "workspaces" && workspaceEditing && workspaceToolboxOpen));
    workspaceEditButton.title = workspaceEditing && workspaceToolboxOpen ? "Close workspace tools" : "Edit workspace";
    workspaceEditButton.setAttribute("aria-label", "Edit workspace");
    view.innerHTML =
        name === "status"
        ? `<div class="page-heading"><p class="eyebrow">OPERATIONS</p><h1>Cluster status</h1><p id="status-live-state" class="muted">Connecting to live telemetry…</p></div><div class="card"><p class="eyebrow">NODES</p><div id="status-cards" class="status-grid" aria-live="polite">Loading…</div></div><div class="card"><p class="eyebrow">INFRASTRUCTURE</p><div id="infra-cards" class="status-grid" aria-live="polite">Loading…</div></div><div class="card"><p class="eyebrow">APPLICATIONS</p><div id="app-status-cards" class="status-grid" aria-live="polite">Loading…</div></div><div id="snapshot" hidden aria-live="polite"></div>`
        : name === "admin"
          ? `<div class="page-heading"><p class="eyebrow">CONTROL</p><h1>Administration</h1></div><div class="card admin-card"><p class="eyebrow">LIVE FLEET</p><section id="fleet-overview" aria-live="polite">Loading current node and service observations…</section><h2>Application placement</h2><section id="fleet-operations" aria-live="polite">Loading controller operations…</section><p class="eyebrow">USER ADMINISTRATION</p><h2>Create user</h2><form id="user-form"><label>Username<input name="username" required></label><label>Temporary password<input name="password" type="password" minlength="12" required></label><label>Role<select name="role"><option>viewer</option><option>operator</option><option>administrator</option></select></label><button>Create user</button></form><p class="eyebrow">APPLICATION DIRECTORY</p><h2>Register application</h2><form id="app-form"><label>Name<input name="name" required></label><label>Description<input name="description"></label><label>URL<input name="url" type="url" required></label><label>Source<select name="source"><option value="custom">Custom URL</option><option value="hanix-registry">HaNix registry</option><option value="kubernetes">Kubernetes endpoint</option></select></label><label>Mode<select name="mode"><option value="embedded">Embedded</option><option value="external">External link</option></select></label><label>Icon<input name="icon" value="grid"></label><label><input name="monitor" type="checkbox"> Monitor availability</label><button>Save application</button></form><h2>Access group</h2><form id="group-form"><label>Name<input name="name" required></label><label>Role<select name="role"><option>viewer</option><option>operator</option><option>administrator</option></select></label><button>Save group</button></form><p id="admin-feedback" class="muted" role="status"></p><h2>Users</h2><pre id="users">Loading…</pre><h2>Groups</h2><pre id="groups">Loading…</pre><h2>Applications</h2><pre id="admin-apps">Loading…</pre><h2>Audit log</h2><pre id="audit">Loading…</pre></div>`
          : name === "profile"
            ? `<div class="page-heading"><p class="eyebrow">PERSONAL SETTINGS</p><h1>Profile</h1></div><div class="card"><h2>${user.username}</h2><label class="setting-row">Recent apps<select id="home-layout"><option value="cards">Cards</option><option value="list">Compact list</option></select></label><button id="profile-logout">Sign out</button><p id="profile-feedback" class="muted" role="status"></p></div>`
            : name === "workspaces"
              ? `<div class="page-heading"><p class="eyebrow">PERSONAL DESKTOP</p><h1>Workspaces</h1><p class="muted">Arrange apps and tools into saved workspaces.</p></div><div id="workspace-controls" class="workspace-controls"></div><div id="workspace-editor"></div>`
      : `<div class="home-dashboard-top"><section class="home-recent card" aria-labelledby="home-recent-title"><h2 id="home-recent-title">Applications</h2><div id="home-recent-apps" class="app-grid"></div></section></div><section class="home-desktop" aria-label="Home desktop"><div class="home-editor-layout"><div class="home-canvas"><div id="home-desktop-elements" class="workspace-elements"></div><p id="home-desktop-feedback" class="muted" role="status"></p></div><aside id="home-inspector" class="home-inspector" aria-label="Home elements" hidden><div class="home-inspector-heading"><h2>Edit Home</h2><p>Arrange authorized applications and widgets on your Home canvas.</p><div class="home-inspector-actions"><button type="button" data-home-add-element>+ Add element</button><button type="button" data-home-edit>Cancel edits</button><button type="button" data-home-save>Save layout</button></div></div><div class="home-inspector-tabs" role="tablist" aria-label="Home editor"><button type="button" role="tab" aria-selected="true" data-inspector-tab="elements">Elements</button><button type="button" role="tab" aria-selected="false" data-inspector-tab="layout">Layout</button></div><label class="home-inspector-search">Search elements<input id="home-inspector-search" type="search" placeholder="Search elements…" autocomplete="off"></label><div id="home-inspector-elements" class="home-inspector-content"></div><div id="home-inspector-layout" class="home-inspector-content" hidden><p class="muted">Clear the draft layout.</p><button type="button" data-home-empty>Start empty</button></div></aside></div></section><dialog id="home-element-picker" class="home-element-picker"><form id="home-element-form"><h2>Add to Home desktop</h2><label id="home-app-choice">Application<select name="appId" required></select></label><label id="home-widget-choice" hidden>Widget<select name="widgetType"><option value="clock">Clock</option><option value="notifications">HaNix service notifications</option><option value="rss">RSS feed</option><option value="calendar">Calendar</option><option value="grafana">Approved Grafana panel</option></select></label><label id="home-widget-url-choice" hidden>HTTPS URL<input name="url" type="url" autocomplete="url"></label><div class="home-picker-actions"><button type="button" data-home-cancel>Cancel</button><button type="submit">Save</button></div><p class="muted">Embedded apps open directly in the browser and keep their own frame security rules.</p></form></dialog>`;
    if (name === "home") {
      homeEditing = false;
      const edit = document.querySelector("#home-edit-sidebar"); edit.setAttribute("aria-pressed", "false"); edit.setAttribute("aria-label", "Edit workspace"); edit.title = "Edit workspace"; edit.querySelector("span").textContent = "Edit workspace";
    }
    if (name === "status") refresh();
    if (name === "admin") loadAdmin();
    if (name === "home") loadApps();
    if (name === "workspaces") { loadApps(); if (!skipWorkspaceLoad) loadWorkspaces(); }
    if (name === "profile") {
      document.querySelector("#profile-logout")?.addEventListener("click", () => document.querySelector("#logout").click());
      const layout = document.querySelector("#home-layout");
      if (layout) layout.value = preferences.homeLayout || "cards";
    }
  };
  const clearWorkspaceDraftState = (workspaceId) => {
    if (workspaceId !== undefined && workspaceId !== null) sessionStorage.removeItem(workspaceEditStorageKey(workspaceId));
  };
  const persistWorkspaceViewState = () => {
    if (!selectedWorkspace) return;
    sessionStorage.setItem(activeWorkspaceStorageKey, String(selectedWorkspace.id));
    const key = workspaceEditStorageKey(selectedWorkspace.id);
    if (!workspaceEditing || !workspaceDraft) {
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(key, JSON.stringify({
      workspaceId: String(selectedWorkspace.id),
      baseUpdatedAt: selectedWorkspace.updatedAt,
      toolboxOpen: workspaceToolboxOpen,
      selectedElementId: workspaceSelectedElementId,
      draft: workspaceDraft,
    }));
  };
  const restoreWorkspaceViewState = (workspace) => {
    if (!workspace) return;
    workspaceEditing = false;
    workspaceToolboxOpen = false;
    workspaceDraft = null;
    workspaceSelectedElementId = null;
    const key = workspaceEditStorageKey(workspace.id);
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      const layoutKey = saved?.draft?.editLayoutKey;
      if (saved?.workspaceId !== String(workspace.id) || saved.baseUpdatedAt !== workspace.updatedAt
        || !["layout", "mobileLayout"].includes(layoutKey) || !Array.isArray(saved.draft[layoutKey])) {
        sessionStorage.removeItem(key);
        return;
      }
      workspaceEditing = true;
      workspaceToolboxOpen = saved.toolboxOpen === true;
      workspaceDraft = saved.draft;
      workspaceSelectedElementId = typeof saved.selectedElementId === "string" ? saved.selectedElementId : null;
    } catch {
      sessionStorage.removeItem(key);
    }
  };
  const remember = (item) => {
    const key = `hanix-recent-apps:${user.username}`;
    let stored = [];
    try { stored = JSON.parse(localStorage.getItem(key) || "[]"); } catch {}
    const entries = (Array.isArray(stored) ? stored : []).filter(
      (entry) => String(entry?.id) !== String(item.id),
    );
    entries.unshift(item);
    localStorage.setItem(key, JSON.stringify(entries.slice(0, 5)));
    renderRecentApps();
  };
  const externalAppFallback = (item) => {
    const panel = document.createElement("section");
    panel.className = "app-frame-message";
    panel.setAttribute("role", "status");
    const heading = document.createElement("h2"); heading.textContent = `${item.name} opens separately`;
    const explanation = document.createElement("p"); explanation.textContent = "This app is not configured for in-portal embedding. Its frame security policy stays in effect.";
    const link = document.createElement("a"); link.className = "app-frame-open"; link.href = item.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = `Open ${item.name}`;
    panel.append(heading, explanation, link);
    return panel;
  };
  const openApp = (item) => {
    view.hidden = true;
    apps.hidden = false;
    let entry = opened.get(item.id);
    if (!entry) {
      const frame = item.mode === "embedded" ? document.createElement("iframe") : externalAppFallback(item);
      if (item.mode === "embedded") {
        frame.src = `/api/apps/${item.id}/frame`;
        frame.title = item.name;
        frame.className = "app-frame";
        frame.dataset.appId = item.id;
      }
      entry = { frame, toolbar: document.createElement("div") };
      entry.toolbar.className = "frame-toolbar";
      entry.toolbar.innerHTML = item.mode === "embedded"
        ? `<strong></strong><span class="frame-status">Loading…</span><button class="frame-reload">Reload</button><button class="frame-close">Close</button>`
        : `<strong></strong><span class="frame-status">Not configured for embedding</span><button class="frame-close">Close</button>`;
      entry.toolbar.querySelector("strong").textContent = item.name;
      if (item.mode === "embedded") {
        frame.addEventListener("load", () => { entry.toolbar.querySelector(".frame-status").textContent = "Loaded"; });
        frame.addEventListener("error", () => { entry.toolbar.querySelector(".frame-status").textContent = "Unavailable"; });
        entry.toolbar.querySelector(".frame-reload").addEventListener("click", () => {
          frame.src = frame.src;
          entry.toolbar.querySelector(".frame-status").textContent = "Loading…";
        });
      }
      entry.toolbar
        .querySelector(".frame-close")
        .addEventListener("click", () => {
          frame.remove();
          entry.toolbar.remove();
          opened.delete(item.id);
          render("home");
        });
      opened.set(item.id, entry);
      apps.append(entry.toolbar, frame);
    }
    opened.forEach((active) => {
      active.frame.hidden = active !== entry;
      active.toolbar.hidden = active !== entry;
    });
    remember(item);
  };
  async function refresh() {
    const result = await request("/api/status");
    const liveState = document.querySelector("#status-live-state");
    if (!result.response.ok) { if (liveState) liveState.textContent = "Telemetry unavailable; retaining the last observation and retrying."; return; }
    window.hanixStatusAt = Date.now();
    if (liveState) liveState.textContent = `Live telemetry connected · observed ${new Date().toLocaleTimeString()}`;
    const target = document.querySelector("#snapshot");
    if (target) {
      target.textContent = JSON.stringify(result.body, null, 2);
      const cards = document.querySelector("#status-cards");
      if (cards) cards.replaceChildren(...(result.body.nodes || []).map((node) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = `status-card ${node.state}`;
        card.setAttribute("aria-expanded", "false");
        card.innerHTML = `<strong></strong><span></span><small hidden></small>`;
        card.querySelector("strong").textContent = node.hostname ? `${node.hostname} · ${node.endpoint}` : node.endpoint;
        card.querySelector("span").textContent = node.role ? `${node.state} · ${node.role}` : node.state;
        const metrics = node.cpuPercent == null ? "CPU unavailable" : `CPU ${node.cpuPercent.toFixed(1)}% · memory available ${formatBytes(node.memoryBytes)} · disk free ${formatBytes(node.diskBytes)}`;
        const applications = Object.entries(node.applications || {}).map(([name, app]) => `${name}: ${app.status}${app.ready ? " / ready" : ""}`).join("; ") || "no app observations";
        const units = Object.entries(node.units || {}).map(([name, unit]) => `${name}: ${unit.activeState || unit.status || "unknown"}${unit.subState ? `/${unit.subState}` : ""}`).join("; ") || "no unit observations";
        const uptime = node.uptimeSeconds == null ? "uptime unavailable" : `uptime ${Math.floor(node.uptimeSeconds / 3600)}h`;
        const platform = `${node.os || "OS unknown"} · revision ${node.systemRevision || "unknown"}`;
        const network = node.network ? `network RX ${formatBytes(node.network.bytesReceived)} / TX ${formatBytes(node.network.bytesSent)} · interfaces ${Object.keys(node.network.interfaces || {}).join(", ")}` : "network unavailable";
        card.querySelector("small").textContent = `Source: ${node.source || "unknown"}. ${metrics}; uptime ${uptime}; applications ${applications}; units ${units}. ${platform}. ${network}. Observed ${node.observedAtIso || "unknown"}.`;
        card.addEventListener("click", () => { const expanded = card.getAttribute("aria-expanded") === "true"; card.setAttribute("aria-expanded", String(!expanded)); card.querySelector("small").hidden = expanded; });
        return card;
      }));
      const infra = document.querySelector("#infra-cards");
      if (infra) {
        const members = result.body.etcd?.members || [];
        const owner = (result.body.nodes || []).find((node) => Object.values(node.applications || {}).some((app) => app.ready));
        const revisions = (result.body.nodes || []).filter((node) => node.systemRevision).map((node) => `${node.endpoint}: ${node.systemRevision}`).join("; ");
        infra.replaceChildren(...[
          ["etcd quorum", `${members.length} members`, `Cluster ${result.body.etcd?.header?.cluster_id || "unknown"}`],
          ["leader", result.body.etcd?.header?.member_id ? "observed" : "unknown", "Leader identity is supplied by the etcd observation"],
          ["agents", `${(result.body.nodes || []).filter((node) => node.state === "available").length} reporting`, "Resource and managed-unit observations are published by the node agents"],
          ["controller", (result.body.nodes || []).find((node) => node.role === "master" && members.some((member) => member.name === node.hostname))?.hostname || "unknown", `Available master role and etcd membership; applied Nix revisions: ${revisions || "unavailable"}`],
          ["shared storage", (result.body.nodes || []).some((node) => node.storage?.mounted) ? "mounted" : "unknown", (result.body.nodes || []).filter((node) => node.storage).map((node) => `${node.endpoint}: ${node.storage.mounted ? `${formatBytes(node.storage.freeBytes)} free of ${formatBytes(node.storage.totalBytes)}` : "not mounted"}`).join("; ") || "NFS/ZFS capacity is not exposed by the current safe API"],
          ["ZFS pools", (result.body.nodes || []).flatMap((node) => node.pools || []).length ? ((result.body.nodes || []).flatMap((node) => node.pools || []).every((pool) => pool.health === "ONLINE") ? "healthy" : "degraded") : "unknown", (result.body.nodes || []).flatMap((node) => (node.pools || []).map((pool) => `${node.endpoint}/${pool.name}: ${pool.health}, ${formatBytes(pool.freeBytes)} free of ${formatBytes(pool.sizeBytes)}`)).join("; ") || "ZFS pool data unavailable"],
          ["Caddy / VIP", owner ? `healthy · ${owner.endpoint}` : "unknown", "A fresh ready registry-managed app identifies an active VIP upstream"],
        ].map(([name, value, detail]) => { const card = document.createElement("button"); card.type = "button"; card.className = "status-card available"; card.setAttribute("aria-expanded", "false"); card.innerHTML = `<strong>${name}</strong><span>${value}</span><small hidden>${detail}</small>`; card.addEventListener("click", () => { const expanded = card.getAttribute("aria-expanded") === "true"; card.setAttribute("aria-expanded", String(!expanded)); card.querySelector("small").hidden = expanded; }); return card; }));
      }
      const appCards = document.querySelector("#app-status-cards");
      if (appCards) { const apps = await request("/api/apps"); appCards.replaceChildren(...(Array.isArray(apps.body) ? apps.body : []).map((item) => { const card = document.createElement("button"); card.type = "button"; const state = item.registryManaged ? item.health : item.monitor ? "monitored" : "configured"; card.className = `status-card ${state === "healthy" ? "available" : state === "configured" ? "available" : "degraded"}`; card.innerHTML = `<strong></strong><span></span><small hidden></small>`; card.querySelector("strong").textContent = item.name; card.querySelector("span").textContent = item.registryManaged ? `${state}${item.nodeId ? ` · ${item.nodeId}` : ""}` : state; card.querySelector("small").textContent = `${item.source} · ${item.mode}${item.registryManaged ? ` · generation ${item.generation ?? "none"}` : " · custom URL"}`; card.addEventListener("click", () => { const expanded = card.getAttribute("aria-expanded") === "true"; card.setAttribute("aria-expanded", String(!expanded)); card.querySelector("small").hidden = expanded; }); return card; })); }
      if (!target.isConnected) return;
    }
  }
  window.hanixRefreshStatus = refresh;
  async function loadAdmin() {
    const records = await Promise.all(
      [
        "/api/admin/users",
        "/api/admin/groups",
        "/api/apps",
        "/api/admin/audit",
        "/api/admin/fleet",
      ].map((endpoint) => request(endpoint)),
    );
    if (!sessionActive) return;
    const data = records[4].body || {};
    ["users", "groups", "admin-apps", "audit"].forEach((id, index) => {
      const target = document.querySelector(`#${id}`);
      if (target)
        target.textContent = JSON.stringify(records[index].body, null, 2);
    });
    const fleet = document.querySelector("#fleet-status") || Object.assign(document.createElement("pre"), { id: "fleet-status" });
    fleet.textContent = JSON.stringify(records[4].body, null, 2);
    if (!fleet.parentElement) { const heading = document.createElement("h2"); heading.textContent = "Fleet groups and nodes"; document.querySelector(".admin-card").append(heading, fleet); }
    const overview = document.querySelector("#fleet-overview");
    if (overview) {
      overview.replaceChildren();
      const quorum = data.members?.length ? (data.etcdHealth?.quorum === true ? "quorum healthy" : data.etcdHealth?.quorum === false ? "quorum unavailable" : "quorum unknown") : "membership unavailable";
      const summary = document.createElement("p");
      summary.textContent = `Cluster state: ${data.state || "unknown"} · etcd: ${quorum} · members observed ${data.etcdHealth?.observedMembers ?? "unknown"} · required ${data.etcdHealth?.requiredMembers ?? "unknown"}`;
      overview.append(summary);
      const grid = document.createElement("div");
      grid.className = "status-grid";
      for (const node of data.nodes || []) {
        const card = document.createElement("article");
        card.className = `status-card ${node.state === "available" ? "available" : "unknown"}`;
        const heading = document.createElement("strong");
        heading.textContent = node.hostname || node.endpoint || "Node";
        const role = document.createElement("span");
        role.textContent = `${node.state || "unknown"} · ${node.role || "role unknown"}`;
        const detail = document.createElement("small");
        const apps = Object.entries(node.applications || {}).map(([name, app]) => `${name}: ${app.status || "unknown"}${app.ready ? " ready" : ""}`).join("; ") || "No managed app observations";
        const units = Object.entries(node.units || {}).map(([name, unit]) => `${name}: ${unit.activeState || "unknown"}/${unit.subState || "unknown"}`).join("; ") || "No service unit observations";
        const storage = node.storage ? `${node.storage.mounted ? "mounted" : "not mounted"} · ${formatBytes(node.storage.freeBytes)} free of ${formatBytes(node.storage.totalBytes)}` : "storage observation unavailable";
        const pools = (node.pools || []).map((pool) => `${pool.name}: ${pool.health || "unknown"}`).join("; ") || "pool health unavailable";
        detail.textContent = `CPU ${Number.isFinite(node.cpuPercent) ? `${node.cpuPercent.toFixed(1)}%` : "unknown"} · memory available ${formatBytes(node.memoryBytes)} · disk free ${formatBytes(node.diskBytes)} · ${storage} · ${pools}. Apps: ${apps}. Units: ${units}. Observed ${node.observedAtIso || "unknown"}.`;
        card.append(heading, role, detail);
        grid.append(card);
      }
      overview.append(grid);
    }
    const operations = document.querySelector("#fleet-operations");
    if (operations) {
      operations.replaceChildren();
      const apps = (records[2].body || []).filter((item) => item.registryManaged);
      if (!apps.length) {
        operations.textContent = "No registry managed application ownership is currently observable.";
      } else {
        for (const item of apps) {
          const row = document.createElement("div");
          row.className = "fleet-operation-row";
          const description = document.createElement("p");
          description.textContent = `${item.name} · ${item.health || "unknown"}${item.nodeId ? ` · owner ${item.nodeId}` : " · no current owner"}${item.generation ? ` · generation ${item.generation}` : ""}${item.routeRequired ? ` · ingress ${item.ready ? "ready" : "unavailable"}` : " · no VIP ingress declared"}`;
          const eligible = Array.isArray(item.eligibleNodes) ? item.eligibleNodes : [];
          const target = document.createElement("select");
          target.setAttribute("aria-label", `Target node for ${item.name}`);
          target.add(new Option("Choose eligible target", ""));
          for (const node of eligible) target.add(new Option(node, node));
          const move = document.createElement("button");
          move.type = "button";
          move.textContent = "Move application";
          move.disabled = eligible.length === 0 || data.state !== "available" || data.etcdHealth?.quorum !== true;
          const status = document.createElement("p");
          status.className = "muted";
          status.setAttribute("role", "status");
          move.addEventListener("click", async () => {
            if (!target.value) { status.textContent = "Choose a declared eligible node."; return; }
            const node = (data.nodes || []).find((entry) => entry.nodeId === target.value);
            const observedAt = Date.parse(node?.observedAtIso || "");
            if (!node || node.state !== "available" || !Number.isFinite(observedAt) || Date.now() - observedAt < -5000 || Date.now() - observedAt > 30000) { status.textContent = "Target node has no fresh availability observation; reload the administration view."; return; }
            if (!window.confirm(`Move ${item.name} to ${target.value}? The controller will use its safe ownership handoff.`)) return;
            move.disabled = true;
            status.textContent = "Submitting confirmed move to the controller…";
            const submitted = await request("/api/admin/operations/move", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instanceId: item.registryId, targetNode: target.value, confirmed: true }) });
            if (!submitted.response.ok) { status.textContent = submitted.body.error || "Controller rejected the operation."; move.disabled = false; return; }
            const operationId = submitted.body.operationId;
            status.textContent = `Operation ${operationId}: ${submitted.body.state || "queued"}`;
            for (let attempt = 0; attempt < 60; attempt += 1) {
              await new Promise((resolve) => setTimeout(resolve, 2000));
              const latest = await request(`/api/admin/operations/${operationId}`);
              if (!latest.response.ok) { status.textContent = latest.body.error || "Operation status unavailable."; break; }
              status.textContent = `Operation ${operationId}: ${latest.body.state || "unknown"}${latest.body.reason ? ` · ${latest.body.reason}` : ""}`;
              if (["succeeded", "failed"].includes(latest.body.state)) break;
            }
            move.disabled = false;
          });
          row.append(description, target, move, status);
          operations.append(row);
        }
      }
    }
    const actionList = (id, entries, label, endpoint, method = "PATCH") => {
      const target = document.querySelector(`#${id}`);
      if (!target || !Array.isArray(entries)) return;
      if (target.nextElementSibling?.classList.contains("admin-actions")) target.nextElementSibling.remove();
      const actions = document.createElement("div");
      actions.className = "admin-actions";
      entries.forEach((entry) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `${label}: ${entry.name || entry.username}`;
        button.addEventListener("click", async () => {
          if (method === "DELETE" && !window.confirm(`Delete ${entry.name || entry.username}?`)) return;
          const payload = method === "PATCH" ? { enabled: !Boolean(entry.enabled) } : undefined;
          const result = await request(`${endpoint}/${entry.id}`, { method, headers: payload ? { "content-type": "application/json" } : undefined, body: payload ? JSON.stringify(payload) : undefined });
          feedback.textContent = result.response.ok ? "Change saved." : result.body.error || "Unable to save.";
          if (result.response.ok) loadAdmin();
        });
        actions.append(button);
        if (id === "users") {
          const access = document.createElement("details");
          access.className = "admin-access-editor";
          const summary = document.createElement("summary");
          summary.textContent = `Edit access: ${entry.username}`;
          const form = document.createElement("form");
          const role = document.createElement("select");
          role.name = "role";
          ["viewer", "operator", "administrator"].forEach((value) => role.add(new Option(value, value, false, value === entry.role)));
          const roleLabel = document.createElement("label"); roleLabel.textContent = "Role"; roleLabel.append(role);
          const groups = document.createElement("select"); groups.name = "groupIds"; groups.multiple = true;
          records[1].body.forEach((group) => groups.add(new Option(group.name, group.id, false, String(group.userIds || "").split(",").includes(String(entry.id)))));
          const groupLabel = document.createElement("label"); groupLabel.textContent = "Access groups"; groupLabel.append(groups);
          const save = document.createElement("button"); save.type = "submit"; save.textContent = "Save user access";
          form.append(roleLabel, groupLabel, save);
          form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const result = await request(`${endpoint}/${entry.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: role.value, groupIds: [...groups.selectedOptions].map((item) => Number(item.value)) }) });
            feedback.textContent = result.response.ok ? "User access saved." : result.body.error || "Unable to save access.";
            if (result.response.ok) loadAdmin();
          });
          access.append(summary, form); actions.append(access);
        }
        if (id === "groups") {
          const access = document.createElement("details");
          access.className = "admin-access-editor";
          const summary = document.createElement("summary"); summary.textContent = `Edit group: ${entry.name}`;
          const form = document.createElement("form");
          const name = document.createElement("input"); name.name = "name"; name.required = true; name.value = entry.name;
          const nameLabel = document.createElement("label"); nameLabel.textContent = "Name"; nameLabel.append(name);
          const role = document.createElement("select"); role.name = "role";
          ["viewer", "operator", "administrator"].forEach((value) => role.add(new Option(value, value, false, value === entry.role)));
          const roleLabel = document.createElement("label"); roleLabel.textContent = "Role"; roleLabel.append(role);
          const selector = (field, labelText, items, selected) => { const select = document.createElement("select"); select.name = field; select.multiple = true; items.forEach((item) => select.add(new Option(item.name || item.username, item.id, false, selected.includes(String(item.id))))); const label = document.createElement("label"); label.textContent = labelText; label.append(select); return select; };
          const users = selector("userIds", "Members", records[0].body, String(entry.userIds || "").split(",").filter(Boolean));
          const apps = selector("appIds", "Granted applications", records[2].body, String(entry.appIds || "").split(",").filter(Boolean));
          const save = document.createElement("button"); save.type = "submit"; save.textContent = "Save group access";
          form.append(nameLabel, roleLabel, users, apps, save);
          form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const result = await request(`${endpoint}/${entry.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.value, role: role.value, userIds: [...users.selectedOptions].map((item) => Number(item.value)), appIds: [...apps.selectedOptions].map((item) => Number(item.value)) }) });
            feedback.textContent = result.response.ok ? "Group access saved." : result.body.error || "Unable to save group access.";
            if (result.response.ok) loadAdmin();
          });
          access.append(summary, form); actions.append(access);
        }
        if (id === "users") {
          const reset = document.createElement("button");
          reset.type = "button";
          reset.textContent = `Reset password: ${entry.username}`;
          reset.addEventListener("click", async () => {
            const password = window.prompt("Temporary password (12+ characters):");
            if (!password) return;
            const result = await request(`/api/admin/users/${entry.id}/password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
            feedback.textContent = result.response.ok ? "Password reset; user must change it." : result.body.error || "Unable to reset password.";
          });
          actions.append(reset);
        }
      });
      target.after(actions);
    };
    actionList("users", records[0].body, "Toggle", "/api/admin/users");
    actionList("groups", records[1].body.filter((group) => group.name !== "administrators"), "Delete", "/api/admin/groups", "DELETE");
    actionList("admin-apps", records[2].body, "Delete", "/api/admin/apps", "DELETE");
    const feedback = document.querySelector("#admin-feedback");
    document.querySelector("#provider-form")?.remove();
    const providerForm = document.createElement("form");
    providerForm.id = "provider-form";
    providerForm.innerHTML = '<h2>Identity provider</h2><label>Name<input name="name" required></label><label>Issuer URL<input name="issuer" type="url" required></label><label>Client ID<input name="client_id" required></label><label>Redirect URI<input name="redirect_uri" type="url" required></label><label>SOPS secret reference<input name="secret_ref" required></label><label><input name="enabled" type="checkbox"> Enabled</label><button>Save provider</button><pre id="providers">Loading…</pre>';
    document.querySelector(".admin-card").append(providerForm);
    const providers = await request("/api/admin/providers");
    document.querySelector("#providers").textContent = JSON.stringify(providers.body, null, 2);
    const addGroupSelector = (formId) => {
      const form = document.querySelector(formId);
      if (!form) return;
      let label = form.querySelector("[name=groupIds]")?.closest("label");
      let select = label?.querySelector("select");
      if (!select) {
        label = document.createElement("label");
        label.textContent = "Access groups";
        select = document.createElement("select");
        select.name = "groupIds";
        select.multiple = true;
        label.append(select);
        form.insertBefore(label, form.lastElementChild);
      }
      const selected = new Set([...select.selectedOptions].map((option) => option.value));
      select.replaceChildren();
      select.multiple = true;
      records[1].body.forEach((group) => select.add(new Option(group.name, group.id, false, selected.has(String(group.id)))));
    };
    addGroupSelector("#user-form");
    addGroupSelector("#app-form");
    const submit = async (event, endpoint) => {
      event.preventDefault();
      const formData = new FormData(event.target);
      const values = Object.fromEntries(formData);
      values.groupIds = formData.getAll("groupIds").map(Number);
      const result = await request(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(values),
      });
      feedback.textContent = result.response.ok
        ? "Saved."
        : result.body.error || "Unable to save.";
      if (result.response.ok) loadAdmin();
    };
    providerForm.addEventListener("submit", (event) => submit(event, "/api/admin/providers"));
    document
      .querySelector("#app-form")
      .addEventListener("submit", (event) => submit(event, "/api/admin/apps"));
    document
      .querySelector("#group-form")
      .addEventListener("submit", (event) =>
        submit(event, "/api/admin/groups"),
      );
    document
      .querySelector("#user-form")
      .addEventListener("submit", (event) => submit(event, "/api/admin/users"));
  }
  async function loadApps() {
    const result = await request("/api/apps");
    if (!result.response.ok || !sessionActive) return;
    const directory = result.body.filter((item) => item.launchable !== false && !isPortalCatalogEntry(item));
    if (!registryIconAssets.size) {
      try {
        const assets = await fetch("/assets/manifest.json", { cache: "no-store" }).then((response) => response.ok ? response.json() : null);
        registryIconAssets = new Map((assets?.registryIcons ?? []).map((item) => [item.id, item]));
      } catch { registryIconAssets = new Map(); }
    }
    if (!sessionActive) return;
    applicationDirectory = directory;
    applicationDirectoryLoaded = true;
    if (preferencesLoaded) {
      const authorizedIds = new Set(directory.map((item) => Number(item.id)));
      const cleanedPreferences = { ...preferences };
      let changed = false;
      for (const key of ["homeDesktop", "homeMobileDesktop"]) {
        if (!Array.isArray(preferences[key])) continue;
        cleanedPreferences[key] = preferences[key].filter((element) => element.type !== "app" || authorizedIds.has(Number(element.appId)));
        changed ||= cleanedPreferences[key].length !== preferences[key].length;
      }
      if (changed) {
        const cleaned = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(cleanedPreferences) });
        if (!sessionActive) return;
        if (cleaned.response.ok) preferences = cleaned.body;
      }
    }
    const target = document.querySelector("#home-app-list");
    if (!sessionActive || !target) return;
    target.replaceChildren();
    directory.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button"; button.innerHTML = '<span class="app-icon" aria-hidden="true"></span><span></span>';
      button.firstElementChild.replaceWith(createAppIcon(item));
      button.lastElementChild.textContent = item.name;
      button.title = item.name;
      button.addEventListener("click", () => openApp(item));
      target.append(button);
    });
    renderRecentApps();
    if (preferencesLoaded) await ensureHomeDesktop();
  }
  function createAppIcon(item) {
    const icon = document.createElement("span");
    icon.className = "app-icon";
    icon.setAttribute("aria-hidden", "true");
    const asset = registryIconAssets.get(String(item.registryId ?? ""));
    const catalogPath = document.body.classList.contains("light") ? item.lightIcon : item.icon;
    const iconPath = typeof catalogPath === "string" && /^\/assets\/(?:apps|brand)\/(?:light\/)?[a-z0-9-]+\.svg$/.test(catalogPath)
      ? catalogPath
      : (document.body.classList.contains("light") ? asset?.lightIcon : asset?.icon);
    if (!iconPath) {
      icon.textContent = item.icon === "grid" ? "▦" : (item.icon || "▦");
      return icon;
    }
    const image = document.createElement("img");
    image.alt = "";
    image.decoding = "async";
    image.src = iconPath;
    image.addEventListener("error", () => { image.remove(); icon.textContent = "▦"; }, { once: true });
    icon.append(image);
    return icon;
  }
  async function ensureHomeDesktop() {
    if (!preferencesLoaded || !applicationDirectoryLoaded || !document.querySelector("#home-desktop-elements")) return;
    if (homeDesktopLoaded) {
      const allowedIds = new Set(applicationDirectory.map((item) => Number(item.id)));
      const savedLayout = Array.isArray(preferences.homeDesktop) ? preferences.homeDesktop : [];
      const authorizedLayout = savedLayout.filter((element) => element.type !== "app" || allowedIds.has(Number(element.appId)));
      if (authorizedLayout.length !== savedLayout.length) {
        const cleaned = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...preferences, homeDesktop: authorizedLayout }) });
        if (cleaned.response.ok) preferences = cleaned.body;
      }
      renderHomeDesktop();
      return;
    }
    homeDesktopLoaded = true;
    const allowedIds = new Set(applicationDirectory.map((item) => Number(item.id)));
    if (Array.isArray(preferences.homeDesktop)) {
      const safeLayout = preferences.homeDesktop.filter((element) => element.type !== "app" || allowedIds.has(Number(element.appId)));
      if (safeLayout.length !== preferences.homeDesktop.length) {
        const cleaned = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...preferences, homeDesktop: safeLayout }) });
        if (cleaned.response.ok) preferences = cleaned.body;
      }
    }
    if (!Array.isArray(preferences.homeDesktop)) {
      const layout = [{ id: "home-clock", type: "widget", widgetType: "clock", config: {}, x: 0, y: 0, w: 6, h: 3 }];
      const result = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...preferences, homeDesktop: layout }) });
      if (result.response.ok) preferences = result.body;
      else {
        preferences.homeDesktop = layout;
        const feedback = document.querySelector("#home-desktop-feedback");
        if (feedback) feedback.textContent = result.body.error || "Home layout could not be saved yet.";
      }
    }
    renderHomeDesktop();
  }
  async function saveHomeDesktop(layout) {
    if (homeEditing) { homeDraft = { ...homeDraft, [homeDraft.editLayoutKey]: layout }; renderHomeDesktop(); return true; }
    const result = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...preferences, [homeLayoutKey()]: layout }) });
    const feedback = document.querySelector("#home-desktop-feedback");
    if (!result.response.ok) {
      if (feedback) feedback.textContent = result.body.error || "Home desktop could not be saved.";
      return false;
    }
    preferences = result.body;
    if (feedback) feedback.textContent = "Home desktop saved to your account.";
    renderHomeDesktop();
    return true;
  }
  function openHomePicker(kind, selection = {}) {
    const dialog = document.querySelector("#home-element-picker");
    const appChoice = document.querySelector("#home-app-choice");
    const widgetChoice = document.querySelector("#home-widget-choice");
    const urlChoice = document.querySelector("#home-widget-url-choice");
    if (!dialog || !appChoice || !widgetChoice || !urlChoice) return;
    homePickerKind = kind;
    appChoice.hidden = kind !== "app";
    widgetChoice.hidden = kind !== "widget";
    const appSelect = appChoice.querySelector("select");
    appSelect.replaceChildren(...applicationDirectory.filter((item) => item.launchable !== false).map((item) => new Option(`${item.name} · opens in portal`, item.id)));
    if (selection.appId) appSelect.value = String(selection.appId);
    appSelect.required = kind === "app";
    const widgetType = widgetChoice.querySelector("select");
    widgetType.disabled = false;
    if (selection.widgetType) widgetType.value = selection.widgetType;
    widgetType.required = kind === "widget";
    const needsUrl = kind === "widget" && ["rss", "calendar", "grafana"].includes(widgetType.value);
    urlChoice.hidden = !needsUrl;
    urlChoice.querySelector("input").required = needsUrl && widgetType.value !== "calendar";
    urlChoice.querySelector("input").value = "";
    if (kind === "app" && !applicationDirectory.length) {
      document.querySelector("#home-desktop-feedback").textContent = "There are no authorized apps to pin yet.";
      return;
    }
    dialog.querySelector("h2").textContent = kind === "app" ? "Add an application" : "Add a widget";
    dialog.showModal();
  }
  function renderRecentApps() {
    const target = document.querySelector("#home-recent-apps");
    if (!target) return;
    target.replaceChildren();
    if (!applicationDirectory.length) {
      const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = "No applications are currently available to your account."; target.append(empty);
      return;
    }
    applicationDirectory.forEach((item) => {
      const button = document.createElement("button"); button.type = "button"; button.className = "app-tile recent-app-tile";
      const icon = createAppIcon(item);
      const name = document.createElement("strong"); name.textContent = item.name;
      button.append(icon, name); button.title = homeEditing ? `Add ${item.name} to Home` : `Open ${item.name}`;
      button.addEventListener("click", async () => {
        if (!homeEditing) return openApp(item);
        const layout = structuredClone(homeDraftLayout());
        const existing = layout.find((element) => element.type === "app" && Number(element.appId) === Number(item.id));
        if (existing) { document.querySelector(`[data-home-element="${CSS.escape(existing.id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
        const position = findCanvasPosition(layout, 6, 4);
        if (!position) { document.querySelector("#home-desktop-feedback").textContent = "The Home canvas is full. Remove an element or make room first."; return; }
        layout.push({ id: `home-app-${crypto.randomUUID().slice(0, 8)}`, type: "app", appId: Number(item.id), ...position });
        await saveHomeDesktop(layout);
      });
      target.append(button);
    });
  }
  function renderHomeDesktop() {
    const target = document.querySelector("#home-desktop-elements");
    if (!target) return;
    const activeLayout = homeEditing ? homeDraftLayout() : savedHomeLayout();
    const layout = Array.isArray(activeLayout) ? activeLayout : [];
    target.replaceChildren();
    if (!layout.length) {
      const empty = document.createElement("p"); empty.className = "home-desktop-empty"; empty.textContent = "Your Home workspace is empty. Choose + Add element while editing to get started."; target.append(empty);
      return;
    }
    layout.forEach((element, index) => {
      const appItem = element.type === "app" ? applicationDirectory.find((item) => Number(item.id) === element.appId) : null;
      if (element.type === "app" && !appItem) return;
      const label = element.type === "app" ? appItem?.name ?? "App unavailable" : ({ clock: "Clock", notifications: "Service notifications", rss: "RSS", calendar: "Calendar", grafana: "Grafana panel", cluster: "Cluster status" }[element.widgetType] ?? "Widget");
      const layoutSource = homeDraftLayout;
      const pane = renderCanvasPane(element, index, {
        directory: applicationDirectory, grid: target, editing: homeEditing, indexAttribute: "homeIndex", getLayout: layoutSource,
        commit: saveHomeDesktop, label, className: `home-desktop-pane${element.type === "app" ? " home-embedded-app" : ""}`, rowHeight: 70,
        onAction: async (action, itemIndex, item) => {
          if (action === "configure") { openHomeWidgetConfig(itemIndex, item); return; }
          const updated = applyCanvasAction(layoutSource(), itemIndex, action);
          await saveHomeDesktop(updated);
        },
        renderContent: (content, item) => {
          if (item.type === "app" && appItem) renderAppContent(item, content, appItem, `home:${item.id}`);
          else if (item.type === "app") { const unavailable = document.createElement("p"); unavailable.className = "muted"; unavailable.textContent = "This app is no longer available to your account."; content.append(unavailable); }
          else renderWidgetContent(item, content, applicationDirectory);
        },
      });
      pane.dataset.homeElement = element.id;
      target.append(pane);
    });
  }
  function renderWidgetContent(element, content, directory) {
    if (element.widgetType === "clock") {
      content.innerHTML = '<div class="clock-widget"><span data-widget-date></span><time data-widget-clock></time><span>Local time</span></div>';
      const clock = content.querySelector("[data-widget-clock]");
      if (clock) clock.textContent = formatClockTime();
      const date = content.querySelector("[data-widget-date]");
      if (date) date.textContent = new Date().toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
      return;
    }
    if (element.widgetType === "cluster") {
      const loading = document.createElement("p"); loading.className = "muted"; loading.textContent = "Loading live cluster telemetry…"; content.append(loading);
      request("/api/status").then(({ response, body }) => {
        if (!content.isConnected) return;
        content.replaceChildren();
        const heading = document.createElement("strong"); heading.textContent = `Cluster ${body.state || "unknown"}`;
        const nodes = document.createElement("div"); nodes.className = "home-cluster-nodes";
        (response.ok && Array.isArray(body.nodes) ? body.nodes : []).forEach((node) => {
          const row = document.createElement("div"); row.className = "home-cluster-node";
          const name = document.createElement("strong"); name.textContent = node.hostname || node.endpoint || "Node";
          const status = document.createElement("span"); status.className = "home-cluster-status"; status.dataset.state = String(node.state || "unknown").toLowerCase(); status.textContent = node.state === "available" ? "Online" : node.state || "Unknown";
          const metrics = document.createElement("span"); metrics.className = "home-cluster-metrics";
          const readings = [];
          if (Number.isFinite(Number(node.cpuPercent))) readings.push(`CPU ${Math.round(Number(node.cpuPercent))}%`);
          const memoryUsed = Number(node.memoryBytes); const memoryTotal = Number(node.memoryTotalBytes);
          if (Number.isFinite(memoryUsed) && Number.isFinite(memoryTotal) && memoryTotal > 0) readings.push(`RAM ${Math.round(memoryUsed / memoryTotal * 100)}%`);
          metrics.textContent = readings.length ? readings.join(" · ") : "Resource metrics unavailable";
          row.append(name, status, metrics); nodes.append(row);
        });
        if (!response.ok || !body.nodes?.length) { const unavailable = document.createElement("p"); unavailable.className = "muted"; unavailable.textContent = "Live node telemetry is unavailable."; nodes.append(unavailable); }
        content.append(heading, nodes);
      });
      return;
    }
    if (element.widgetType === "notifications") {
      const alerts = directory.filter((item) => item.registryManaged && item.health !== "healthy");
      const heading = document.createElement("strong"); heading.textContent = "Service notifications";
      const list = document.createElement("ul"); list.className = "notification-list";
      if (!alerts.length) { const item = document.createElement("li"); item.textContent = "No reported HaNix app warnings."; list.append(item); }
      for (const item of alerts) { const entry = document.createElement("li"); entry.textContent = `${item.name}: ${item.health || "unknown"}${item.nodeId ? ` on ${item.nodeId}` : ""}`; list.append(entry); }
      content.append(heading, list);
      return;
    }
    if (["rss", "calendar"].includes(element.widgetType)) {
      if (!element.config?.url) {
        if (element.widgetType === "calendar") { renderLocalCalendar(content); return; }
        const empty = document.createElement("div"); empty.className = "widget-empty";
        const title = document.createElement("strong"); title.textContent = "RSS updates";
        const detail = document.createElement("p"); detail.textContent = "Add an HTTPS feed in edit mode to see its current entries.";
        empty.append(title, detail); content.append(empty); return;
      }
      const loading = document.createElement("p"); loading.className = "muted"; loading.textContent = `Loading ${element.widgetType}…`; content.append(loading);
      loadRemoteWidget(element, content);
      return;
    }
    if (element.widgetType === "grafana") {
      const frame = document.createElement("iframe"); frame.src = element.config.url; frame.title = "Approved Grafana panel"; frame.loading = "lazy"; frame.referrerPolicy = "no-referrer"; frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups"); content.append(frame);
      return;
    }
    const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = "This widget type is not supported."; content.append(empty);
  }
  function renderLocalCalendar(content, month = new Date()) {
    const year = month.getFullYear(); const monthIndex = month.getMonth();
    const firstWeekday = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
    const days = new Date(year, monthIndex + 1, 0).getDate();
    const today = new Date();
    const header = document.createElement("div"); header.className = "home-calendar-heading";
    const title = document.createElement("strong"); title.textContent = month.toLocaleDateString([], { month: "long", year: "numeric" });
    const controls = document.createElement("div"); controls.className = "home-calendar-controls";
    for (const [delta, label] of [[-1, "Previous month"], [1, "Next month"]]) {
      const button = document.createElement("button"); button.type = "button"; button.setAttribute("aria-label", label); button.textContent = delta < 0 ? "‹" : "›";
      button.addEventListener("click", () => renderLocalCalendar(content, new Date(year, monthIndex + delta, 1))); controls.append(button);
    }
    header.append(title, controls);
    const grid = document.createElement("div"); grid.className = "home-calendar-grid"; grid.setAttribute("role", "grid");
    for (const label of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) { const weekday = document.createElement("span"); weekday.className = "weekday"; weekday.textContent = label; weekday.setAttribute("role", "columnheader"); grid.append(weekday); }
    for (let cell = 0; cell < Math.ceil((firstWeekday + days) / 7) * 7; cell++) {
      const date = cell - firstWeekday + 1; const day = document.createElement("span"); day.setAttribute("role", "gridcell");
      if (date > 0 && date <= days) { day.textContent = String(date); if (year === today.getFullYear() && monthIndex === today.getMonth() && date === today.getDate()) day.className = "today"; }
      else { day.setAttribute("aria-hidden", "true"); }
      grid.append(day);
    }
    const body = document.createElement("div"); body.className = "home-calendar-body";
    const agenda = document.createElement("section"); agenda.className = "home-calendar-agenda";
    const agendaTitle = document.createElement("strong"); agendaTitle.textContent = `Today · ${today.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}`;
    const agendaEmpty = document.createElement("p"); agendaEmpty.className = "muted"; agendaEmpty.textContent = "Add an iCalendar feed in edit mode to see upcoming events.";
    agenda.append(agendaTitle, agendaEmpty); body.append(grid, agenda);
    content.replaceChildren(header, body);
  }
  function openHomeWidgetConfig(index, element) {
    const dialog = document.querySelector("#home-element-picker");
    const appChoice = document.querySelector("#home-app-choice"); const widgetChoice = document.querySelector("#home-widget-choice"); const urlChoice = document.querySelector("#home-widget-url-choice");
    if (!dialog || !widgetChoice || !urlChoice) return;
    homePickerKind = "configure-widget"; homeConfiguredIndex = index;
    appChoice.hidden = true; widgetChoice.hidden = false; widgetChoice.querySelector("select").value = element.widgetType; widgetChoice.querySelector("select").disabled = true;
    const needsUrl = ["rss", "calendar", "grafana"].includes(element.widgetType);
    urlChoice.hidden = !needsUrl; const input = urlChoice.querySelector("input"); input.required = needsUrl && element.widgetType !== "calendar"; input.value = element.config?.url ?? "";
    dialog.querySelector("h2").textContent = `Configure ${element.widgetType}`;
    dialog.showModal();
  }
  function swapHomePositions(layout, firstIndex, secondIndex) {
    const first = layout[firstIndex]; const second = layout[secondIndex];
    for (const key of ["x", "y", "w", "h"]) [first[key], second[key]] = [second[key], first[key]];
    [layout[firstIndex], layout[secondIndex]] = [layout[secondIndex], layout[firstIndex]];
  }
  function bindTouchReorder(pane, index, indexAttribute, getLayout, commit) {
    const header = pane.querySelector(":scope > header");
    if (!header) return;
    header.style.touchAction = "none";
    header.addEventListener("pointerdown", (start) => {
      if (start.pointerType === "mouse" || start.button !== 0 || start.target.closest("button,a,input,select")) return;
      start.preventDefault();
      try { header.setPointerCapture(start.pointerId); } catch {}
      let targetIndex = index;
      const move = (event) => {
        const hovered = document.elementFromPoint(event.clientX, event.clientY)?.closest(".workspace-pane");
        if (!hovered || hovered.parentElement !== pane.parentElement) return;
        const nextIndex = Number(hovered.dataset[indexAttribute]);
        if (Number.isInteger(nextIndex) && nextIndex >= 0 && nextIndex !== index) targetIndex = nextIndex;
      };
      const finish = async (event) => {
        header.removeEventListener("pointermove", move);
        header.removeEventListener("pointerup", finish);
        header.removeEventListener("pointercancel", finish);
        if (event.type === "pointercancel" || targetIndex === index) return;
        const layout = structuredClone(getLayout());
        if (!layout[index] || !layout[targetIndex]) return;
        swapHomePositions(layout, index, targetIndex);
        await commit(layout);
      };
      header.addEventListener("pointermove", move);
      header.addEventListener("pointerup", finish);
      header.addEventListener("pointercancel", finish);
    });
  }
  function applyCanvasAction(layout, index, action, maxRows = 48) {
    const updated = structuredClone(layout);
    const current = updated[index];
    if (!current) return updated;
    if (action === "remove") updated.splice(index, 1);
    if (action === "up" && index > 0) swapHomePositions(updated, index, index - 1);
    if (action === "down" && index < updated.length - 1) swapHomePositions(updated, index, index + 1);
    if (action === "smaller") { current.w = Math.max(1, current.w - 1); current.h = Math.max(1, current.h - 1); }
    if (action === "larger") { current.w = Math.min(12 - current.x, current.w + 1); current.h = Math.min(maxRows - current.y, current.h + 1); }
    if (action === "half") { current.x = current.x < 6 ? 0 : 6; current.w = 6; current.h = Math.max(8, current.h); if (current.type === "app") current.displayMode = "half"; }
    if (action === "full") { current.x = 0; current.y = 0; current.w = 12; current.h = maxRows; if (current.type === "app") current.displayMode = "canvas"; }
    if (action === "title-bar") current.showTitleBar = current.showTitleBar === false;
    return updated;
  }
  function workspaceSnapBounds(target) {
    const bounds = usesMobileLayout() ? {
      full: { x: 0, y: 0, w: 12, h: 8 },
      "left-half": { x: 0, y: 0, w: 12, h: 4 }, "right-half": { x: 0, y: 4, w: 12, h: 4 },
      "left-third": { x: 0, y: 0, w: 12, h: 3 }, "center-third": { x: 0, y: 3, w: 12, h: 2 }, "right-third": { x: 0, y: 5, w: 12, h: 3 },
      "top-left": { x: 0, y: 0, w: 12, h: 2 }, "top-right": { x: 0, y: 2, w: 12, h: 2 },
      "bottom-left": { x: 0, y: 4, w: 12, h: 2 }, "bottom-right": { x: 0, y: 6, w: 12, h: 2 },
    } : {
      full: { x: 0, y: 0, w: 12, h: 8 },
      "left-half": { x: 0, y: 0, w: 6, h: 8 }, "right-half": { x: 6, y: 0, w: 6, h: 8 },
      "left-third": { x: 0, y: 0, w: 4, h: 8 }, "center-third": { x: 4, y: 0, w: 4, h: 8 }, "right-third": { x: 8, y: 0, w: 4, h: 8 },
      "top-left": { x: 0, y: 0, w: 6, h: 4 }, "top-right": { x: 6, y: 0, w: 6, h: 4 },
      "bottom-left": { x: 0, y: 4, w: 6, h: 4 }, "bottom-right": { x: 6, y: 4, w: 6, h: 4 },
    };
    return bounds[target] ?? null;
  }
  function applyWorkspaceSnap(layout, index, target) {
    const next = structuredClone(layout);
    const bounds = workspaceSnapBounds(target);
    if (!bounds || !next[index]) return null;
    const overlap = next.some((item, peerIndex) => peerIndex !== index && bounds.x < item.x + item.w && bounds.x + bounds.w > item.x && bounds.y < item.y + item.h && bounds.y + bounds.h > item.y);
    if (overlap) return null;
    Object.assign(next[index], bounds);
    if (next[index].type === "app") next[index].displayMode = target === "full" ? "canvas" : target.includes("half") ? "half" : "grid";
    return next;
  }
  function renderCanvasPane(element, index, options) {
    const { grid, editing, indexAttribute, getLayout, commit, onAction, renderContent, label, fullscreen = false, allowFullscreen = false, className = "", maxRows = 48, rowHeight = 115 } = options;
    const pane = document.createElement("article");
    pane.className = `workspace-pane${element.type === "app" ? " app-pane" : ""}${editing ? " editing" : ""}${fullscreen ? " maximized" : ""}${!editing && element.showTitleBar === false && !fullscreen ? " no-title-bar" : ""}${className ? ` ${className}` : ""}`;
    pane.draggable = false;
    pane.dataset[indexAttribute] = String(index);
    pane.dataset.elementId = element.id;
    pane.style.gridColumn = fullscreen ? "1 / -1" : `${element.x + 1} / span ${element.w}`;
    pane.style.gridRow = fullscreen ? "1 / span 4" : `${element.y + 1} / span ${element.h}`;
    const showHeader = editing || element.showTitleBar !== false || fullscreen;
    const titleMarkup = element.showTitleBar === false ? "" : "<strong></strong>";
    const header = showHeader ? `<header${editing ? ' draggable="true" aria-label="Drag to arrange element" title="Drag to arrange"' : ""}>${titleMarkup}${editing ? `<div class="pane-tools"><button type="button" data-canvas-action="title-bar" aria-pressed="${element.showTitleBar !== false}" aria-label="${element.showTitleBar === false ? "Show title bar" : "Hide title bar"}">▤</button>${element.type === "widget" ? `<button type="button" data-canvas-action="configure" aria-label="Configure ${label}">⚙</button>` : ""}<button type="button" data-canvas-action="remove" aria-label="Remove element">×</button></div>` : allowFullscreen ? `<div class="pane-tools"><button type="button" data-canvas-action="fullscreen" aria-label="${fullscreen ? "Restore pane" : "Open full screen"}" title="${fullscreen ? "Restore pane" : "Open full screen"}">${fullscreen ? "↙" : "□"}</button></div>` : ""}</header>` : allowFullscreen ? `<header class="pane-control-only"><div class="pane-tools"><button type="button" data-canvas-action="fullscreen" aria-label="Open full screen" title="Open full screen">□</button></div></header>` : "";
    pane.innerHTML = `${header}<div class="pane-content"></div>`;
    const title = pane.querySelector("header strong");
    if (title) title.textContent = label;
    const content = pane.querySelector(".pane-content");
    if (editing) {
      bindTouchReorder(pane, index, indexAttribute, getLayout, commit);
      const dragHandle = document.createElement("button");
      dragHandle.type = "button"; dragHandle.className = "workspace-edit-drag-handle"; dragHandle.draggable = true; dragHandle.dataset.workspaceDragHandle = "true"; dragHandle.setAttribute("aria-label", `Drag ${label} to arrange`); dragHandle.title = "Drag to arrange"; dragHandle.textContent = "⠿";
      pane.append(dragHandle);
      const handle = document.createElement("button");
      handle.type = "button"; handle.className = "pane-resize-handle"; handle.setAttribute("aria-label", `Resize ${label}`); handle.title = "Drag to resize"; handle.textContent = "◢";
      pane.append(handle);
      handle.addEventListener("pointerdown", (event) => {
        event.preventDefault(); event.stopPropagation(); pane.draggable = false; handle.setPointerCapture(event.pointerId);
        const bounds = grid.getBoundingClientRect(); const styles = getComputedStyle(grid); const gap = Number.parseFloat(styles.columnGap) || 0; const rowGap = Number.parseFloat(styles.rowGap) || 0;
        const columnStep = (bounds.width - gap * 11) / 12 + gap; const rowStep = (Number.parseFloat(styles.gridAutoRows) || rowHeight) + rowGap;
        const startX = event.clientX; const startY = event.clientY; const startW = element.w; const startH = element.h;
        const move = (next) => { element.w = Math.max(1, Math.min(12 - element.x, startW + Math.round((next.clientX - startX) / columnStep))); element.h = Math.max(1, Math.min(maxRows - element.y, startH + Math.round((next.clientY - startY) / rowStep))); pane.style.gridColumn = `${element.x + 1} / span ${element.w}`; pane.style.gridRow = `${element.y + 1} / span ${element.h}`; };
        const end = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", end); handle.removeEventListener("pointercancel", end); pane.draggable = false; };
        handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", end); handle.addEventListener("pointercancel", end);
      });
    }
    pane.querySelectorAll("[data-canvas-action]").forEach((button) => button.addEventListener("click", () => onAction(button.dataset.canvasAction, index, element, content)));
    renderContent(content, element);
    return pane;
  }
  function renderAppContent(element, content, appItem, frameKey) {
    if (appItem.mode !== "embedded") {
      content.append(externalAppFallback(appItem));
      workspaceFrames.get(frameKey)?.remove(); workspaceFrames.delete(frameKey);
      return;
    }
    let frame = workspaceFrames.get(frameKey);
    if (frame && frame.dataset.appId !== String(appItem.id)) { frame.remove(); workspaceFrames.delete(frameKey); frame = null; }
    if (!frame) {
      frame = document.createElement("iframe"); frame.src = `/api/apps/${appItem.id}/frame`; frame.title = appItem.name; frame.loading = "eager"; frame.referrerPolicy = "no-referrer"; frame.dataset.workspaceFrame = frameKey; frame.dataset.appId = String(appItem.id);
      workspaceFrames.set(frameKey, frame);
    }
    content.append(frame);
  }
  function addHomeElement(type, { appId, widgetType, config = {} } = {}) {
    const layout = structuredClone(homeDraftLayout());
    if (type === "app" && layout.some((element) => element.type === "app" && Number(element.appId) === Number(appId))) {
      document.querySelector("#home-desktop-feedback").textContent = "That app is already on Home.";
      return;
    }
    if (layout.length >= 16) {
      document.querySelector("#home-desktop-feedback").textContent = "The Home canvas is full. Remove an element or make room first.";
      return;
    }
    const suffix = crypto.randomUUID().slice(0, 8);
    const width = type === "app" ? 6 : widgetType === "calendar" ? 8 : 6;
    const height = type === "widget" && widgetType === "calendar" ? 5 : 4;
    const position = findCanvasPosition(layout, width, height);
    if (!position) { document.querySelector("#home-desktop-feedback").textContent = "The Home canvas is full. Remove an element or make room first."; return; }
    const element = type === "app"
      ? { id: `home-app-${suffix}`, type, appId: Number(appId), ...position }
      : { id: `home-widget-${suffix}`, type: "widget", widgetType, config, ...position };
    saveHomeDesktop([...layout, element]);
  }
  function renderHomeInspector() {
    const target = document.querySelector("#home-inspector-elements");
    if (!target) return;
    const query = (document.querySelector("#home-inspector-search")?.value ?? "").trim().toLowerCase();
    const apps = applicationDirectory.filter((item) => item.launchable !== false && homeInspectorCategory !== "widgets" && `${item.name} ${item.description ?? ""}`.toLowerCase().includes(query));
    const widgetItems = [
      { type: "clock", title: "Clock", description: "Current date and time" },
      { type: "calendar", title: "Calendar", description: "Current month or a configured iCalendar feed" },
      { type: "notifications", title: "Notifications", description: "Live HaNix application warnings" },
      { type: "rss", title: "RSS", description: "Entries from an HTTPS feed" },
      { type: "cluster", title: "Cluster health", description: "Live node and service status" },
      { type: "grafana", title: "Grafana panel", description: "Administrator-approved Grafana origin" },
    ].filter((item) => homeInspectorCategory !== "applications" && `${item.title} ${item.description}`.toLowerCase().includes(query));
    target.replaceChildren();
    const categories = document.createElement("div"); categories.className = "home-inspector-categories"; categories.setAttribute("role", "group"); categories.setAttribute("aria-label", "Filter elements");
    for (const [value, label] of [["all", "All"], ["applications", "Apps"], ["widgets", "Widgets"]]) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = label; button.setAttribute("aria-pressed", String(homeInspectorCategory === value));
      button.addEventListener("click", () => { homeInspectorCategory = value; renderHomeInspector(); }); categories.append(button);
    }
    target.append(categories);
    const makeGroup = (title, items, kind) => {
      if (!items.length) return;
      const group = document.createElement("section"); group.className = "home-inspector-group";
      const heading = document.createElement("h3"); heading.textContent = title; group.append(heading);
      for (const item of items) {
        const row = document.createElement("article"); row.className = "home-inspector-item";
        const info = document.createElement("div"); info.className = "home-inspector-item-info";
        if (kind === "app") info.append(createAppIcon(item));
        else { const icon = document.createElement("span"); icon.className = "home-inspector-icon"; icon.textContent = ({ calendar: "▦", clock: "◷", notifications: "♧", rss: "◉", cluster: "◫", grafana: "▥" })[item.type] ?? "▦"; info.append(icon); }
        const labels = document.createElement("span"); labels.className = "home-inspector-item-labels";
        const name = document.createElement("strong"); name.textContent = item.name ?? item.title;
        const detail = document.createElement("small"); detail.textContent = kind === "app" ? "Opens inside HaNix Portal" : item.description;
        labels.append(name, detail); info.append(labels);
        const add = document.createElement("button"); add.type = "button"; add.textContent = "Add"; add.setAttribute("aria-label", `Add ${item.name ?? item.title}`);
        add.addEventListener("click", () => {
          if (kind === "app") return addHomeElement("app", { appId: item.id });
          if (item.type === "rss" || item.type === "grafana") return openHomePicker("widget", { widgetType: item.type });
          addHomeElement("widget", { widgetType: item.type });
        });
        row.append(info, add); group.append(row);
      }
      target.append(group);
    };
    makeGroup("Applications", apps, "app");
    makeGroup("Widgets", widgetItems, "widget");
    if (!apps.length && !widgetItems.length) { const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = query ? "No matching Home elements." : "No elements are available in this category."; target.append(empty); }
  }
  const setCollapsed = (value, persist = true) => {
    document.body.classList.toggle("collapsed", value);
    if (persist) {
      preferredSidebarCollapsed = value;
      localStorage.setItem("hanix-sidebar-collapsed", String(value));
    }
    const control = document.querySelector("#collapse");
    control.innerHTML = uiIcon(value ? "chevron-right" : "chevron-left");
    control.setAttribute("aria-label", value ? "Expand sidebar" : "Collapse sidebar");
    control.title = value ? "Expand sidebar" : "Collapse sidebar";
  };
  const setTheme = async (light, persist = true) => {
    const previous = document.body.classList.contains("light");
    document.body.classList.toggle("light", light);
    preferences.theme = light ? "light" : "dark";
    const applyThemeAssets = () => {
      const mark = document.querySelector(".brand-mark");
      const wordmark = document.querySelector(".brand-wordmark");
      if (mark) mark.src = "/assets/brand/mark.svg";
      if (wordmark) wordmark.src = "/assets/brand/wordmark.svg";
      renderRecentApps();
      const appList = document.querySelector("#home-app-list");
      appList?.querySelectorAll("button").forEach((button, index) => {
        const icon = button.querySelector(".app-icon");
        if (icon && applicationDirectory[index]) icon.replaceWith(createAppIcon(applicationDirectory[index]));
      });
    };
    applyThemeAssets();
    const pendingThemeKey = "hanix-theme-pending";
    if (persist) {
      localStorage.setItem(pendingThemeKey, preferences.theme);
      const result = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(preferences) });
      if (!result.response.ok) {
        document.body.classList.toggle("light", previous);
        preferences.theme = previous ? "light" : "dark";
        applyThemeAssets();
        localStorage.removeItem(pendingThemeKey);
        return false;
      }
      preferences = result.body;
      localStorage.removeItem(pendingThemeKey);
    }
    document.querySelector("#theme").firstChild.textContent = light
      ? "☼ "
      : "◐ ";
    return true;
  };
  document.querySelectorAll("nav button[data-view]").forEach((button) =>
    button.addEventListener("click", () => {
      workspaceRestoreDismissed = true;
      sessionStorage.removeItem(activeWorkspaceStorageKey);
      if (button.dataset.view === "workspaces") {
        selectedWorkspace = null;
        workspaceEditing = false;
        workspaceToolboxOpen = false;
        workspaceDraft = null;
        workspaceSelectedElementId = null;
      } else {
        selectedWorkspace = null;
        workspaceEditing = false;
        workspaceToolboxOpen = false;
        workspaceDraft = null;
        workspaceSelectedElementId = null;
      }
      document
        .querySelectorAll("nav button[data-view]")
        .forEach((item) => item.classList.toggle("active", item === button));
      render(button.dataset.view);
    }),
  );
  document
    .querySelector("#collapse")
    .addEventListener("click", () =>
      setCollapsed(!document.body.classList.contains("collapsed")),
    );
  document.querySelector("#workspace-edit-sidebar").addEventListener("click", () => {
    if (!selectedWorkspace) return;
    if (workspaceEditing) workspaceToolboxOpen = !workspaceToolboxOpen;
    else {
      workspaceDraft = { ...structuredClone(selectedWorkspace), editLayoutKey: workspaceLayoutKey(selectedWorkspace, true) };
      workspaceEditing = true;
      workspaceToolboxOpen = true;
      const layout = draftWorkspaceLayout();
      const selected = layout.find((item) => item.id === workspaceSelectedElementId) ?? layout.find((item) => item.type === "app");
      if (selected?.type === "app") {
        workspaceSelectedElementId = selected.id;
        workspaceFullscreenElementId = selected.id;
      }
    }
    workspaceFullscreenDismissedElementId = null;
    persistWorkspaceViewState();
    renderWorkspace("workspaces");
  });
  document
    .querySelector("#theme")
    .addEventListener("click", async () =>
      setTheme(!document.body.classList.contains("light")),
    );
  document
    .querySelector("#profile")
    .addEventListener("click", () => render("profile"));
  document.querySelector("#logout").addEventListener("click", async () => {
    sessionActive = false;
    workspaceLoadSequence += 1;
    const editPrefix = `hanix-workspace-edit:${workspaceStorageScope}:`;
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(editPrefix)) sessionStorage.removeItem(key);
    }
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) {
        await fetch("/api/push/subscription", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
        await subscription.unsubscribe();
      }
      await fetch("/api/logout", { method: "POST" });
    } catch {}
    for (const entry of opened.values()) entry.frame.remove();
    opened.clear();
    for (const frame of workspaceFrames.values()) frame.remove();
    workspaceFrames.clear();
    frameParking.replaceChildren();
    workspaceState = { groups: [], workspaces: [] };
    selectedWorkspace = null;
    workspaceDraft = null;
    preferences = {};
    applicationDirectory = [];
    preferencesLoaded = false;
    applicationDirectoryLoaded = false;
    homeDesktopLoaded = false;
    homeDraft = null;
    window.hanixRefreshStatus = undefined;
    delete window.hanixStatusAt;
    renderLogin();
  });
  document.querySelector("#home-apps-toggle").addEventListener("click", (event) => {
    const list = document.querySelector("#home-app-list");
    const expanded = list.hidden;
    list.hidden = !expanded;
    event.currentTarget.setAttribute("aria-expanded", String(expanded));
    event.currentTarget.setAttribute(
      "aria-label",
      expanded ? "Collapse authorized apps" : "Expand authorized apps",
    );
    event.currentTarget.title = expanded
      ? "Collapse authorized apps"
      : "Expand authorized apps";
    event.currentTarget.textContent = expanded ? "▴" : "▾";
  });
  app.addEventListener("change", async (event) => {
    if (event.target.id !== "home-layout") return;
    preferences.homeLayout = event.target.value;
    await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(preferences) });
    document.querySelector("#profile-feedback").textContent = "Preference saved to your account.";
  });
  app.addEventListener("click", async (event) => {
    const searchToggle = event.target.closest("[data-home-search-toggle]");
    if (searchToggle) {
      const input = document.querySelector("[data-home-search]");
      input.hidden = !input.hidden;
      if (input.hidden) { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); }
      else input.focus();
      return;
    }
    if (event.target.closest("[data-home-notifications]")) {
      const dialog = document.querySelector("#notification-settings");
      if (!dialog.open) dialog.showModal();
      await refreshPushSettings();
      return;
    }
    if (event.target.closest("[data-push-enable]")) { await enablePush(); return; }
    if (event.target.closest("[data-push-disable]")) { await disablePush(); return; }
    if (event.target.closest("[data-push-close]")) { document.querySelector("#notification-settings")?.close(); return; }
    if (event.target.closest("[data-push-test]")) {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) { setPushStatus("Enable push notifications on this device before sending a test."); await refreshPushSettings(); return; }
      const result = await request("/api/push/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
      setPushStatus(result.response.ok ? "A test notification was sent to this device." : result.body.error || "The test notification could not be sent.");
      return;
    }
    const editHome = event.target.closest("[data-home-edit]");
    if (editHome) {
      const sidebarEdit = document.querySelector("#home-edit-sidebar");
      const editing = editHome === sidebarEdit && sidebarEdit.getAttribute("aria-pressed") !== "true";
      editHome.setAttribute("aria-pressed", String(editing));
      homeEditing = editing;
      if (editing) homeEditingLayoutKey = homeLayoutKey();
      homeDraft = editing ? { editLayoutKey: homeEditingLayoutKey, [homeEditingLayoutKey]: structuredClone(savedHomeLayout(homeEditingLayoutKey)) } : null;
      sidebarEdit.setAttribute("aria-pressed", String(editing));
      sidebarEdit.title = editing ? "Cancel edits" : "Edit workspace";
      const editActions = document.querySelector(".sidebar-home-edit-actions");
      editActions.hidden = true;
      editActions.replaceChildren();
      const inspector = view.querySelector("#home-inspector");
      inspector.hidden = !editing;
      if (editing) {
        homeInspectorCategory = "all";
        view.querySelector("[data-inspector-tab=elements]").click();
        renderHomeInspector();
      }
      renderHomeDesktop();
      return;
    }
    if (event.target.closest("[data-home-save]")) {
      const result = await request("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...preferences, [homeEditingLayoutKey]: homeDraft?.[homeDraft.editLayoutKey] ?? [] }) });
      if (!result.response.ok) { const feedback = document.querySelector("#home-desktop-feedback"); if (feedback) feedback.textContent = result.body.error || "Home desktop could not be saved."; return; }
      preferences = result.body; homeDraft = null; homeEditing = false;
      const homeEdit = document.querySelector("#home-edit-sidebar"); homeEdit.setAttribute("aria-pressed", "false"); homeEdit.setAttribute("aria-label", "Edit workspace"); homeEdit.title = "Edit workspace"; homeEdit.querySelector("span").textContent = "Edit workspace";
      document.querySelector(".sidebar-home-edit-actions").hidden = true; document.querySelector(".sidebar-home-edit-actions").replaceChildren();
      view.querySelector("#home-inspector").hidden = true;
      renderHomeDesktop(); return;
    }
    if (event.target.closest("[data-home-empty]")) { homeDraft = { ...homeDraft, [homeDraft.editLayoutKey]: [] }; renderHomeDesktop(); return; }
    const inspectorTab = event.target.closest("[data-inspector-tab]");
    if (inspectorTab) {
      const elements = view.querySelector("#home-inspector-elements"); const layout = view.querySelector("#home-inspector-layout");
      const isElements = inspectorTab.dataset.inspectorTab === "elements";
      view.querySelectorAll("[data-inspector-tab]").forEach((button) => button.setAttribute("aria-selected", String(button === inspectorTab)));
      elements.hidden = !isElements; layout.hidden = isElements; view.querySelector(".home-inspector-search").hidden = !isElements;
      return;
    }
    if (event.target.closest("[data-home-add-element]")) {
      const inspector = view.querySelector("#home-inspector"); inspector.hidden = false;
      view.querySelector("#home-inspector-search")?.focus(); return;
    }
    const homeAdd = event.target.closest("[data-home-add]");
    if (homeAdd) return openHomePicker(homeAdd.dataset.homeAdd);
    if (event.target.closest("[data-home-cancel]")) return document.querySelector("#home-element-picker")?.close();
    const action = event.target.closest("[data-workspace-action]");
    if (!action) return;
    const kind = action.dataset.workspaceAction;
    if (kind === "new") await createWorkspace();
    if (kind === "folder") await createWorkspaceFolder();
    if (kind === "open") { selectedWorkspace = workspaceState.workspaces.find((item) => String(item.id) === action.dataset.id); restoreWorkspaceViewState(selectedWorkspace); workspaceFullscreenElementId = null; render("workspaces"); }
  });
  app.addEventListener("input", (event) => {
    if (!event.target.matches("[data-home-search]")) return;
    const query = event.target.value.trim().toLocaleLowerCase();
    document.querySelectorAll("#home-app-list > button, #home-recent-apps > button").forEach((button) => {
      button.hidden = query !== "" && !button.textContent.toLocaleLowerCase().includes(query);
    });
  });
  app.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches("[data-home-search]")) {
      const query = event.target.value.trim().toLocaleLowerCase();
      const match = applicationDirectory.find((item) => item.name.toLocaleLowerCase().includes(query));
      if (match) openApp(match);
      return;
    }
    if (event.key === "Escape" && event.target.matches("[data-home-search]")) {
      event.target.value = "";
      event.target.dispatchEvent(new Event("input", { bubbles: true }));
      event.target.hidden = true;
      document.querySelector("[data-home-search-toggle]").focus();
    }
  });
  app.addEventListener("change", (event) => {
    if (event.target.name !== "widgetType") return;
    const needsUrl = ["rss", "calendar", "grafana"].includes(event.target.value);
    const urlField = document.querySelector("#home-widget-url-choice");
    urlField.hidden = !needsUrl;
    urlField.querySelector("input").required = needsUrl && event.target.value !== "calendar";
  });
  app.addEventListener("input", (event) => {
    if (event.target.id === "home-inspector-search") renderHomeInspector();
  });
  document.querySelector("#view").addEventListener("dragstart", (event) => {
    const pane = event.target.closest(".home-desktop-pane[draggable=true]");
    if (!pane || !homeEditing) return;
    draggedHomeIndex = Number(pane.dataset.homeIndex);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(draggedHomeIndex));
    pane.classList.add("dragging");
  });
  document.querySelector("#view").addEventListener("dragend", (event) => {
    event.target.closest(".home-desktop-pane")?.classList.remove("dragging");
    draggedHomeIndex = -1;
  });
  document.querySelector("#view").addEventListener("dragover", (event) => {
    if (homeEditing && event.target.closest(".home-desktop-pane[draggable=true]")) event.preventDefault();
  });
  document.querySelector("#view").addEventListener("drop", async (event) => {
    const target = event.target.closest(".home-desktop-pane[draggable=true]");
    const index = Number(target?.dataset.homeIndex);
    if (!homeEditing || !target || !Number.isInteger(draggedHomeIndex) || draggedHomeIndex < 0 || draggedHomeIndex === index) return;
    event.preventDefault();
    const layout = structuredClone(homeDraftLayout());
    swapHomePositions(layout, draggedHomeIndex, index);
    await saveHomeDesktop(layout);
  });
  document.querySelector("#view").addEventListener("submit", async (event) => {
    if (event.target.id !== "home-element-form") return;
    event.preventDefault();
    const form = event.target;
    const layout = structuredClone(homeDraftLayout());
    let element;
    let config = {};
    if (homePickerKind === "app") {
      const appId = Number(new FormData(form).get("appId"));
      if (layout.some((item) => item.type === "app" && item.appId === appId)) {
        document.querySelector("#home-desktop-feedback").textContent = "That app is already on your Home desktop.";
        return;
      }
      element = { id: `home-app-${crypto.randomUUID().slice(0, 8)}`, type: "app", appId };
    } else {
      const data = new FormData(form);
      const widgetType = homePickerKind === "configure-widget" ? layout[homeConfiguredIndex]?.widgetType : String(data.get("widgetType"));
      const url = String(data.get("url") ?? "").trim();
      config = ["rss", "calendar", "grafana"].includes(widgetType) && url ? { url } : {};
      element = { id: `home-widget-${crypto.randomUUID().slice(0, 8)}`, type: "widget", widgetType, config };
    }
    if (homePickerKind === "configure-widget") {
      if (!layout[homeConfiguredIndex] || layout[homeConfiguredIndex].type !== "widget") return;
      layout[homeConfiguredIndex].config = config;
      if (await saveHomeDesktop(layout)) { document.querySelector("#home-element-picker").close(); homeConfiguredIndex = -1; }
      return;
    }
    const index = layout.length;
    element.x = 0; element.y = layout.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0); element.w = usesMobileLayout() ? 12 : 6; element.h = 3;
    if (element.y + element.h > 48) { document.querySelector("#home-desktop-feedback").textContent = "The Home canvas is full. Remove an element or make room first."; return; }
    if (await saveHomeDesktop([...layout, element])) document.querySelector("#home-element-picker").close();
  });
  const sidebarBreakpoint = window.matchMedia("(max-width: 700px)");
  const savedSidebarCollapsed = localStorage.getItem("hanix-sidebar-collapsed");
  preferredSidebarCollapsed = savedSidebarCollapsed === "true";
  setCollapsed(sidebarBreakpoint.matches || preferredSidebarCollapsed, false);
  sidebarBreakpoint.addEventListener("change", (event) => setCollapsed(event.matches || preferredSidebarCollapsed, false));
  request("/api/preferences").then(async (result) => {
    if (!sessionActive) return;
    preferences = result.response.ok ? result.body : {};
    preferencesLoaded = true;
    document.body.dataset.preferencesLoaded = "true";
    const pendingTheme = localStorage.getItem("hanix-theme-pending");
    if (pendingTheme === "light" || pendingTheme === "dark") {
      const light = pendingTheme === "light";
      setTheme(light, preferences.theme !== pendingTheme);
      if (preferences.theme === pendingTheme) localStorage.removeItem("hanix-theme-pending");
    } else setTheme(preferences.theme === "light", false);
    renderRecentApps();
    const layout = document.querySelector("#home-layout");
    if (layout) layout.value = preferences.homeLayout || "cards";
    if (sessionActive && applicationDirectoryLoaded) await ensureHomeDesktop();
  });
  render("home");
  loadWorkspaces();

  async function loadWorkspaces() {
    const sequence = ++workspaceLoadSequence;
    const result = await request("/api/workspaces");
    if (!sessionActive || !result.response.ok || sequence !== workspaceLoadSequence) return;
    workspaceState = result.body;
    const liveFrameKeys = new Set(workspaceState.workspaces.flatMap((workspace) => [...(workspace.layout ?? []), ...(workspace.mobileLayout ?? [])]
      .filter((element) => element.type === "app")
      .map((element) => `${workspace.id}:${element.id}`)));
    for (const key of ["homeDesktop", "homeMobileDesktop"]) for (const element of preferences[key] ?? []) if (element.type === "app") liveFrameKeys.add(`home:${element.id}`);
    for (const [key, frame] of workspaceFrames) {
      if (liveFrameKeys.has(key)) continue;
      frame.remove();
      workspaceFrames.delete(key);
    }
    let restoredOnStartup = false;
    if (selectedWorkspace) selectedWorkspace = workspaceState.workspaces.find((item) => String(item.id) === String(selectedWorkspace.id)) ?? null;
    else if (!workspaceRestoreDismissed) {
      const rememberedId = sessionStorage.getItem(activeWorkspaceStorageKey);
      selectedWorkspace = rememberedId ? workspaceState.workspaces.find((item) => String(item.id) === rememberedId) ?? null : null;
      if (selectedWorkspace) {
        restoreWorkspaceViewState(selectedWorkspace);
        restoredOnStartup = true;
      } else if (rememberedId) {
        sessionStorage.removeItem(activeWorkspaceStorageKey);
        clearWorkspaceDraftState(rememberedId);
      }
    }
    document.querySelector("#view")?.classList.toggle("workspace-canvas-page", Boolean(selectedWorkspace));
    renderWorkspaceNavigation();
    if (restoredOnStartup && selectedWorkspace) {
      document.querySelectorAll("nav button[data-view]").forEach((item) => item.classList.toggle("active", item.dataset.view === "workspaces"));
      render("workspaces", { skipWorkspaceLoad: true });
      await renderWorkspace("workspaces");
      return;
    }
    const cards = document.querySelector("#home-workspaces");
    if (cards) {
      cards.replaceChildren(...workspaceState.workspaces.map((workspace) => {
        const card = document.createElement("button");
        card.className = "workspace-card";
        card.dataset.workspaceAction = "open";
        card.dataset.id = workspace.id;
        card.innerHTML = `<strong></strong><span></span><small></small>`;
        card.querySelector("strong").textContent = workspace.name;
        card.querySelector("span").textContent = workspaceState.groups.find((group) => group.id === workspace.groupId)?.name ?? "Unfiled";
        card.querySelector("small").textContent = `${currentWorkspaceLayout(workspace).length} items`;
        return card;
      }));
      if (!workspaceState.workspaces.length) cards.innerHTML = '<p class="muted">Create a workspace to arrange apps and widgets.</p>';
    }
    const controls = document.querySelector("#workspace-controls");
    if (controls) renderWorkspaceEditor(controls, document.querySelector("#workspace-editor"));
  }

  function renderWorkspaceNavigation() {
    const target = document.querySelector("#workspace-nav");
    if (!sessionActive || !target) return;
    target.replaceChildren();
    if (workspaceState.workspaces.length) {
      const label = document.createElement("p"); label.className = "nav-label"; label.textContent = "WORKSPACES"; target.append(label);
    }
    const appendGroup = (group, depth = 0) => {
      const expanded = !collapsedFolders.has(group.id);
      const heading = document.createElement("button"); heading.type = "button"; heading.className = "workspace-folder-label"; heading.style.paddingLeft = `${12 + depth * 12}px`; heading.innerHTML = `<span class="workspace-nav-icon" aria-hidden="true">${expanded ? "▾" : "▸"}</span><span></span>`; heading.lastElementChild.textContent = group.name; heading.setAttribute("aria-expanded", String(expanded));
      heading.addEventListener("click", () => { if (expanded) collapsedFolders.add(group.id); else collapsedFolders.delete(group.id); renderWorkspaceNavigation(); }); target.append(heading);
      if (expanded) {
        for (const child of workspaceState.groups.filter((item) => item.parentId === group.id)) appendGroup(child, depth + 1);
        for (const workspace of workspaceState.workspaces.filter((item) => item.groupId === group.id)) appendWorkspaceLink(target, workspace);
      }
    };
    for (const group of workspaceState.groups.filter((item) => !item.parentId)) appendGroup(group);
    for (const workspace of workspaceState.workspaces.filter((item) => !item.groupId)) appendWorkspaceLink(target, workspace);
  }

  function appendWorkspaceLink(target, workspace) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "workspace-link"; button.innerHTML = '<span class="workspace-nav-icon workspace-folder-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M3.75 5h5.12c.57 0 1.1.24 1.48.66L12 7.5h8.25A1.75 1.75 0 0 1 22 9.25v9A1.75 1.75 0 0 1 20.25 20H3.75A1.75 1.75 0 0 1 2 18.25V6.75A1.75 1.75 0 0 1 3.75 5Z" fill="currentColor"/><path d="M3.5 10h17" stroke="#000" stroke-opacity=".14" stroke-width="1" stroke-linecap="round"/></svg></span><span></span>'; button.lastElementChild.textContent = workspace.name; button.title = workspace.name; button.setAttribute("aria-label", `Open workspace ${workspace.name}`); button.style.setProperty("--workspace-color", workspace.color || "#7487a5");
    button.setAttribute("aria-current", String(selectedWorkspace?.id === workspace.id));
    button.addEventListener("click", () => { selectedWorkspace = workspace; restoreWorkspaceViewState(workspace); workspaceFullscreenDismissedElementId = null; document.querySelectorAll("nav button[data-view]").forEach((item) => item.classList.toggle("active", item.dataset.view === "workspaces")); render("workspaces"); });
    target.append(button);
  }

  async function createWorkspace() {
    const dialog = document.createElement("dialog");
    dialog.className = "workspace-picker workspace-create-dialog";
    dialog.setAttribute("aria-labelledby", "workspace-create-title");
    dialog.innerHTML = '<form><h2 id="workspace-create-title">New workspace</h2><label class="workspace-create-name">Workspace name<input name="name" maxlength="80" required autocomplete="off"></label><div class="workspace-picker-actions"><button type="button" data-create-cancel>Cancel</button><button type="submit">Continue to apps</button></div><p class="muted" role="status"></p></form>';
    document.body.append(dialog);
    const form = dialog.querySelector("form");
    dialog.querySelector("[data-create-cancel]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = new FormData(form).get("name").trim();
      if (!name) return;
      const result = await request("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, layout: [] }) });
      if (!result.response.ok) { dialog.querySelector('[role="status"]').textContent = result.body.error || "Could not create workspace."; return; }
      const created = result.body;
      await loadWorkspaces();
      selectedWorkspace = workspaceState.workspaces.find((workspace) => String(workspace.id) === String(created.id)) ?? created;
      workspaceDraft = { ...structuredClone(selectedWorkspace), editLayoutKey: workspaceLayoutKey(selectedWorkspace, true) };
      workspaceEditing = true;
      dialog.close();
      render("workspaces");
      await loadApps();
      await renderWorkspace("workspaces");
      openWorkspacePicker("app", applicationDirectory);
    });
    dialog.showModal();
    dialog.querySelector("input").focus();
  }

  async function createWorkspaceFolder() {
    workspaceActionDialog({ title: "New folder", submit: "Create folder", field: "Folder name", run: async (name) => {
      const result = await request("/api/workspaces/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      if (!result.response.ok) return result.body.error || "Could not create folder.";
      await loadWorkspaces(); return true;
    } });
  }

  function workspaceActionDialog({ title, submit, field, value = "", run }) {
    const dialog = document.createElement("dialog"); dialog.className = "workspace-picker";
    dialog.innerHTML = `<form><h2></h2>${field ? `<label></label>` : ""}<div class="workspace-picker-actions"><button type="button" data-cancel>Cancel</button><button type="submit"></button></div><p class="muted" role="status"></p></form>`;
    dialog.querySelector("h2").textContent = title;
    if (field) { const label = dialog.querySelector("label"); label.append(document.createTextNode(field)); const input = document.createElement("input"); input.name = "name"; input.maxLength = 64; input.required = true; input.value = value; label.append(input); }
    dialog.querySelector('[type="submit"]').textContent = submit;
    document.body.append(dialog);
    dialog.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault(); const name = field ? String(new FormData(event.currentTarget).get("name") ?? "").trim() : "";
      if (field && !name) return;
      const result = await run(name);
      if (result !== true) { dialog.querySelector('[role="status"]').textContent = typeof result === "string" ? result : "The change could not be saved."; return; }
      dialog.close();
    });
    dialog.showModal(); dialog.querySelector("input")?.focus();
    return dialog;
  }

  function renderWorkspaceEditor(controls, editor) {
    parkWorkspaceFrames();
    controls.replaceChildren(); editor.replaceChildren();
    const selector = document.createElement("select"); selector.setAttribute("aria-label", "Selected workspace");
    workspaceState.workspaces.forEach((workspace) => selector.add(new Option(workspace.name, workspace.id, false, selectedWorkspace?.id === workspace.id)));
    selector.addEventListener("change", () => { selectedWorkspace = workspaceState.workspaces.find((workspace) => String(workspace.id) === selector.value); restoreWorkspaceViewState(selectedWorkspace); workspaceFullscreenElementId = null; renderWorkspace("workspaces"); });
    controls.append(selector);
    if (selectedWorkspace) {
      const folderSelect = document.createElement("select"); folderSelect.setAttribute("aria-label", "Workspace folder"); folderSelect.add(new Option("Unfiled", ""));
      workspaceState.groups.forEach((group) => folderSelect.add(new Option(group.name, group.id, false, group.id === selectedWorkspace.groupId)));
      folderSelect.addEventListener("change", () => saveWorkspace({ groupId: folderSelect.value || null })); controls.append(folderSelect);
      for (const [label, delta] of [["Move workspace earlier", -1], ["Move workspace later", 1]]) {
        const button = document.createElement("button"); button.type = "button"; button.textContent = label;
        button.addEventListener("click", async () => { const peers = workspaceState.workspaces.filter((item) => item.groupId === selectedWorkspace.groupId).sort((a, b) => a.sortOrder - b.sortOrder); const index = peers.findIndex((item) => item.id === selectedWorkspace.id); const other = peers[index + delta]; if (!other) return; await request(`/api/workspaces/${selectedWorkspace.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ sortOrder: other.sortOrder }) }); await request(`/api/workspaces/${other.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ sortOrder: selectedWorkspace.sortOrder }) }); await loadWorkspaces(); });
        controls.append(button);
      }
    }
    const create = document.createElement("button"); create.type = "button"; create.textContent = "New workspace"; create.dataset.workspaceAction = "new"; controls.append(create);
    const folder = document.createElement("button"); folder.type = "button"; folder.textContent = "New folder"; folder.dataset.workspaceAction = "folder"; controls.append(folder);
    if (!selectedWorkspace) { editor.innerHTML = workspaceState.workspaces.length
      ? '<div class="card"><p class="muted">Choose a workspace from the sidebar or selected workspace menu.</p><div class="workspace-cards"></div></div>'
      : '<div class="card"><p class="muted">Create a workspace to get started.</p></div>'; return; }
    if (workspaceState.groups.length) {
      const folders = document.createElement("section"); folders.className = "folder-management";
      const heading = document.createElement("h2"); heading.textContent = "Folders"; folders.append(heading);
      workspaceState.groups.forEach((group) => {
        const row = document.createElement("div"); row.className = "folder-row";
        const label = document.createElement("strong"); label.textContent = group.name;
        const subfolder = document.createElement("button"); subfolder.type = "button"; subfolder.textContent = "Add subfolder"; subfolder.addEventListener("click", () => workspaceActionDialog({ title: `Add subfolder to ${group.name}`, submit: "Create folder", field: "Folder name", run: async (name) => { const result = await request("/api/workspaces/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, parentId: group.id }) }); if (!result.response.ok) return result.body.error || "Could not create subfolder."; await loadWorkspaces(); return true; } }));
        const rename = document.createElement("button"); rename.type = "button"; rename.textContent = "Rename"; rename.addEventListener("click", () => workspaceActionDialog({ title: "Rename folder", submit: "Save", field: "Folder name", value: group.name, run: async (name) => { const result = await request(`/api/workspaces/groups/${group.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }); if (!result.response.ok) return result.body.error || "Could not rename folder."; await loadWorkspaces(); return true; } }));
        const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Delete folder"; remove.addEventListener("click", () => workspaceActionDialog({ title: `Delete ${group.name}? Workspaces will be unfiled.`, submit: "Delete folder", run: async () => { const result = await request(`/api/workspaces/groups/${group.id}`, { method: "DELETE" }); if (!result.response.ok) return result.body.error || "Could not delete folder."; await loadWorkspaces(); return true; } }));
        const move = (delta) => async () => { const peers = workspaceState.groups.filter((item) => item.parentId === group.parentId).sort((a, b) => a.sortOrder - b.sortOrder); const index = peers.findIndex((item) => item.id === group.id); const other = peers[index + delta]; if (!other) return; await request(`/api/workspaces/groups/${group.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: group.name, parentId: group.parentId, sortOrder: other.sortOrder }) }); await request(`/api/workspaces/groups/${other.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: other.name, parentId: other.parentId, sortOrder: group.sortOrder }) }); await loadWorkspaces(); };
        const earlier = document.createElement("button"); earlier.type = "button"; earlier.textContent = "Move up"; earlier.setAttribute("aria-label", `Move ${group.name} earlier`); earlier.addEventListener("click", move(-1));
        const later = document.createElement("button"); later.type = "button"; later.textContent = "Move down"; later.setAttribute("aria-label", `Move ${group.name} later`); later.addEventListener("click", move(1));
        row.append(label, subfolder, rename, earlier, later, remove); folders.append(row);
      });
      renderWorkspace("workspaces").then(() => editor.append(folders));
    } else {
      renderWorkspace("workspaces");
    }
  }

  function openWorkspacePicker(kind, directory, existingIndex = null, existingElement = null) {
    const dialog = document.querySelector("#workspace-picker");
    const form = dialog.querySelector("form");
    const list = dialog.querySelector(".workspace-picker-list");
    const search = dialog.querySelector("input[type=search]");
    const urlField = dialog.querySelector(".workspace-picker-url");
    const urlInput = urlField.querySelector("input");
    const feedback = dialog.querySelector('[role="status"]');
    const choices = kind === "app"
      ? directory.filter((item) => item.launchable !== false && Number.isSafeInteger(Number(item.id))).map((item) => ({ type: "app", id: Number(item.id), name: item.name, detail: `${item.mode === "embedded" ? "Portal embed" : "App frame policy applies"} · ${item.description || "HaNix application"}`, icon: createAppIcon(item) }))
      : [
          ["clock", "Clock", "Local time and date"], ["notifications", "Service notifications", "Current HaNix service events"],
          ["calendar", "Calendar", "Month view and agenda"], ["rss", "RSS feed", "Live feed from an HTTPS URL"],
          ["grafana", "Grafana panel", "Approved Grafana panel from an HTTPS URL"], ["cluster", "Cluster status", "Live HaNix node and service status"],
        ].map(([type, name, detail]) => ({ type: "widget", id: type, name, detail }));
    let selected = existingElement ? choices.find((choice) => choice.type === "widget" && choice.id === existingElement.widgetType) ?? null : null;
    dialog.dataset.kind = kind;
    dialog.querySelector("h2").textContent = existingElement ? "Configure widget" : kind === "app" ? "Add an application" : "Add a widget";
    dialog.querySelector("[type=submit]").textContent = existingElement ? "Save changes" : "Add to workspace";
    dialog.querySelector(".workspace-picker-search").firstChild.textContent = kind === "app" ? "Find an app" : "Find a widget";
    urlField.hidden = true;
    urlInput.required = false;
    urlInput.value = "";
    feedback.textContent = "";
    list.replaceChildren();
    for (const choice of choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "workspace-picker-item";
      button.dataset.choiceId = String(choice.id);
      const icon = choice.icon || Object.assign(document.createElement("span"), { className: "workspace-picker-icon", textContent: "▦" });
      const labels = document.createElement("span"); labels.className = "workspace-picker-labels";
      const name = document.createElement("strong"); name.textContent = choice.name;
      const detail = document.createElement("small"); detail.textContent = choice.detail;
      labels.append(name, detail); button.append(icon, labels);
      button.addEventListener("click", () => {
        selected = choice;
        list.querySelectorAll(".workspace-picker-item").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
        const needsUrl = choice.type === "widget" && ["rss", "calendar", "grafana"].includes(choice.id);
        urlField.hidden = !needsUrl;
        urlInput.required = choice.type === "widget" && ["rss", "grafana"].includes(choice.id);
        if (needsUrl) urlInput.focus();
        feedback.textContent = "";
      });
      if (selected === choice) button.setAttribute("aria-pressed", "true");
      list.append(button);
    }
    if (existingElement) {
      urlField.hidden = !["rss", "calendar", "grafana"].includes(existingElement.widgetType);
      urlInput.required = ["rss", "grafana"].includes(existingElement.widgetType);
      urlInput.value = existingElement.config?.url ?? "";
    }
    search.value = "";
    search.oninput = () => {
      const query = search.value.trim().toLocaleLowerCase();
      list.querySelectorAll(".workspace-picker-item").forEach((button) => { button.hidden = !button.textContent.toLocaleLowerCase().includes(query); });
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!selected) { feedback.textContent = `Select ${kind === "app" ? "an application" : "a widget"} first.`; return; }
      let config = {};
      if (selected.type === "widget" && ["rss", "grafana"].includes(selected.id)) {
        try { const source = new URL(urlInput.value); if (source.protocol !== "https:" || source.username || source.password) throw new Error(); config = { url: source.toString() }; }
        catch { feedback.textContent = "Enter a valid HTTPS URL without embedded credentials."; return; }
      }
      if (selected.type === "widget" && selected.id === "calendar" && urlInput.value.trim()) {
        try { const source = new URL(urlInput.value); if (source.protocol !== "https:" || source.username || source.password) throw new Error(); config = { url: source.toString() }; }
        catch { feedback.textContent = "Enter a valid HTTPS URL without embedded credentials."; return; }
      }
      const currentLayout = draftWorkspaceLayout();
      if (existingIndex !== null && existingElement) {
        const updated = structuredClone(currentLayout);
        if (!updated[existingIndex]) { feedback.textContent = "That widget is no longer available in this draft."; return; }
        updated[existingIndex] = { ...updated[existingIndex], widgetType: selected.id, config };
        dialog.close(); await saveWorkspace({ layout: updated }); return;
      }
      const mobile = usesMobileLayout();
      if (currentLayout.length >= 16) { feedback.textContent = "The workspace canvas is full. Remove an element or make room first."; return; }
      const position = findCanvasPosition(currentLayout, selected.type === "widget" && selected.id === "calendar" ? 8 : 6, selected.type === "widget" && selected.id === "calendar" ? 5 : 4, mobile);
      if (!position) { feedback.textContent = "The workspace canvas is full. Remove an element or make room first."; return; }
      const element = selected.type === "app"
        ? { id: `app-${crypto.randomUUID().slice(0, 8)}`, type: "app", appId: selected.id, displayMode: "canvas", ...position }
        : { id: `widget-${crypto.randomUUID().slice(0, 8)}`, type: "widget", widgetType: selected.id, config, ...position };
      workspaceSelectedElementId = element.id;
      workspaceFullscreenElementId = element.type === "app" ? element.id : null;
      workspaceFullscreenDismissedElementId = null;
      dialog.close();
      await saveWorkspace({ layout: [...currentLayout, element] });
    };
    dialog.querySelector("[data-workspace-cancel]").onclick = () => dialog.close();
    dialog.showModal();
    search.focus();
  }

  async function renderWorkspace(viewName) {
    const target = document.querySelector("#workspace-editor");
    if (!target || !selectedWorkspace) return;
    const activeLayout = draftWorkspaceLayout();
    if (![...(selectedWorkspace.layout ?? []), ...(selectedWorkspace.mobileLayout ?? [])].some((element) => element.id === workspaceFullscreenElementId)) workspaceFullscreenElementId = null;
    const onlyApp = activeLayout.length === 1 && activeLayout[0].type === "app" ? activeLayout[0] : null;
    const wantsCanvas = onlyApp?.displayMode !== "half";
    if (!workspaceEditing && !workspaceFullscreenElementId && onlyApp && wantsCanvas && workspaceFullscreenDismissedElementId !== onlyApp.id) workspaceFullscreenElementId = onlyApp.id;
    document.querySelector("#view")?.classList.toggle("workspace-app-fullscreen", Boolean(workspaceFullscreenElementId));
    const editButton = document.querySelector("#workspace-edit-sidebar");
    editButton.hidden = false;
    editButton.setAttribute("aria-pressed", String(workspaceEditing && workspaceToolboxOpen));
    editButton.title = workspaceEditing && workspaceToolboxOpen ? "Close workspace tools" : "Edit workspace";
    editButton.setAttribute("aria-label", "Edit workspace");
    const directory = applicationDirectory.length ? applicationDirectory : (await request("/api/apps")).body.filter((item) => item.launchable !== false && !isPortalCatalogEntry(item));
    applicationDirectory = directory;
    target.innerHTML = `<div class="workspace-edit-layout${workspaceEditing ? " editing" : ""}"><section class="workspace-main"><div id="workspace-elements" class="workspace-elements"></div><p id="workspace-feedback" class="muted" role="status"></p></section><aside id="workspace-inspector" class="workspace-inspector" aria-label="Workspace editor" ${workspaceEditing && workspaceToolboxOpen ? "" : "hidden"}><div class="workspace-toolbox-heading"><div><p class="eyebrow">WORKSPACE TOOLS</p><h2 id="workspace-title"></h2></div><button id="workspace-toolbox-close" type="button" aria-label="Hide workspace tools" title="Hide workspace tools">×</button></div><div class="workspace-toolbox-actions"><button id="workspace-edit-cancel" type="button">Cancel edits</button><button id="workspace-save-layout" type="button">Save layout</button></div><div class="workspace-inspector-tabs" role="tablist" aria-label="Workspace editor sections"><button type="button" role="tab" aria-selected="true" aria-controls="workspace-inspector-elements" data-workspace-tab="elements">Elements</button><button type="button" role="tab" aria-selected="false" aria-controls="workspace-inspector-layout" data-workspace-tab="layout">Workspace</button></div><label class="workspace-inspector-search">Search elements<input id="workspace-inspector-search" type="search" placeholder="Search apps and widgets…" autocomplete="off"></label><section id="workspace-inspector-elements" class="workspace-inspector-panel"><button id="add-app-pane" class="workspace-library-card" type="button"><strong>Applications</strong><span>Add an authorized HaNix application</span></button><button id="add-widget-pane" class="workspace-library-card" type="button"><strong>Widgets</strong><span>Add a supported workspace widget</span></button></section><section id="workspace-inspector-layout" class="workspace-inspector-panel" hidden><label class="workspace-color-setting">Workspace color<input id="workspace-color" type="color" aria-label="Workspace folder color"></label><button id="create-workspace" type="button">New workspace</button><button id="rename-workspace" type="button">Rename workspace</button><button id="delete-workspace" class="danger" type="button">Delete workspace</button></section></aside></div><div id="workspace-snap-chooser" class="workspace-snap-chooser" role="toolbar" aria-label="Snap element to canvas" hidden><button type="button" data-snap="full">Full canvas</button><button type="button" data-snap="left-half">Left half</button><button type="button" data-snap="right-half">Right half</button><button type="button" data-snap="left-third">Left third</button><button type="button" data-snap="center-third">Center third</button><button type="button" data-snap="right-third">Right third</button><button type="button" data-snap="top-left">Top left</button><button type="button" data-snap="top-right">Top right</button><button type="button" data-snap="bottom-left">Bottom left</button><button type="button" data-snap="bottom-right">Bottom right</button></div><div id="workspace-snap-preview" class="workspace-snap-preview" hidden aria-hidden="true"></div><dialog id="workspace-picker" class="workspace-picker" aria-labelledby="workspace-picker-title"><form><h2 id="workspace-picker-title"></h2><label class="workspace-picker-search">Search<input type="search" autocomplete="off" placeholder="Filter apps and widgets"></label><div class="workspace-picker-list"></div><label class="workspace-picker-url" hidden>HTTPS URL<input type="url" inputmode="url" placeholder="https://"></label><div class="workspace-picker-actions"><button type="button" data-workspace-cancel>Cancel</button><button type="submit">Add to workspace</button></div><p class="muted" role="status"></p></form></dialog><dialog id="workspace-snap-dialog" class="workspace-picker" aria-labelledby="workspace-snap-title"><form><h2 id="workspace-snap-title">Arrange selected element</h2><div class="workspace-snap-options"></div><div class="workspace-picker-actions"><button type="button" data-snap-cancel>Cancel</button></div></form></dialog>`;
    const actionDialog = document.createElement("dialog"); actionDialog.className = "workspace-picker"; actionDialog.innerHTML = `<form><h2></h2><label>Workspace name<input name="name" maxlength="64" required></label><div class="workspace-picker-actions"><button type="button" data-action-cancel>Cancel</button><button type="submit"></button></div><p class="muted" role="status"></p></form>`; target.append(actionDialog);
    if (usesMobileLayout()) {
      const labels = { "left-half": "Top half", "right-half": "Bottom half", "left-third": "Top third", "center-third": "Middle third", "right-third": "Bottom third", "top-left": "Top quarter", "top-right": "Second quarter", "bottom-left": "Third quarter", "bottom-right": "Bottom quarter" };
      target.querySelectorAll("#workspace-snap-chooser [data-snap]").forEach((button) => { button.textContent = labels[button.dataset.snap] ?? button.textContent; });
    }
    const title = target.querySelector("#workspace-title"); title.textContent = selectedWorkspace.name;
    const workspaceColor = target.querySelector("#workspace-color");
    workspaceColor.value = workspaceDraft?.color ?? selectedWorkspace.color ?? "#7487a5";
    workspaceColor.addEventListener("input", () => {
      workspaceDraft.color = workspaceColor.value.toLowerCase();
      document.querySelectorAll(".workspace-link[aria-current=true]").forEach((link) => link.style.setProperty("--workspace-color", workspaceColor.value));
      persistWorkspaceViewState();
    });
    target.querySelector("#workspace-edit-cancel").addEventListener("click", () => {
      clearWorkspaceDraftState(selectedWorkspace.id);
      workspaceDraft = null; workspaceEditing = false; workspaceToolboxOpen = false;
      document.querySelector("#workspace-edit-sidebar").setAttribute("aria-pressed", "false");
      renderWorkspace(viewName);
    });
    target.querySelector("#workspace-toolbox-close").addEventListener("click", () => { workspaceToolboxOpen = false; renderWorkspace(viewName); });
    target.querySelectorAll("[data-workspace-tab]").forEach((tab) => tab.addEventListener("click", () => {
      target.querySelectorAll("[data-workspace-tab]").forEach((item) => item.setAttribute("aria-selected", String(item === tab)));
      target.querySelectorAll(".workspace-inspector-panel").forEach((panel) => { panel.hidden = panel.id !== `workspace-inspector-${tab.dataset.workspaceTab}`; });
      target.querySelector("#workspace-inspector-search").hidden = tab.dataset.workspaceTab !== "elements";
    }));
    target.querySelector("#workspace-inspector-search").addEventListener("input", (event) => {
      const query = event.currentTarget.value.trim().toLocaleLowerCase();
      target.querySelectorAll(".workspace-library-card").forEach((card) => { card.hidden = !card.textContent.toLocaleLowerCase().includes(query); });
    });
    target.querySelector("#workspace-save-layout").addEventListener("click", async () => {
      const { editLayoutKey, ...savedDraft } = workspaceDraft;
      const result = await request(`/api/workspaces/${selectedWorkspace.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(savedDraft) });
      if (!result.response.ok) { target.querySelector("#workspace-feedback").textContent = result.body.error || "Could not save workspace."; return; }
      selectedWorkspace = result.body; clearWorkspaceDraftState(selectedWorkspace.id); workspaceDraft = null; workspaceEditing = false; workspaceToolboxOpen = false; await loadWorkspaces(); await renderWorkspace(viewName);
    });
    target.querySelector("#create-workspace").addEventListener("click", () => createWorkspace());
    target.querySelector("#rename-workspace").addEventListener("click", async () => {
      actionDialog.dataset.action = "rename"; actionDialog.querySelector("h2").textContent = "Rename workspace"; actionDialog.querySelector("label").hidden = false; actionDialog.querySelector('input[name="name"]').value = selectedWorkspace.name; actionDialog.querySelector("[type=submit]").textContent = "Save"; actionDialog.showModal(); actionDialog.querySelector('input[name="name"]').focus();
    });
    target.querySelector("#delete-workspace").addEventListener("click", async () => {
      actionDialog.dataset.action = "delete"; actionDialog.querySelector("h2").textContent = `Delete ${selectedWorkspace.name}?`; actionDialog.querySelector("label").hidden = true; actionDialog.querySelector("[type=submit]").textContent = "Delete workspace"; actionDialog.showModal();
    });
    actionDialog.querySelector("[data-action-cancel]").addEventListener("click", () => actionDialog.close());
    actionDialog.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      if (actionDialog.dataset.action === "rename") {
        const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
        if (!name) return;
        await saveWorkspace({ name }); actionDialog.close(); return;
      }
      const result = await request(`/api/workspaces/${selectedWorkspace.id}`, { method: "DELETE" });
      if (!result.response.ok) { actionDialog.querySelector("[role=status]").textContent = result.body.error || "Could not delete workspace."; return; }
      clearWorkspaceDraftState(selectedWorkspace.id);
      sessionStorage.removeItem(activeWorkspaceStorageKey);
      actionDialog.close(); selectedWorkspace = null; workspaceDraft = null; workspaceEditing = false; await loadWorkspaces();
    });
    target.querySelector("#add-widget-pane").addEventListener("click", () => openWorkspacePicker("widget", directory));
    target.querySelector("#add-app-pane").addEventListener("click", () => openWorkspacePicker("app", directory));
    const elements = target.querySelector("#workspace-elements");
    const currentLayout = draftWorkspaceLayout();
    if (!currentLayout.some((element) => element.id === workspaceSelectedElementId)) workspaceSelectedElementId = currentLayout[0]?.id ?? null;
    const selectedTools = document.createElement("section");
    selectedTools.className = "workspace-selected-tools";
    selectedTools.setAttribute("aria-label", "Selected workspace element controls");
    selectedTools.innerHTML = '<h3>Selected element</h3><label class="workspace-inspector-search">Choose an app or widget<select id="workspace-selected-element" aria-label="Selected workspace element"></select></label><div class="workspace-selected-actions"><button type="button" data-workspace-arrange>Arrange layout</button><button type="button" data-workspace-pane-action="up">Move earlier</button><button type="button" data-workspace-pane-action="down">Move later</button><button type="button" data-workspace-pane-action="configure">Configure widget</button><button type="button" data-workspace-pane-action="title-bar">Toggle title</button><button type="button" class="danger" data-workspace-pane-action="remove">Remove element</button></div>';
    target.querySelector(".workspace-toolbox-actions").after(selectedTools);
    const selectedElementSelect = selectedTools.querySelector("#workspace-selected-element");
    for (const item of currentLayout) {
      const app = item.type === "app" ? directory.find((entry) => Number(entry.id) === Number(item.appId)) : null;
      const option = document.createElement("option"); option.value = item.id;
      option.textContent = item.type === "app" ? app?.name ?? "Unavailable app" : ({ clock: "Clock", notifications: "Service notifications", rss: "RSS", calendar: "Calendar", grafana: "Grafana panel", cluster: "Cluster status" }[item.widgetType] ?? "Widget");
      selectedElementSelect.append(option);
    }
    if (workspaceSelectedElementId) selectedElementSelect.value = workspaceSelectedElementId;
    selectedElementSelect.disabled = currentLayout.length === 0;
    selectedTools.querySelectorAll("[data-workspace-pane-action], [data-workspace-arrange]").forEach((button) => { button.disabled = currentLayout.length === 0; });
    const snapChooser = target.querySelector("#workspace-snap-chooser");
    const snapPreview = target.querySelector("#workspace-snap-preview");
    const snapDialog = target.querySelector("#workspace-snap-dialog");
    let previewTarget = null;
    const hideSnapChooser = () => { snapChooser.hidden = true; snapPreview.hidden = true; previewTarget = null; };
    cancelWorkspaceSnap = () => { if (!snapChooser.hidden) hideSnapChooser(); };
    const previewSnap = (choice) => {
      const index = currentLayout.findIndex((item) => item.id === workspaceSelectedElementId);
      const next = applyWorkspaceSnap(currentLayout, index, choice);
      if (!next) { snapPreview.hidden = true; previewTarget = null; return; }
      previewTarget = choice;
      const item = next[index];
      snapPreview.hidden = false;
      snapPreview.style.gridColumn = `${item.x + 1} / span ${item.w}`;
      snapPreview.style.gridRow = `${item.y + 1} / span ${item.h}`;
      snapPreview.textContent = `Preview: ${snapChooser.querySelector(`[data-snap="${choice}"]`)?.textContent ?? choice}`;
    };
    const commitSnap = async (choice) => {
      const index = currentLayout.findIndex((item) => item.id === workspaceSelectedElementId);
      const updated = applyWorkspaceSnap(currentLayout, index, choice);
      if (!updated) { target.querySelector("#workspace-feedback").textContent = "That area is occupied. Choose another layout."; return; }
      workspaceDraft[workspaceDraft.editLayoutKey] = updated;
      workspaceFullscreenElementId = choice === "full" && updated[index].type === "app" ? updated[index].id : null;
      workspaceFullscreenDismissedElementId = null;
      hideSnapChooser();
      await renderWorkspace(viewName);
      document.querySelector("#workspace-inspector [data-workspace-arrange]")?.focus();
    };
    snapChooser.querySelectorAll("[data-snap]").forEach((button) => {
      button.addEventListener("dragover", (event) => { event.preventDefault(); previewSnap(button.dataset.snap); });
      button.addEventListener("dragenter", () => previewSnap(button.dataset.snap));
      button.addEventListener("drop", async (event) => { event.preventDefault(); const choice = button.dataset.snap; await commitSnap(choice); });
      button.addEventListener("click", () => commitSnap(button.dataset.snap));
    });
    selectedTools.querySelector("[data-workspace-arrange]").addEventListener("click", () => {
      const options = snapDialog.querySelector(".workspace-snap-options");
      options.replaceChildren(...[...snapChooser.querySelectorAll("[data-snap]")].map((button) => { const option = document.createElement("button"); option.type = "button"; option.textContent = button.textContent; option.addEventListener("click", async () => { snapDialog.close(); await commitSnap(button.dataset.snap); }); return option; }));
      snapDialog.showModal();
    });
    snapDialog.querySelector("[data-snap-cancel]").addEventListener("click", () => snapDialog.close());
    snapChooser.addEventListener("dragover", (event) => event.preventDefault());
    selectedElementSelect.addEventListener("change", () => {
      workspaceSelectedElementId = selectedElementSelect.value;
      const chosen = currentLayout.find((item) => item.id === workspaceSelectedElementId);
      workspaceFullscreenElementId = chosen?.type === "app" ? chosen.id : null;
      workspaceFullscreenDismissedElementId = null;
      elements.querySelectorAll(".workspace-pane").forEach((pane) => pane.classList.toggle("is-selected", pane.dataset.workspaceIndex === String(currentLayout.findIndex((item) => item.id === workspaceSelectedElementId))));
      selectedTools.querySelector('[data-workspace-pane-action="configure"]').disabled = chosen?.type !== "widget";
      renderWorkspace(viewName);
    });
    selectedTools.querySelector('[data-workspace-pane-action="configure"]').disabled = currentLayout.find((item) => item.id === workspaceSelectedElementId)?.type !== "widget";
    selectedTools.querySelectorAll("[data-workspace-pane-action]").forEach((button) => button.addEventListener("click", async () => {
      const index = currentLayout.findIndex((item) => item.id === workspaceSelectedElementId);
      if (index < 0) return;
      const item = currentLayout[index];
      const action = button.dataset.workspacePaneAction;
      if (action === "configure") {
        if (item.type === "widget") openWorkspacePicker("widget", directory, index, item);
        return;
      }
      let updated = structuredClone(currentLayout);
      updated = applyCanvasAction(updated, index, action, 48);
      if (action === "remove") workspaceSelectedElementId = updated[Math.min(index, updated.length - 1)]?.id ?? null;
      await saveWorkspace({ layout: updated });
    }));
    elements.addEventListener("click", (event) => {
      const pane = event.target.closest(".workspace-pane");
      if (!workspaceEditing || !pane || !elements.contains(pane)) return;
      if (event.target.closest("button, a, input, select, textarea")) return;
      workspaceSelectedElementId = currentLayout[Number(pane.dataset.workspaceIndex)]?.id ?? null;
      selectedElementSelect.value = workspaceSelectedElementId ?? "";
      elements.querySelectorAll(".workspace-pane").forEach((item) => item.classList.toggle("is-selected", item === pane));
      const selected = currentLayout[Number(pane.dataset.workspaceIndex)];
      workspaceFullscreenElementId = selected?.type === "app" ? selected.id : null;
      workspaceFullscreenDismissedElementId = null;
      renderWorkspace(viewName);
    });
    elements.replaceChildren(...currentLayout.map((element, index) => {
      const isFullscreen = workspaceFullscreenElementId === element.id;
      const appItem = element.type === "app" ? directory.find((item) => Number(item.id) === element.appId) : null;
      const label = element.type === "app" ? appItem?.name ?? "App unavailable" : element.widgetType;
      return renderCanvasPane(element, index, {
        grid: elements, editing: workspaceEditing, indexAttribute: "workspaceIndex", getLayout: draftWorkspaceLayout,
        commit: (layout) => saveWorkspace({ layout }), label, fullscreen: isFullscreen, allowFullscreen: true,
        onAction: async (action, itemIndex, item) => {
          if (action === "fullscreen") { workspaceFullscreenElementId = isFullscreen ? null : item.id; workspaceFullscreenDismissedElementId = isFullscreen ? item.id : null; await renderWorkspace(viewName); return; }
          if (action === "configure") { openWorkspacePicker("widget", directory, itemIndex, item); return; }
          await saveWorkspace({ layout: applyCanvasAction(draftWorkspaceLayout(), itemIndex, action, 48) });
        },
        renderContent: (content, item) => {
          if (item.type === "widget") renderWidgetContent(item, content, directory);
          else if (appItem) renderAppContent(item, content, appItem, `${selectedWorkspace.id}:${item.id}`);
          else { const unavailable = document.createElement("p"); unavailable.className = "muted"; unavailable.textContent = "This app is no longer available to your account."; content.append(unavailable); }
        },
      });
    }));
    elements.append(snapPreview);
    elements.querySelectorAll(".workspace-pane").forEach((pane) => pane.classList.toggle("is-selected", currentLayout[Number(pane.dataset.workspaceIndex)]?.id === workspaceSelectedElementId));
    elements.ondragstart = (event) => {
      const pane = event.target.closest(".workspace-pane");
      if (!pane || !event.target.closest("header[draggable=true], [data-workspace-drag-handle=true]")) return;
      if (!workspaceEditing || !pane) return;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", pane.dataset.workspaceIndex);
      pane.classList.add("dragging");
      snapChooser.hidden = false;
    };
    elements.ondragend = (event) => { event.target.closest(".workspace-pane")?.classList.remove("dragging"); hideSnapChooser(); };
    elements.ondragover = (event) => { if (workspaceEditing && event.target.closest(".workspace-pane header[draggable=true]")) event.preventDefault(); };
    elements.ondrop = async (event) => {
      const targetPane = event.target.closest(".workspace-pane header[draggable=true]")?.closest(".workspace-pane");
      const sourceIndex = Number(event.dataTransfer.getData("text/plain"));
      const targetIndex = Number(targetPane?.dataset.workspaceIndex);
      if (!workspaceEditing || !targetPane || !Number.isInteger(sourceIndex) || !Number.isInteger(targetIndex) || sourceIndex === targetIndex) return;
      event.preventDefault();
      const layout = structuredClone(draftWorkspaceLayout());
      swapHomePositions(layout, sourceIndex, targetIndex);
      workspaceDraft[workspaceDraft.editLayoutKey] = layout;
      hideSnapChooser();
      await renderWorkspace(viewName);
    };
    persistWorkspaceViewState();
  }

  async function loadRemoteWidget(element, target) {
    const endpoint = element.widgetType === "rss" ? "rss" : "calendar";
    const result = await request(`/api/widgets/${endpoint}?url=${encodeURIComponent(element.config.url)}`);
    target.replaceChildren();
    if (!result.response.ok) { const unavailable = document.createElement("p"); unavailable.className = "muted"; unavailable.textContent = result.body.error || "Source unavailable."; target.append(unavailable); return; }
    const entries = element.widgetType === "rss" ? result.body.entries : result.body.events;
    if (!entries?.length) { const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = "No items were returned."; target.append(empty); return; }
    const list = document.createElement("ul"); list.className = "widget-items";
    for (const record of entries) {
      const item = document.createElement("li");
      if (element.widgetType === "rss" && record.url) {
        const link = document.createElement("a"); link.href = record.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = record.title; item.append(link);
        if (record.published) { const date = document.createElement("small"); date.textContent = record.published; item.append(date); }
      } else {
        const summary = document.createElement("strong"); summary.textContent = record.summary; item.append(summary);
        const date = document.createElement("small"); date.textContent = record.start; item.append(date);
      }
      list.append(item);
    }
    target.append(list);
  }

  async function saveWorkspace(changes) {
    if (workspaceEditing && workspaceDraft) {
      const pending = { ...changes };
      if (Array.isArray(pending.layout)) { workspaceDraft[workspaceDraft.editLayoutKey] = pending.layout; delete pending.layout; }
      workspaceDraft = { ...workspaceDraft, ...pending };
      await renderWorkspace("workspaces"); return;
    }
    const result = await request(`/api/workspaces/${selectedWorkspace.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(changes) });
    const feedback = document.querySelector("#workspace-feedback");
    if (!result.response.ok) { if (feedback) feedback.textContent = result.body.error || "Could not save workspace."; return; }
    selectedWorkspace = result.body; await loadWorkspaces();
  }
}

fetch("/api/me").then(async (response) => {
  if (!response.ok) return renderLogin();
  const user = await response.json();
  if (user.mustChange) return renderPasswordChange();
  startShell(user);
});
setInterval(async () => {
  const target = document.querySelector("#snapshot");
  if (!target) return;
  if (window.hanixStatusAt && Date.now() - window.hanixStatusAt > 6000) {
    const liveState = document.querySelector("#status-live-state");
    if (liveState) liveState.textContent = "Telemetry stale; retaining the last observation and retrying.";
  }
  await window.hanixRefreshStatus?.();
}, 3000);
