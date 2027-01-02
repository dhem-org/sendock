import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

// Only transaction-local parameterized SQL. Never retain the tag or call external services.
export type HostQuery = <T extends Record<string, unknown> = Record<string, unknown>>(
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<T[]>;

export type MarketingLimits = {
  enabled: boolean;
  contactLimit: number | null;
  monthlyLimit: number | null;
  reservation: number;
  sharedLimit: number | null;
  periodUsed?: number;
};
export type HostHooks = {
  marketing?: (query: HostQuery, organizationId: string) => Promise<MarketingLimits>;
  intake?: (
    query: HostQuery,
    organizationId: string,
    recipients: number,
    classification?: "marketing" | "transactional",
  ) => Promise<void>;
  claim?: (
    query: HostQuery,
    organizationId: string,
    classification?: "marketing" | "transactional",
  ) => Promise<boolean>;
  domain?: (query: HostQuery, organizationId: string) => Promise<void>;
};

export function hostQuery(tx: NodePgDatabase): HostQuery {
  return async <T extends Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => (await tx.execute(sql(strings, ...values.map((value) => sql.param(value))))).rows as T[];
}
