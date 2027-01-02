import { webhookService, type WebhookOptions, type WebhookStore } from "./webhooks.js";
export type { WebhookStore, WebhookOptions } from "./webhooks.js";
import { usageService, type UsageStore } from "./usage.js";
export type { UsageStore, PolicyChange } from "./usage.js";
export type { SendingPolicy, PolicyInput } from "@sendock/contracts";
import {
  type RequestLimiter,
  access,
  digest,
  SendockError,
  type Authenticate,
  type Authorize,
} from "./access.js";
import { domainService, type DomainStore } from "./domains.js";
import { keyService, type KeyStore } from "./keys.js";
import { historyService, type HistoryStore, type ProviderEvent } from "./history.js";
export type { HistoryStore, ProviderEvent } from "./history.js";
import type { DnsOptions, ProviderDomains } from "./dns.js";
export {
  SendockError,
  digest,
  dashboardAuth,
  generateCredential,
  type Authenticate,
  type Authorize,
  type Grant,
  type RequestLimiter,
  type Credential,
  type Context,
} from "./access.js";
export type { Permission, DeliveryReason } from "@sendock/contracts";
export type { DnsOptions, DnsResolver, ProviderDomains, RecordRequirement } from "./dns.js";
export type { DomainStore } from "./domains.js";
export type { KeyStore } from "./keys.js";
import {
  emailId,
  idempotencyKey,
  sendEmail,
  type Email,
  type SendEmail,
  type RecipientStatus,
  type DeliveryReason,
} from "@sendock/contracts";

import { contactService, type ContactStore } from "./contacts.js";
export type { ContactStore } from "./contacts.js";
export type Classification = "transactional" | "marketing";
export type Message = {
  classification?: Classification;
  topicId?: string;
  from: string;
  to: string[];
  subject: string;
  text?: string;
  html?: string;
};
export type Delivery = Omit<Message, "to"> & {
  to: string;
  recipientId: string;
  attempt: number;
  correlationId?: string;
  unsubscribeUrl?: string;
  preferencesUrl?: string;
};
export type Outcome = Extract<
  RecipientStatus,
  "submitted" | "deferred" | "failed" | "unknown" | "rejected"
>;
export type Submission = { status: Outcome; messageId?: string; reason?: DeliveryReason };
export interface Provider {
  policy?: string;
  domains?: ProviderDomains;
  send(delivery: Delivery): Promise<Outcome | Submission>;
}
export interface Queue {
  publish(ids: string[]): Promise<void>;
  consume(process: (id: string) => Promise<void>, concurrency: number): { close(): Promise<void> };
}
export interface Database {
  contacts?: ContactStore;
  usage?: UsageStore;
  webhooks?: WebhookStore;
  domains: DomainStore;
  history: HistoryStore;
  keys: KeyStore;
  findKey: Authenticate; // Receives only a SHA-256 digest.
  accept(
    organizationId: string,
    message: Message,
    idempotency?: { key: string; hash: string },
    domainId?: string,
    policy?: string,
  ): Promise<{ id: string; replayed: boolean }>;
  get(organizationId: string, id: string): Promise<Email | null>;
  reserveBatch(channel?: Classification): Promise<string[]>;
  claim(recipientId: string, policy?: string, channel?: Classification): Promise<Delivery | null>;
  finish(delivery: Delivery, outcome: Submission, retrySeconds: number): Promise<void>;
}
export interface Logger {
  error(
    event:
      | "request_error"
      | "relay_error"
      | "dispatch_error"
      | "queue_error"
      | "database_error"
      | "webhook_error"
      | "feedback_error",
  ): void;
}
export interface Metrics {
  webhook?(outcome: "succeeded" | "retry" | "failed"): void;
  increment(event: RecipientStatus, source: "api" | "dispatch" | "provider"): void;
}
type Options = DnsOptions & {
  database: Database;
  auth?: Authenticate;
  authorize?: Authorize;
  requestLimiter?: RequestLimiter;
  webhooks?: WebhookOptions;
  marketing?: { queue: Queue; provider: Provider };
  logger?: Logger;
  metrics?: Metrics;
} & ({ queue: Queue; provider: Provider } | { queue?: never; provider?: never });

