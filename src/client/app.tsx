import { useEffect, useState } from "react";
import { PortalShell } from "./shell";
import type { PortalApplication, PortalSession, PortalWorkspace } from "./types";
import type { StateKind } from "./state-panel";
import { previewApplications, previewSession, previewWorkspaces } from "./dev-fixtures";

interface PortalBootstrap {
  session: PortalSession;
  applications: PortalApplication[];
  workspaces: PortalWorkspace[];
}

const empty: PortalBootstrap = {
  session: { username: "", displayName: "", permissions: [] },
  applications: [],
  workspaces: [],
};

export function App() {
  const [data, setData] = useState<PortalBootstrap>(import.meta.env.DEV
    ? { session: previewSession, applications: previewApplications, workspaces: previewWorkspaces }
    : empty);
  const [state, setState] = useState<StateKind>(import.meta.env.DEV ? "ready" : "loading");
  const [detail, setDetail] = useState("Sign in to load your Portal session.");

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
      setState("ready");
    } catch (error) {
      setState("offline");
      setDetail(error instanceof Error ? error.message : "The Portal service could not be reached.");
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem("hanix-portal-theme") === "light" ? "light" : "dark";
    if (!import.meta.env.DEV) void load();
  }, []);

  return <PortalShell session={data.session} applications={data.applications} workspaces={data.workspaces} apiState={{ kind: state, detail }} onRetry={() => void load()} />;
}
