import type { ReactNode } from "react";
import { AlertCircle, CircleCheck, Info, LoaderCircle, ShieldAlert, WifiOff } from "lucide-react";
import { Button } from "./button";

export type StateKind = "loading" | "empty" | "denied" | "offline" | "error" | "ready";

const icons = {
  loading: LoaderCircle,
  empty: Info,
  denied: ShieldAlert,
  offline: WifiOff,
  error: AlertCircle,
  ready: CircleCheck,
};

export function StatePanel({
  kind,
  title,
  detail,
  action,
  children,
}: {
  kind: StateKind;
  title: string;
  detail: string;
  action?: { label: string; onClick: () => void };
  children?: ReactNode;
}) {
  const Icon = icons[kind];
  return (
    <section className={`state-panel state-${kind}`} aria-labelledby="state-title">
      <Icon aria-hidden="true" className={kind === "loading" ? "spin" : ""} size={20} />
      <div className="state-copy">
        <h2 id="state-title">{title}</h2>
        <p>{detail}</p>
        {children}
        {action && (
          <Button className="state-action" intent="secondary" onClick={action.onClick}>
            {action.label}
          </Button>
        )}
      </div>
    </section>
  );
}