export function createSendock(options: Options) {
  const { database, auth, logger, metrics, queue, provider } = options;
  if (queue && queue === options.webhooks?.queue)
    throw new Error("Use an independent webhook queue");
  const marketing = options.marketing;
  if (
    marketing &&
    (marketing.queue === queue ||
      marketing.queue === options.webhooks?.queue ||
      marketing.provider.policy !== provider?.policy)
  )
    throw new Error("Marketing needs an independent queue and matching domain policy");
  const authorize = access(
    auth ?? ((token) => database.findKey(digest(token))),
    options.authorize,
    options.requestLimiter ?? database.usage?.limit,
  );
  const providerDomains = options.providerDomains ?? provider?.domains;
  if (provider && providerDomains && provider.policy !== providerDomains.policy)
    throw new Error("Provider policies must match");
  const history = historyService(database.history, authorize);
  function report(event: Parameters<Logger["error"]>[0]) {
    try {
      logger?.error(event);
    } catch {
      /* Telemetry must not change delivery semantics. */
    }
  }
  function count(...args: Parameters<Metrics["increment"]>) {
    try {
      metrics?.increment(...args);
    } catch {
      /* Optional observer. */
    }
  }
  function dispatcher(channel: Classification, queue?: Queue, provider?: Provider) {
    return queue && provider
      ? {
          queue,
          async relay() {
            const ids = await database.reserveBatch(channel);
            if (ids.length) await queue.publish(ids);
          },
          async process(id: string) {
            const delivery = await database.claim(id, provider.policy, channel);
            if (!delivery) return;
            // A thrown error can mean the provider accepted DATA but the reply was lost.
            let outcome: Submission;
            try {
              const result = await provider.send(delivery);
              outcome = typeof result === "string" ? { status: result } : result;
            } catch {
              outcome = { status: "unknown" };
            }
            if (outcome.status === "deferred" && delivery.attempt >= 4)
              outcome = { status: "failed", reason: "retry_exhausted" };
            if (!outcome.reason) {
              const defaults = {
                deferred: "temporary_failure",
                failed: "permanent_failure",
                unknown: "ambiguous",
                rejected: "provider_rejected",
              } as const;
              if (outcome.status !== "submitted")
                outcome = { ...outcome, reason: defaults[outcome.status] };
            }
            await database.finish(delivery, outcome, 5 * 2 ** (delivery.attempt - 1));
            count(outcome.status, "dispatch");
          },
        }
      : undefined;
  }
  return {
    marketing: contactService(database.contacts, authorize),
    report,
    ...usageService(database.usage, authorize),
    ...webhookService(database.webhooks, authorize, options.webhooks, metrics),
    suppressions: history.suppressions,
    // Trusted provider adapter only. Never mount this as a bearer API operation.
    async ingest(event: ProviderEvent) {
      if (await database.history.ingest(event)) count(event.status, "provider");
    },
    domains: domainService(
      database.domains,
      authorize,
      providerDomains ? { ...options, providerDomains } : options,
    ),
    apiKeys: keyService(database.keys, authorize),
    emails: {
      list: history.emails,
      events: history.events,
      async send(input: SendEmail, { token, key }: { token: string; key?: string | undefined }) {
        const parsed = sendEmail.safeParse(input);
        const { organizationId: org, domainId } = await authorize(
          { token },
          parsed.data?.classification === "marketing" ? "marketing:send" : "emails:send",
        );
        if (!parsed.success || (key !== undefined && !idempotencyKey.safeParse(key).success))
          throw new SendockError(
            "invalid_request",
            "Check sender, recipients, subject, body and Idempotency-Key.",
          );
        const { from, to, subject, html } = parsed.data;
        const message: Message = { from, to: Array.isArray(to) ? to : [to], subject };
        if (parsed.data.classification === "marketing") {
          message.classification = "marketing";
          if (parsed.data.topicId) message.topicId = parsed.data.topicId;
        }
        if ("text" in parsed.data) message.text = parsed.data.text;
        if (html !== undefined) message.html = html;
        const accepted = await database.accept(
          org,
          message,
          key ? { key, hash: digest(JSON.stringify(message)) } : undefined,
          domainId ?? undefined,
          providerDomains?.policy,
        );
        if (!accepted.replayed) count("accepted", "api");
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
    dispatch: dispatcher("transactional", queue, provider),
    marketingDispatch: dispatcher("marketing", marketing?.queue, marketing?.provider),
  };
}
export type Sendock = ReturnType<typeof createSendock>;
