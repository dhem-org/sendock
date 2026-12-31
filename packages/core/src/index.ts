import { access, digest, SendockError, type Authenticate, type Authorize } from "./access.js";
import { domainService, type DomainStore } from "./domains.js";
import { keyService, type KeyStore } from "./keys.js";
import type { DnsOptions } from "./dns.js";
export {
  SendockError,
  digest,
  dashboardAuth,
  generateCredential,
  type Authenticate,
  type Authorize,
  type Grant,
  type Credential,
  type Context,
} from "./access.js";
export type { Permission } from "@sendock/contracts";
export type { DnsOptions, DnsResolver, RecordRequirement } from "./dns.js";
export type { DomainStore } from "./domains.js";
export type { KeyStore } from "./keys.js";
import {
  emailId,
  idempotencyKey,
  sendEmail,
  type Email,
  type SendEmail,
  type RecipientStatus,
} from "@sendock/contracts";

export type Message = { from: string; to: string[]; subject: string; text?: string; html?: string };
export type Delivery = Omit<Message, "to"> & { to: string; recipientId: string; attempt: number };
export type Outcome = Extract<RecipientStatus, "submitted" | "deferred" | "failed" | "unknown">;
export interface Provider {
  send(delivery: Delivery): Promise<Outcome>;
}
export interface Queue {
  publish(recipientIds: string[]): Promise<void>;
  consume(
    process: (recipientId: string) => Promise<void>,
    concurrency: number,
  ): { close(): Promise<void> };
}
export interface Database {
  domains: DomainStore;
  keys: KeyStore;
  findKey: Authenticate; // Receives only a SHA-256 digest.
  accept(
    organizationId: string,
    message: Message,
    idempotency?: { key: string; hash: string },
    domainId?: string,
  ): Promise<{ id: string; replayed: boolean }>;
  get(organizationId: string, id: string): Promise<Email | null>;
  reserveBatch(): Promise<string[]>;
  claim(recipientId: string): Promise<Delivery | null>;
  finish(delivery: Delivery, outcome: Outcome, retrySeconds: number): Promise<void>;
}
export interface Logger {
  error(
    event: "request_error" | "relay_error" | "dispatch_error" | "queue_error" | "database_error",
  ): void;
}
export interface Metrics {
  increment(event: "accepted" | Outcome): void;
}
type Options = DnsOptions & {
  database: Database;
  auth?: Authenticate;
  authorize?: Authorize;
  logger?: Logger;
  metrics?: Metrics;
} & ({ queue: Queue; provider: Provider } | { queue?: never; provider?: never });

export function createSendock(options: Options) {
  const { database, auth, logger, metrics, queue, provider } = options;
  const authorize = access(auth ?? ((token) => database.findKey(digest(token))), options.authorize);
  function report(event: Parameters<Logger["error"]>[0]) {
    try {
      logger?.error(event);
    } catch {
      /* Telemetry must not change delivery semantics. */
    }
  }
  function count(event: Parameters<Metrics["increment"]>[0]) {
    try {
      metrics?.increment(event);
    } catch {
      /* Optional observer. */
    }
  }
  return {
    report,
    domains: domainService(database.domains, authorize, options),
    apiKeys: keyService(database.keys, authorize),
    emails: {
      async send(input: SendEmail, { token, key }: { token: string; key?: string | undefined }) {
        const { organizationId: org, domainId } = await authorize({ token }, "emails:send");
        const parsed = sendEmail.safeParse(input);
        if (!parsed.success || (key !== undefined && !idempotencyKey.safeParse(key).success))
          throw new SendockError(
            "invalid_request",
            "Check sender, recipients, subject, body and Idempotency-Key.",
          );
        const { from, to, subject, html } = parsed.data;
        const message: Message = { from, to: Array.isArray(to) ? to : [to], subject };
        if ("text" in parsed.data) message.text = parsed.data.text;
        if (html !== undefined) message.html = html;
        const accepted = await database.accept(
          org,
          message,
          key ? { key, hash: digest(JSON.stringify(message)) } : undefined,
          domainId ?? undefined,
        );
        if (!accepted.replayed) count("accepted");
        return { id: accepted.id };
      },
      async get(id: string, { token }: { token: string }) {
        const { organizationId: org } = await authorize({ token }, "emails:read");
        if (!emailId.safeParse(id).success) throw new SendockError("invalid_request");
        const result = await database.get(org, id);
        if (!result) throw new SendockError("not_found");
        return result;
      },
    },
    dispatch:
      queue && provider
        ? {
            queue,
            async relay() {
              const ids = await database.reserveBatch();
              if (ids.length) await queue.publish(ids);
            },
            async process(id: string) {
              const delivery = await database.claim(id);
              if (!delivery) return;
              // A thrown error can mean the provider accepted DATA but the reply was lost.
              let outcome: Outcome;
              try {
                outcome = await provider.send(delivery);
              } catch {
                outcome = "unknown";
              }
              if (outcome === "deferred" && delivery.attempt >= 4) outcome = "failed";
              await database.finish(delivery, outcome, 5 * 2 ** (delivery.attempt - 1));
              count(outcome);
            },
          }
        : undefined,
  };
}
export type Sendock = ReturnType<typeof createSendock>;
