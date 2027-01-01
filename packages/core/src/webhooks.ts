import { randomUUID } from "node:crypto";
import {
  type CreateWebhook,
  createWebhook,
  type ListInput,
  type PageQuery,
  pageQuery,
  type UpdateWebhook,
  updateWebhook,
  type Webhook,
  type WebhookAttempt,
  type WebhookDelivery,
  webhookPayload,
} from "@sendock/contracts";
import {
  type Context,
  found,
  idOf,
  page,
  parse,
  type RequireAccess,
  SendockError,
} from "./access.js";
import type { Metrics, Queue } from "./index.js";
import { webhookSigner } from "./webhook-signing.js";
import { postWebhook, type TransportOptions, validateDestination } from "./webhook-transport.js";

type Handoff = {
  org: string;
  endpointId: string;
  eventId: string;
  payload: string;
  url: string;
  secrets: string[];
  attempt: number;
  cycle: number;
};
export type WebhookResult = Pick<WebhookAttempt, "error" | "httpStatus">;
export interface WebhookStore {
  create(org: string, id: string, input: CreateWebhook, sealed: string): Promise<Webhook>;
  list(org: string, query: PageQuery): Promise<Webhook[]>;
  get(org: string, id: string): Promise<Webhook | null>;
  change(
    org: string,
    id: string,
    change: UpdateWebhook | { rotate: string } | "delete",
  ): Promise<Webhook | null>;
  test(org: string, id: string): Promise<WebhookDelivery | null>;
  deliveries(org: string, id: string, query: PageQuery): Promise<WebhookDelivery[] | null>;
  payload(org: string, id: string): Promise<string | null>;
  delivery(org: string, id: string): Promise<WebhookDelivery | null>;
  attempts(org: string, id: string, query: PageQuery): Promise<WebhookAttempt[] | null>;
  replay(org: string, id: string): Promise<WebhookDelivery | null>;
  reserveBatch(): Promise<string[]>;
  claim(id: string, maxAttempts: number): Promise<Handoff | null>;
  finish(
    id: string,
    attempt: number,
    result: WebhookResult,
    retrySeconds: number | null,
  ): Promise<void>;
}
export type WebhookOptions = TransportOptions & {
  encryptionKey: string;
  queue?: Queue;
  maxAttempts?: number;
};

export function webhookService(
  store: WebhookStore | undefined,
  authorize: RequireAccess,
  options?: WebhookOptions,
  metrics?: Metrics,
) {
  const queue = options?.queue;
  function observe(outcome: "succeeded" | "retry" | "failed") {
    try {
      metrics?.webhook?.(outcome);
    } catch {
      /* Observer failures do not affect delivery. */
    }
  }
  const signer = options && webhookSigner(options.encryptionKey);
  const max = options?.maxAttempts ?? 8;
  const timeout = options?.timeoutMs ?? 5000;
  if (
    !Number.isInteger(max) ||
    max < 1 ||
    max > 20 ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > 30000
  )
    throw new RangeError("Use 1–20 webhook attempts and a 1–30000 ms deadline");
  if (options && !store) throw new Error("Webhook store required");
  async function access(ctx: Context) {
    const { organizationId: org } = await authorize(ctx, "webhooks:manage");
    if (!store) throw new SendockError("webhooks_unavailable");
    return { org, db: store };
  }
  function requireSigner() {
    if (!signer)
      throw new SendockError(
        "webhooks_unavailable",
        "Configure webhook encryption on the API and worker.",
      );
    return signer;
  }
  const query = (input: ListInput) =>
    parse(pageQuery, input, "Use limit 1–100 and an optional after UUID.");
  return {
    webhooks: {
      async create(input: CreateWebhook, ctx: Context) {
        const { org, db } = await access(ctx);
        const data = parse(createWebhook, input, "Supply a URL and unique event subscriptions.");
        const id = randomUUID();
        const { secret, sealed } = requireSigner().issue(org, id);
        await validateDestination(data.url, options);
        return { ...(await db.create(org, id, data, sealed)), secret };
      },
      async list(input: ListInput, ctx: Context) {
        const { org, db } = await access(ctx);
        const q = query(input);
        return page(await db.list(org, q), q.limit);
      },
      async get(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        return found(await db.get(org, idOf(id)));
      },
      async update(id: string, input: UpdateWebhook, ctx: Context) {
        const { org, db } = await access(ctx);
        const patch = parse(updateWebhook, input, "Supply url, events or enabled.");
        if (patch.url || patch.enabled) requireSigner();
        if (patch.url) await validateDestination(patch.url, options);
        return found(await db.change(org, idOf(id), patch));
      },
      async rotate(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        const endpoint = idOf(id);
        const { secret, sealed } = requireSigner().issue(org, endpoint);
        return { ...found(await db.change(org, endpoint, { rotate: sealed })), secret };
      },
      async delete(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        found(await db.change(org, idOf(id), "delete"));
      },
      async test(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        requireSigner();
        return found(await db.test(org, idOf(id)));
      },
      async deliveries(id: string, input: ListInput, ctx: Context) {
        const { org, db } = await access(ctx);
        const q = query(input);
        return page(found(await db.deliveries(org, idOf(id), q)), q.limit);
      },
      async payload(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        return webhookPayload.parse(JSON.parse(found(await db.payload(org, idOf(id)))));
      },
      async delivery(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        return found(await db.delivery(org, idOf(id)));
      },
      async attempts(id: string, input: ListInput, ctx: Context) {
        const { org, db } = await access(ctx);
        const q = query(input);
        return page(found(await db.attempts(org, idOf(id), q)), q.limit);
      },
      async replay(id: string, ctx: Context) {
        const { org, db } = await access(ctx);
        requireSigner();
        return found(await db.replay(org, idOf(id)));
      },
    },
    webhookDispatch:
      queue && store && signer
        ? {
            queue,
            async relay() {
              const ids = await store.reserveBatch();
              if (ids.length) await queue.publish(ids);
            },
            async process(id: string) {
              const job = await store.claim(id, max);
              if (!job) return;
              let headers: Record<string, string>;
              try {
                headers = signer.headers(
                  job.org,
                  job.endpointId,
                  job.secrets,
                  job.eventId,
                  job.payload,
                );
              } catch {
                await store.finish(id, job.attempt, { httpStatus: null, error: "signing" }, null);
                observe("failed");
                return;
              }
              const { status, error } = await postWebhook(job.url, job.payload, headers, options);
              const failure = error ?? (status && status >= 200 && status < 300 ? null : "http");
              const backoff = Math.min(3600, 5 * 4 ** (job.cycle - 1));
              const delay =
                failure && job.cycle < max ? Math.ceil(backoff * (0.5 + Math.random() / 2)) : null;
              await store.finish(id, job.attempt, { httpStatus: status, error: failure }, delay);
              observe(delay !== null ? "retry" : failure ? "failed" : "succeeded");
            },
          }
        : undefined,
  };
}
