import {
  addSuppression,
  emailFilters,
  type EmailFilters,
  type EmailPage,
  pageQuery,
  type PageQuery,
  type ListInput,
  type DeliveryEvent,
  type Suppression,
  type DeliveryReason,
} from "@sendock/contracts";
import {
  SendockError,
  type RequireAccess,
  type Context,
  parse,
  found,
  idOf,
  page,
} from "./access.js";

export interface ProviderEvent {
  correlationId: string;
  messageId: string;
  eventId: string;
  address: string;
  status:
    | "submitted"
    | "delivered"
    | "deferred"
    | "bounced"
    | "complained"
    | "rejected"
    | "failed"
    | "suppressed";
  occurredAt: Date;
  reason?: DeliveryReason;
}
export interface HistoryStore {
  emails(org: string, query: EmailFilters): Promise<EmailPage>;
  ingest(event: ProviderEvent): Promise<boolean>;
  events(org: string, id: string, query: PageQuery): Promise<DeliveryEvent[] | null>;
  list(org: string, query: PageQuery): Promise<Suppression[]>;
  add(org: string, address: string, keyId?: string): Promise<Suppression>;
  remove(org: string, id: string, keyId?: string): Promise<boolean>;
}

export function historyService(store: HistoryStore, authorize: RequireAccess) {
  const admin = (ctx: Context) => authorize(ctx, "suppressions:manage");
  return {
    async emails(input: unknown, ctx: Context) {
      const { organizationId } = await authorize(ctx, "emails:read");
      const filters = parse(emailFilters, input, "Check the search, dates and page number.");
      if (filters.start && filters.end && filters.start > filters.end)
        throw new SendockError("invalid_request", "Start date must not follow end date.");
      return store.emails(organizationId, filters);
    },
    async events(id: string, input: ListInput, ctx: Context) {
      const { organizationId } = await authorize(ctx, "emails:read");
      const query = parse(pageQuery, input, "Use limit 1–100 and an optional event UUID.");
      return page(found(await store.events(organizationId, idOf(id), query)), query.limit);
    },
    suppressions: {
      async list(input: ListInput, ctx: Context) {
        const { organizationId } = await admin(ctx);
        const query = parse(pageQuery, input, "Use limit 1–100 and an optional after UUID.");
        return page(await store.list(organizationId, query), query.limit);
      },
      async add(input: { address: string }, ctx: Context) {
        const { organizationId, keyId } = await admin(ctx);
        const { address } = parse(addSuppression, input, "Provide a single recipient address.");
        return store.add(organizationId, address.toLowerCase(), keyId);
      },
      async remove(id: string, ctx: Context) {
        const { organizationId, keyId } = await admin(ctx);
        found(await store.remove(organizationId, idOf(id), keyId));
      },
    },
  };
}
