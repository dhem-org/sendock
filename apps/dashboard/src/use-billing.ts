import { useQuery } from "@tanstack/react-query";
import type { BillingView } from "./billing-types";
import { useWorkspace } from "./workspace";

// Per-identity query client; share one organization snapshot across owner pages.
export function useBilling() {
  const { org, config, request } = useWorkspace();
  return useQuery({
    queryKey: [org.id, "billing"],
    queryFn: () => request<BillingView>("/billing"),
    enabled: config.hostedBilling === true && org.role === "owner",
    staleTime: 0,
    refetchInterval: 60000,
  });
}
