import type { PortalApplication } from "../client/types";

export interface ApplicationDirectoryProvider {
  list(): Promise<PortalApplication[]>;
}

interface DirectoryRecord {
  instanceId: string;
  appId: string;
  title: string;
  description?: string;
  version: string;
  domain: string;
  state: "healthy";
}

type FetchRequest = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validDomain(value: unknown): value is string {
  return typeof value === "string"
    && value.length <= 253
    && value.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function privateIpv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  return octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

function parseRecord(value: unknown): DirectoryRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { instanceId, appId, title, description, version, domain, state } = value;
  if (typeof instanceId !== "string" || !/^[a-z][a-z0-9-]{1,62}$/.test(instanceId)) return undefined;
  if (typeof appId !== "string" || !/^[a-z][a-z0-9.-]{1,126}$/.test(appId)) return undefined;
  if (typeof title !== "string" || title.length < 1 || title.length > 120) return undefined;
  if (description !== undefined && (typeof description !== "string" || description.length > 500)) return undefined;
  if (typeof version !== "string" || version.length < 1 || version.length > 128) return undefined;
  if (!validDomain(domain) || state !== "healthy") return undefined;
  return {
    instanceId,
    appId,
    title,
    ...(typeof description === "string" ? { description } : {}),
    version,
    domain,
    state,
  };
}

export class ControllerApplicationDirectory implements ApplicationDirectoryProvider {
  private readonly url: URL;
  private readonly request: FetchRequest;

  constructor(url: string, request: FetchRequest = (input, init) => fetch(input, init)) {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" || !privateIpv4(parsed.hostname) || parsed.username || parsed.password || parsed.pathname !== "/v1/app-directory" || parsed.search || parsed.hash) {
      throw new Error("Controller application directory URL must be a private HTTP endpoint.");
    }
    this.url = parsed;
    this.request = request;
  }

  async list(): Promise<PortalApplication[]> {
    let response: Response;
    try {
      response = await this.request(this.url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(2000),
        redirect: "error",
      });
    } catch {
      throw new Error("Controller application directory is unavailable.");
    }
    if (!response.ok) throw new Error("Controller application directory is unavailable.");
    const length = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(length) && length > 262_144) throw new Error("Controller application directory response is too large.");
    const text = await response.text();
    if (text.length > 262_144) throw new Error("Controller application directory response is too large.");
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error("Controller application directory response is invalid.");
    }
    if (!isRecord(payload) || payload.schemaVersion !== 1 || !Array.isArray(payload.applications)) {
      throw new Error("Controller application directory response is invalid.");
    }
    if (payload.applications.length > 256) throw new Error("Controller application directory response is too large.");
    return payload.applications.flatMap((value) => {
      const record = parseRecord(value);
      return record ? [{
        id: record.instanceId,
        name: record.title,
        description: record.description ?? "",
        url: `https://${record.domain}`,
        version: record.version,
        state: record.state,
      }] : [];
    });
  }
}
