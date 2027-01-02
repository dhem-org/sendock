import {
  type MarketingQuery,
  type MarketingResult,
  type MarketingChange,
  marketingChange,
} from "@sendock/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useWorkspace } from "./workspace";

export type Contact = NonNullable<MarketingResult["contacts"]>[number];
export type Listing = Extract<MarketingQuery, { action: "list" }>;
export function useMarketing(query: MarketingQuery) {
  const { org, request } = useWorkspace();
  return useQuery({
    queryKey: [org.id, "marketing", query],
    queryFn: () => request<MarketingResult>("/marketing/query", query),
  });
}
export function useChange() {
  const { org, request } = useWorkspace();
  const cache = useQueryClient();
  const [pending, busy] = useState(false);
  const [error, fail] = useState<unknown>();
  const retry = useRef<{ body: string; requestId: string } | undefined>(undefined);
  async function save(change: MarketingChange, done?: (result: MarketingResult) => void) {
    fail(undefined);
    const parsed = marketingChange.safeParse(change);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      fail(new Error(`${issue?.path.join(".")}: ${issue?.message}`));
      return;
    }
    busy(true);
    try {
      // Keep single-use confirmation links out of Query's mutation cache.
      const body = JSON.stringify(parsed.data);
      if (retry.current?.body !== body) retry.current = { body, requestId: crypto.randomUUID() };
      const result = await request<MarketingResult>("/marketing/change", {
        ...parsed.data,
        requestId: retry.current.requestId,
      });
      retry.current = undefined;
      await cache.invalidateQueries({ queryKey: [org.id, "marketing"] });
      toast.success("Changes saved");
      done?.(result);
    } catch (err) {
      fail(err);
    } finally {
      busy(false);
    }
  }
  return {
    save,
    pending,
    error,
    clearError: () => fail(undefined),
    write: org.permissions.includes("contacts:write"),
    manage: org.permissions.includes("marketing:manage"),
  };
}
