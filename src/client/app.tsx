import { useEffect, useState } from "react";
import { PortalShell } from "./shell";
import type { PortalApplication, PortalSession, PortalWorkspace } from "./types";
import type { StateKind } from "./state-panel";
import { previewApplications, previewSession, previewWorkspaces } from "./dev-fixtures";

interface PortalBootstrap {
  session: PortalSession;
  applications: PortalApplication[];
  applicationsAvailable: boolean;
  workspaces: PortalWorkspace[];
  selectedWorkspaceId: string;
}

interface SessionResponse { username: string; displayName: string; permissions: string[]; mustChange?: boolean }

const empty: PortalBootstrap = {
  session: { username: "", displayName: "", permissions: [] },
  applications: [],
  applicationsAvailable: false,
  workspaces: [],
  selectedWorkspaceId: "",
};

export function App() {
  const [data, setData] = useState<PortalBootstrap>(import.meta.env.DEV
    ? { session: previewSession, applications: previewApplications, applicationsAvailable: true, workspaces: previewWorkspaces, selectedWorkspaceId: previewWorkspaces.find((workspace) => workspace.isHome)?.id ?? "" }
    : empty);
  const [state, setState] = useState<StateKind>(import.meta.env.DEV ? "ready" : "loading");
  const [detail, setDetail] = useState("Sign in to load your Portal session.");
  const [mustChange, setMustChange] = useState(false);
  const [authError, setAuthError] = useState("");
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetComplete, setResetComplete] = useState(false);

  async function load() {
    setState("loading");
    setDetail("Connecting to the Portal service.");
    try {
      const response = await fetch("/api/bootstrap", { credentials: "same-origin" });
      if (response.status === 401) {
        setState("denied");
        setDetail("Sign in to load your Portal session.");
        return;
      }
      if (!response.ok) throw new Error(`Portal returned HTTP ${response.status}.`);
      const result = await response.json() as PortalBootstrap;
      setData(result);
      setMustChange(Boolean((result.session as PortalBootstrap["session"] & { mustChange?: boolean }).mustChange));
      setState("ready");
    } catch (error) {
      setState("offline");
      setDetail(error instanceof Error ? error.message : "The Portal service could not be reached.");
    }
  }

  async function refreshWorkspaces() {
    const response = await fetch("/api/workspaces", { credentials: "same-origin" });
    const result = await response.json() as { workspaces?: PortalWorkspace[]; selectedWorkspaceId?: string; detail?: string };
    if (!response.ok || !result.workspaces || !result.selectedWorkspaceId) throw new Error(result.detail ?? "Could not load saved workspaces.");
    setData((current) => ({ ...current, workspaces: result.workspaces!, selectedWorkspaceId: result.selectedWorkspaceId! }));
  }

  async function workspaceAction(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const result = await response.json() as { detail?: string };
    if (!response.ok) throw new Error(result.detail ?? "The workspace change could not be saved.");
    await refreshWorkspaces();
  }

  async function submitAuth(event: React.FormEvent<HTMLFormElement>, action: "login" | "change-password" | "reset-password") {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    const form = new FormData(event.currentTarget);
    const payload = action === "login"
      ? { username: String(form.get("username") ?? ""), password: String(form.get("password") ?? "") }
      : action === "change-password"
        ? { currentPassword: String(form.get("currentPassword") ?? ""), newPassword: String(form.get("newPassword") ?? ""), confirmPassword: String(form.get("confirmPassword") ?? "") }
        : { token: String(form.get("token") ?? ""), newPassword: String(form.get("newPassword") ?? ""), confirmPassword: String(form.get("confirmPassword") ?? "") };
    try {
      const response = await fetch(`/api/auth/${action}`, {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      });
      const result = await response.json() as { detail?: string; user?: SessionResponse };
      if (!response.ok) throw new Error(result.detail ?? "The request could not be completed.");
      if (action === "login") {
        const user = result.user!;
        if (user.mustChange) {
          setData({ ...empty, session: { username: user.username, displayName: user.displayName, permissions: user.permissions } });
          setMustChange(true);
          setState("ready");
        } else {
          setResetComplete(false);
          await load();
        }
      } else if (action === "change-password") {
        setMustChange(false);
        await load();
      } else {
        setResetting(false);
        setResetComplete(true);
        setAuthError("");
      }
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "The request could not be completed.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
    setData(empty);
    setMustChange(false);
    setResetting(false);
    setResetComplete(false);
    setState("denied");
  }

  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem("hanix-portal-theme") === "light" ? "light" : "dark";
    if (!import.meta.env.DEV) {
      const authResult = new URLSearchParams(window.location.search).get("auth");
      if (authResult === "failed") setAuthError("Authentik sign-in could not be completed. Use local sign-in or contact an administrator.");
      if (authResult) window.history.replaceState(null, "", window.location.pathname);
      void fetch("/api/auth/options", { credentials: "same-origin" })
        .then((response) => response.ok ? response.json() as Promise<{ oidcEnabled?: boolean }> : null)
        .then((options) => setOidcEnabled(Boolean(options?.oidcEnabled)))
        .catch(() => setOidcEnabled(false));
      void load();
    }
  }, []);

  if (state === "denied" && !import.meta.env.DEV) return <AuthPage error={authError} busy={authBusy} oidcEnabled={oidcEnabled} mode={resetting ? "reset-password" : "login"} resetComplete={resetComplete} onReset={() => { setAuthError(""); setResetting(true); }} onBackToLogin={() => { setAuthError(""); setResetting(false); }} onSubmit={(event) => void submitAuth(event, resetting ? "reset-password" : "login")} />;
  if (mustChange && !import.meta.env.DEV) return <AuthPage error={authError} busy={authBusy} oidcEnabled={false} mode="change-password" username={data.session.username} onSubmit={(event) => void submitAuth(event, "change-password")} />;
  return <PortalShell
    session={data.session}
    applications={data.applications}
    applicationsAvailable={data.applicationsAvailable}
    workspaces={data.workspaces}
    selectedWorkspaceId={data.selectedWorkspaceId}
    onWorkspaceAction={workspaceAction}
    onSelectWorkspace={(id) => workspaceAction(`/api/workspaces/${encodeURIComponent(id)}/select`, "PUT")}
    apiState={{ kind: state, detail }}
    onRetry={() => void load()}
    onSignOut={() => void signOut()}
  />;
}

