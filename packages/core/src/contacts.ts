import {
  marketingChange,
  marketingQuery,
  type MarketingQuery,
  type MarketingChange,
  type MarketingResult,
} from "@sendock/contracts";
import { SendockError, parse, type Context, type RequireAccess } from "./access.js";

export interface ContactStore {
  query(org: string, input: MarketingQuery): Promise<MarketingResult>;
  change(org: string, input: MarketingChange): Promise<MarketingResult>;
  public(
    token: string,
    action: "view" | "confirm" | "unsubscribe" | "preferences",
    topics: string[],
  ): Promise<MarketingResult>;
}
export function contactService(store: ContactStore | undefined, authorize: RequireAccess) {
  function configured() {
    if (!store) throw new SendockError("not_found");
    return store;
  }
  return {
    async query(input: MarketingQuery, ctx: Context) {
      const { organizationId } = await authorize(ctx, "contacts:read");
      return configured().query(
        organizationId,
        parse(marketingQuery, input, "Check contact filters, cursor and page size."),
      );
    },
    async change(input: MarketingChange, ctx: Context) {
      const data = parse(
        marketingChange,
        input,
        "Check the action, contact fields and consent evidence.",
      );
      const { organizationId } = await authorize(
        ctx,
        data.action === "settings" ? "marketing:manage" : "contacts:write",
      );
      return configured().change(organizationId, data);
    },
    async public(
      token: string,
      action: Parameters<ContactStore["public"]>[1],
      topics: string[] = [],
    ) {
      if (
        !/^[A-Za-z0-9_-]{32,128}$/.test(token) ||
        topics.length > 200 ||
        topics.some(
          (v) =>
            typeof v !== "string" ||
            !/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(v),
        )
      )
        throw new SendockError("invalid_request");
      return configured().public(token, action, topics);
    },
  };
}
