export type ProblemCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "unavailable"
  | "internal_error";

export class PortalError extends Error {
  constructor(
    readonly status: number,
    readonly code: ProblemCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "PortalError";
  }
}

export interface ApiProblem {
  type: "about:blank";
  title: string;
  status: number;
  code: ProblemCode;
  detail: string;
  requestId: string;
  retryable: boolean;
}

const titles: Record<ProblemCode, string> = {
  bad_request: "Request could not be processed",
  unauthorized: "Sign in required",
  forbidden: "Access denied",
  not_found: "Resource not found",
  conflict: "Request conflicts with current state",
  unavailable: "Service temporarily unavailable",
  internal_error: "Request could not be completed",
};

export function toApiProblem(error: unknown, requestId = crypto.randomUUID()): {
  status: number;
  body: ApiProblem;
} {
  const known = error instanceof PortalError ? error : null;
  const code = known?.code ?? "internal_error";
  const status = known?.status ?? 500;
  return {
    status,
    body: {
      type: "about:blank",
      title: titles[code],
      status,
      code,
      detail: known?.message ?? "The request failed. Try again, or contact an administrator if the problem continues.",
      requestId,
      retryable: known?.retryable ?? false,
    },
  };
}
