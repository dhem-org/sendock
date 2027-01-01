import type { Auth, Requester } from "./workspace";
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
const hints: Record<string, string> = {
  invalid_request: "Check the fields and try again.",
  unauthorized: "Sign in again to continue.",
  forbidden: "Your role does not allow this action.",
  not_found: "This resource is no longer available.",
  domain_conflict: "This domain is already registered.",
  quota_exceeded: "The sending quota has been reached.",
  rate_limited: "Too many requests. Please wait a minute and try again.",
  state_conflict: "This changed recently. Refresh and try again.",
  sending_suspended: "Sending is suspended for this organization.",
  sandbox_restricted: "This recipient is outside your sandbox allowlist.",
  EMAIL_NOT_VERIFIED: "Verify your email before signing in.",
  INVALID_EMAIL_OR_PASSWORD: "Email or password is incorrect.",
  INVALID_TOKEN: "This link has expired or has already been used.",
};
export function requester(auth: Auth, account = false): Requester {
  return async <T>(
    path: string,
    body?: unknown,
    method?: string,
    headers?: Record<string, string>,
  ) => {
    const url =
      auth.config.apiBase.replace(/\/$/, "") + (account ? "/api/auth" : "/api/dashboard") + path;
    const response = await fetch(url, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      credentials: auth.config.auth.mode === "logto" ? "omit" : "include",
      cache: "no-store",
      redirect: "error",
      headers: {
        ...(!account ? { "X-Sendock-Dashboard": "1", ...(await auth.headers?.()) } : {}),
        ...headers,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => {
      throw new Error("Cannot reach Sendock. Check your connection and try again.");
    });
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const info = data?.error ?? data;
      const fallback =
        response.status === 429
          ? hints.rate_limited
          : response.status === 403 && account
            ? "Use a valid invitation or setup code for this email."
            : response.status >= 500
              ? "The service is unavailable. Try again shortly."
              : "Check the details and try again.";
      throw new HttpError(
        response.status,
        (!account && info?.message) || hints[info?.code] || fallback,
        info?.code,
      );
    }
    return data as T;
  };
}
