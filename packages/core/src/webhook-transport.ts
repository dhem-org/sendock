import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { SendockError } from "./access.js";

export type TransportOptions = { timeoutMs?: number; localOrigin?: string };

type Failure = "unsafe_destination" | "timeout" | "response_too_large" | "network";
type PostResult = { status: number | null; error: Failure | null };

const defaultTimeoutMs = 5_000;
const maxResponseBytes = 64 * 1024;
const maxResponseHeaderBytes = 16 * 1024;

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(address, prefix);
}
blocked.addAddress("168.63.129.16"); // Azure platform virtual IP, not a public destination.
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  blocked.addSubnet(address, prefix, "ipv6");
}
const globalV6 = new BlockList();
// Excludes IPv4-mapped, translation, loopback, local and multicast address space.
globalV6.addSubnet("2000::", 3, "ipv6");

function isPublic({ address, family }: LookupAddress) {
  if (isIP(address) !== family || address.includes("%")) return false;
  if (family === 4) return !blocked.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

class TransportFailure extends Error {
  constructor(readonly kind: Failure) {
    super(kind);
  }
}

function unsafe(): never {
  throw new TransportFailure("unsafe_destination");
}

async function destination(input: string, localOrigin: string | undefined) {
  // Avoid WHATWG normalizations that could hide credentials, fragments or alternate local origins.
  const authority = /^(https?:\/\/[^/?#]+)/i.exec(input)?.[1];
  // biome-ignore lint/suspicious/noControlCharactersInRegex: URL parsing can silently strip controls.
  if (!authority || /[\s\\\u0000-\u001f\u007f#]/u.test(input) || authority.includes("@")) unsafe();
  const url = URL.parse(input);
  if (!url || url.username || url.password || url.port === "0") unsafe();
  if (localOrigin === authority && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(localOrigin)) {
    return { url, address: { address: "127.0.0.1", family: 4 } };
  }
  if (url.protocol !== "https:") unsafe();

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const name = hostname.replace(/\.$/, "");
  if (
    !family &&
    (!name.includes(".") || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(name))
  )
    unsafe();

  const addresses = family
    ? [{ address: hostname, family }]
    : await lookup(hostname, { all: true });
  const [address] = addresses;
  // Fail on mixed public/private answers rather than choosing a public answer from the set.
  if (!address || !addresses.every(isPublic)) unsafe();
  return { url, address };
}

async function withDeadline<T>(timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new TransportFailure("timeout");
  }
  const controller = new AbortController();
  const timeout = new TransportFailure("timeout");
  let timer: NodeJS.Timeout | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(timeout);
        controller.abort(timeout);
      }, timeoutMs);
    });
    return await Promise.race([deadline, operation(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}

export async function validateDestination(url: string, options?: TransportOptions): Promise<void> {
  try {
    await withDeadline(options?.timeoutMs ?? defaultTimeoutMs, () =>
      destination(url, options?.localOrigin),
    );
  } catch {
    throw new SendockError("invalid_request", "Use a public HTTPS webhook URL.");
  }
}

const reservedHeaders = new Set([
  "host",
  "content-length",
  "connection",
  "expect",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function send(
  url: URL,
  address: LookupAddress,
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  signal.throwIfAborted(); // A timed-out OS lookup can still resolve later.
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
  const requestHeaders = Object.fromEntries(
    Object.entries(headers).filter(([name]) => !reservedHeaders.has(name.toLowerCase())),
  );
  requestHeaders["content-length"] = String(Buffer.byteLength(body));
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<number | null>((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: requestHeaders,
        agent: false,
        lookup: pinnedLookup,
        signal,
        maxHeaderSize: maxResponseHeaderBytes,
        insecureHTTPParser: false,
        rejectUnauthorized: true,
      },
      (response) => {
        let bytes = 0;
        const tooLarge = () => {
          reject(new TransportFailure("response_too_large"));
          response.destroy();
        };
        response.once("error", reject);
        if (Number(response.headers["content-length"]) > maxResponseBytes) {
          tooLarge();
          return;
        }
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxResponseBytes) tooLarge();
        });
        response.once("end", () => resolve(response.statusCode ?? null));
      },
    );
    req.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? null);
    });
    req.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "HPE_HEADER_OVERFLOW" ? new TransportFailure("response_too_large") : error,
      );
    });
    req.end(body);
  });
}

export async function postWebhook(
  url: string,
  body: string,
  headers: Record<string, string>,
  options?: TransportOptions,
): Promise<PostResult> {
  try {
    const status = await withDeadline(options?.timeoutMs ?? defaultTimeoutMs, async (signal) => {
      const target = await destination(url, options?.localOrigin);
      return send(target.url, target.address, body, headers, signal);
    });
    return { status, error: null };
  } catch (error) {
    return { status: null, error: error instanceof TransportFailure ? error.kind : "network" };
  }
}
