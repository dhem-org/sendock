// Optional dashboard host extension. IDs are opaque catalog keys, never provider credentials.
export type BillingPlan = {
  id: string;
  name: string;
  priceCents: number;
  interval: "month" | "year";
  emails: number;
  daily: number | null;
  domains: number;
  contacts: number;
  members: number;
  retentionDays: number;
  overageCentsPerThousand: number | null;
  action: "checkout" | "upgrade" | "downgrade" | "cancel" | null;
};

export type BillingSettings = {
  overages: boolean;
  capCents: number;
  reserve: number;
};

export type BillingView = {
  current: string;
  plans: BillingPlan[]; // Includes the current plan even if it is no longer sold.
  start: string;
  end: string;
  renews: boolean;
  pending: string | null; // Human-readable next change.
  portal: boolean;
  payment: string; // Display label supplied by the host.
  warning: string | null; // Payment recovery or other action needed.
  approval: "sandbox" | "pending" | "approved" | "rejected" | "suspended";
  usage: {
    consumed: number;
    billable: number;
    today: number;
    domains: number;
    members: number;
    threshold: number | null; // Highest reached percentage, e.g. 80.
  };
  settings: BillingSettings;
};

export type BillingAction =
  | { action: "portal" }
  | { action: "plan"; plan: string }
  | { action: "request"; useCase: string }
  | ({ action: "settings" } & BillingSettings);
export type BillingResult = { url?: string } | undefined;
