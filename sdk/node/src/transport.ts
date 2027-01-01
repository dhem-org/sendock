import { setTimeout as sleep } from "node:timers/promises";

export interface SendockOptions {
  apiKey: string;
  /** Full API prefix including /v1. */
  baseUrl: string;
  timeoutMs?: number;
  maxRetries?: number;
}
export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class SendockError extends Error {
  override name = "SendockError";
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly retryAfter?: number,
  ) {
    super(status ? `Sendock HTTP ${status}: ${code}` : `Sendock: ${code}`);
  }
}

export function segment(id: string) {
  if (!id || id === "." || id === "..") throw new TypeError("Invalid id");
  return encodeURIComponent(id);
}

function apiError(response: Response, text: string) {
  let code = "http_error";
  try {
    const value: unknown = JSON.parse(text)?.error?.code;
    if (typeof value === "string" && /^[a-z_]+$/.test(value)) code = value;
  } catch {
    /* Proxies can return non-JSON errors. */
  }
  const header = response.headers.get("retry-after");
  const seconds = header && /^\d+$/.test(header) ? Number(header) : undefined;
  return new SendockError(code, response.status, seconds);
}

export class Transport {
  #key: string;
  #base: string;
  #timeout: number;
  #retries: number;
  constructor({ apiKey, baseUrl, timeoutMs = 30000, maxRetries = 2 }: SendockOptions) {
    const url = new URL(baseUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new TypeError("Invalid baseUrl");
    if (!apiKey.trim() || /\s/.test(apiKey)) throw new TypeError("Invalid apiKey");
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0)
      throw new RangeError("Invalid maxRetries");
    this.#base = url.href.replace(/\/+$/, "");
    this.#key = apiKey;
    this.#timeout = timeoutMs;
    this.#retries = maxRetries;
  }

  protected async request<T>(
    method: string,
    path: string,
    options: RequestOptions,
    body: unknown,
    query: Record<string, string | number | undefined>,
    key?: string,
  ): Promise<T> {
    const url = new URL(this.#base + path);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Authorization: `Bearer ${this.#key}` };
    const payload = JSON.stringify(body);
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (key !== undefined) {
      if (typeof key !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(key))
        throw new TypeError("Invalid idempotencyKey");
      headers["Idempotency-Key"] = key;
    }
    const { signal, timeoutMs = this.#timeout } = options;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
      throw new RangeError("Invalid timeoutMs");
    const retries = method === "GET" || key ? this.#retries : 0;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let error: SendockError;
      try {
        const response = await fetch(url, {
          method,
          headers,
          body: payload ?? null,
          signal: combined,
          redirect: "manual",
        });
        const text = await response.text();
        if (response.status === 204) return undefined as T;
        if (response.ok) {
          try {
            const value: unknown = JSON.parse(text);
            if (value && typeof value === "object" && !Array.isArray(value)) return value as T;
          } catch {
            // Never include the raw response in errors.
          }
          throw new SendockError("invalid_response", response.status);
        }
        error = apiError(response, text);
      } catch (cause) {
        signal?.throwIfAborted();
        if (cause instanceof SendockError) throw cause;
        error = new SendockError(timeout.aborted ? "timeout" : "network_error");
      }
      const delay = Math.max((error.retryAfter ?? 0) * 1000, Math.min(8000, 250 * 2 ** attempt));
      if (
        attempt >= retries ||
        delay > 60000 ||
        (error.status !== undefined && ![408, 429, 500, 502, 503, 504].includes(error.status))
      )
        throw error;
      await sleep(delay, undefined, signal ? { signal } : {});
    }
  }
}
