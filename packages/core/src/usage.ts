import {
  resourceId,
  sendingPolicy,
  usageQuery,
  type PolicyInput,
  type SendingPolicy,
  type Totals,
  type UsageSummary,
} from "@sendock/contracts";
import {
  parse,
  SendockError,
  type RequestLimiter,
  type Context,
  type RequireAccess,
} from "./access.js";

export type PolicyChange = SendingPolicy | "suspend" | "restore";
export interface UsageStore {
  change(org: string, change: PolicyChange, actor: string): Promise<void>;
  limit: RequestLimiter;
  days(org: string, days: number): Promise<(Totals & { date: string })[]>;
  summary(org: string): Promise<UsageSummary>;
}
export function usageService(store: UsageStore | undefined, authorize: RequireAccess) {
  function required() {
    if (!store) throw new Error("Usage store required");
    return store;
  }
  return {
    // Trusted host operation. Never derive the actor, org or limits from a send request.
    async configurePolicy(org: string, input: PolicyInput | "suspend" | "restore", actor: string) {
      if (!/^[a-z0-9_.:-]{1,100}$/i.test(actor))
        throw new SendockError("invalid_request", "Use a non-sensitive actor ID.");
      const policy =
        typeof input === "string" && (input === "suspend" || input === "restore")
          ? input
          : parse(sendingPolicy, input, "Invalid sending policy.");
      await required().change(parse(resourceId, org, "Invalid organization."), policy, actor);
    },
    usage: {
      async list(input: unknown, ctx: Context) {
        const { organizationId } = await authorize(ctx, "usage:read");
        const { days } = parse(usageQuery, input, "Use days from 1 to 90.");
        return { data: await required().days(organizationId, days) };
      },
      async summary(ctx: Context) {
        const { organizationId } = await authorize(ctx, "usage:read");
        return required().summary(organizationId);
      },
    },
  };
}