function AuthPage({ mode, username, error, busy, oidcEnabled, resetComplete = false, onReset, onBackToLogin, onSubmit }: { mode: "login" | "change-password" | "reset-password"; username?: string; error: string; busy: boolean; oidcEnabled: boolean; resetComplete?: boolean; onReset?: () => void; onBackToLogin?: () => void; onSubmit: (event: React.FormEvent<HTMLFormElement>) => void }) {
  const changing = mode === "change-password";
  const resettingPassword = mode === "reset-password";
  return <main className="auth-page"><form className="auth-card" onSubmit={onSubmit}>
    <div className="auth-brand"><span className="brand-mark" aria-hidden="true">H</span><span>HaNix Portal</span></div>
    <p className="eyebrow">{changing || resettingPassword ? "ACCOUNT SECURITY" : "SECURE SIGN IN"}</p>
    <h1>{changing ? "Choose a new password" : resettingPassword ? "Reset your password" : "Sign in"}</h1>
    <p className="muted-copy">{changing ? `Welcome, ${username}. Change the temporary password to continue.` : resettingPassword ? "Enter the single-use reset token supplied by your administrator." : "Use your Portal account to continue to your workspace."}</p>
    {resetComplete && <p className="auth-success" role="status">Password reset complete. Sign in with your new password.</p>}
    {changing ? <>
      <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
      <label>New password<input name="newPassword" type="password" minLength={12} maxLength={256} autoComplete="new-password" required /></label>
      <label>Confirm new password<input name="confirmPassword" type="password" minLength={12} maxLength={256} autoComplete="new-password" required /></label>
    </> : resettingPassword ? <>
      <label>Reset token<input name="token" autoComplete="off" spellCheck={false} required /></label>
      <label>New password<input name="newPassword" type="password" minLength={12} maxLength={256} autoComplete="new-password" required /></label>
      <label>Confirm new password<input name="confirmPassword" type="password" minLength={12} maxLength={256} autoComplete="new-password" required /></label>
    </> : <>
      <label>Username<input name="username" autoComplete="username" autoFocus required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
    </>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Please wait…" : changing ? "Update password" : resettingPassword ? "Reset password" : "Sign in"}</button>
    {!changing && !resettingPassword && oidcEnabled && <><div className="auth-divider" aria-hidden="true"><span>OR</span></div><a className="auth-sso-link" href="/api/auth/oidc/start">Sign in with Authentik</a></>}
    {resettingPassword ? <button className="auth-reset-link" type="button" onClick={onBackToLogin}>Back to sign in</button> : !changing && <button className="auth-reset-link" type="button" onClick={onReset}>Use a password reset token</button>}
  </form></main>;
}
