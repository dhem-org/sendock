import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CreditCard,
  Gauge,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import type { BillingAction, BillingPlan, BillingResult, BillingView } from "./billing-types";
import { Dialog, ErrorState, Loading, Page, Panel } from "./ui";
import { useBilling } from "./use-billing";
import { useWorkspace } from "./workspace";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents: number) => usd.format(cents / 100);
const count = (n: number) => n.toLocaleString();
const date = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
const approval = {
  sandbox: [
    "Sandbox",
    "Send test messages only to approved recipients. Request a review before sending to customers.",
  ],
  pending: [
    "Review in progress",
    "Your request is under review. Your existing sending restrictions still apply.",
  ],
  approved: [
    "Production approved",
    "Verified domains, sending policies and reputation limits still apply.",
  ],
  rejected: ["Request declined", "Review your sending practices and submit an updated request."],
  suspended: [
    "Sending suspended",
    "Contact support to review your account before resuming delivery.",
  ],
};
const labels = {
  checkout: "Choose",
  upgrade: "Upgrade to",
  downgrade: "Downgrade to",
  cancel: "Cancel subscription",
};

type Controls = { busy: boolean; submit: (action: BillingAction) => Promise<void> };

function Overview({
  view,
  plan,
  busy,
  submit,
}: Controls & { view: BillingView; plan: BillingPlan }) {
  const { usage } = view;
  return (
    <Panel title="Current plan" icon={CreditCard}>
      <div className="panel-body stack">
        <div className="row flex-wrap justify-between">
          <div className="field">
            <div className="row flex-wrap">
              <h3 className="text-xl">{plan.name}</h3>
              <span className="badge">{view.payment}</span>
            </div>
            <p>
              {money(plan.priceCents)} / {plan.interval}
            </p>
          </div>
          {view.portal && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => void submit({ action: "portal" })}
            >
              Billing portal <ArrowUpRight aria-hidden />
            </button>
          )}
        </div>
        <p className="muted">
          Started {date(view.start)} UTC · {view.renews ? "Renews" : "Period ends"} {date(view.end)}{" "}
          UTC
        </p>
        {view.pending && <p className="notice">{view.pending}</p>}
        <div className="field border-t border-(--line) pt-4">
          <div className="row flex-wrap justify-between">
            <h3>Emails this period</h3>
            <span className="tabular-nums">
              <strong>{count(usage.consumed)}</strong> / {count(plan.emails)} included
            </span>
          </div>
          <progress
            className="h-2.5 w-full accent-(--accent)"
            aria-label="Included emails used"
            max={Math.max(1, plan.emails)}
            value={Math.min(plan.emails, usage.consumed)}
          />
          <p className="muted">
            {count(usage.billable)} billable recipients. Pending and unknown handoffs use capacity
            but aren’t billed.
          </p>
        </div>
        <div className="billing-stats">
          <div>
            Today (UTC){" "}
            <strong>
              {count(usage.today)}
              {plan.daily !== null && ` / ${count(plan.daily)}`}
            </strong>
          </div>
          <div>
            Domains{" "}
            <strong>
              {count(usage.domains)} / {count(plan.domains)}
            </strong>
          </div>
          <div>
            Team members{" "}
            <strong>
              {count(usage.members)} / {count(plan.members)}
            </strong>
          </div>
        </div>
        {usage.threshold !== null && (
          <p className="notice" role="status">
            <Gauge size={16} aria-hidden /> You’ve reached {usage.threshold}% of your included
            emails this period.
          </p>
        )}
      </div>
    </Panel>
  );
}

function Access({ state, busy, submit }: Controls & { state: BillingView["approval"] }) {
  const form = useForm({
    resolver: zodResolver(z.object({ useCase: z.string().trim().min(10).max(2000) })),
  });
  const [label, message] = approval[state];
  return (
    <Panel title="Production access" icon={ShieldCheck}>
      <div className="panel-body stack">
        <h3>{label}</h3>
        <p className="muted">{message} A plan change doesn’t grant production access.</p>
        {(state === "sandbox" || state === "rejected") && (
          <form
            className="stack"
            onSubmit={form.handleSubmit(({ useCase }) => submit({ action: "request", useCase }))}
          >
            <label className="field">
              What will you send and how do recipients opt in?
              <textarea required rows={4} maxLength={2000} {...form.register("useCase")} />
            </label>
            {form.formState.errors.useCase && (
              <p className="danger" role="alert">
                Describe your use case in 10–2,000 characters.
              </p>
            )}
            <p className="muted">
              No cold outreach, purchased lists or unsolicited bulk email. Don’t include personal
              information or credentials.
            </p>
            <button type="submit" disabled={busy} className="btn self-start">
              Request production access
            </button>
          </form>
        )}
      </div>
    </Panel>
  );
}

// Convert decimal input as digits. Never round a customer's chosen spending limit up.
const cap = z
  .string()
  .regex(/^\d+(?:\.\d{1,2})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return Number(`${whole}${fraction.padEnd(2, "0")}`);
  })
  .pipe(z.int().nonnegative());

function Limits({ view, plan, busy, submit }: Controls & { view: BillingView; plan: BillingPlan }) {
  const rate = plan.overageCentsPerThousand;
  const form = useForm({
    resolver: zodResolver(
      z
        .object({
          overages: z.boolean(),
          capCents: cap,
          reserve: z.int().min(0).max(plan.emails),
        })
        .refine((s) => !s.overages || s.capCents > 0, { path: ["capCents"] }),
    ),
    defaultValues: { ...view.settings, capCents: (view.settings.capCents / 100).toFixed(2) },
  });
  const enabled = form.watch("overages");
  return (
    <Panel title="Usage controls" icon={SlidersHorizontal}>
      <form
        className="panel-body stack"
        onSubmit={form.handleSubmit((values) => submit({ action: "settings", ...values }))}
      >
        {rate === null ? (
          <p className="muted">This plan does not offer paid overages.</p>
        ) : (
          <>
            <label className="row">
              <input
                type="checkbox"
                className="size-4 min-h-0 accent-(--accent)"
                {...form.register("overages", {
                  onChange: (e) => {
                    if (!e.target.checked) form.resetField("capCents");
                  },
                })}
              />
              Allow paid overages at {money(rate)} per 1,000 emails
            </label>
            <label className="field">
              Overage spending limit per period (USD)
              <input
                type="text"
                inputMode="decimal"
                readOnly={!enabled}
                className="read-only:opacity-60"
                {...form.register("capCents")}
              />
            </label>
            {form.formState.errors.capCents && (
              <p role="alert" className="danger">
                Enter a positive dollar amount with up to two decimal places.
              </p>
            )}
            <p className="muted">
              This limit excludes your plan price. Turning overages off doesn’t reverse charges
              already incurred.
            </p>
          </>
        )}
        <label className="field">
          Reserve for transactional emails
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={plan.emails}
            required
            {...form.register("reserve", { valueAsNumber: true })}
          />
        </label>
        {form.formState.errors.reserve && (
          <p role="alert" className="danger">
            Choose a whole number from 0 to {count(plan.emails)}.
          </p>
        )}
        <p className="muted">
          Protect part of the shared allowance for transactional messages. This doesn’t enable
          marketing sends.
        </p>
        <button
          className="btn primary self-start"
          type="submit"
          disabled={busy || !form.formState.isDirty}
        >
          Save controls
        </button>
      </form>
    </Panel>
  );
}

function Plans({ view, busy, submit }: Controls & { view: BillingView }) {
  const [selection, select] = useState<string>();
  const selected = view.plans.find((plan) => plan.id === selection);
  return (
    <section className="stack" aria-label="Compare plans">
      <h2>Compare plans</h2>
      <div className="billing-plans">
        {view.plans.map((plan) => (
          <article
            className="panel panel-body stack"
            key={plan.id}
            aria-current={plan.id === view.current}
          >
            <div className="row flex-wrap justify-between">
              <h3>{plan.name}</h3>
              {plan.id === view.current && <span className="badge accent">Current</span>}
            </div>
            <p>
              <strong className="text-xl">{money(plan.priceCents)}</strong> / {plan.interval}
            </p>
            <ul className="field grow muted">
              <li>
                {count(plan.emails)} emails / {plan.interval}
              </li>
              {plan.daily !== null && <li>{count(plan.daily)} emails / day</li>}
              <li>Domains: {count(plan.domains)}</li>
              <li>Stored contacts: {count(plan.contacts)}</li>
              <li>Team members: {count(plan.members)}</li>
              <li>Log retention: {plan.retentionDays} days</li>
              <li>
                {plan.overageCentsPerThousand === null
                  ? "No paid overages"
                  : `${money(plan.overageCentsPerThousand)} / 1,000 extra emails`}
              </li>
            </ul>
            {plan.action && (
              <button
                type="button"
                className={plan.action === "cancel" ? "btn danger" : "btn"}
                disabled={busy}
                onClick={() => select(plan.id)}
              >
                {labels[plan.action]}
                {plan.action !== "cancel" && ` ${plan.name}`}
              </button>
            )}
          </article>
        ))}
      </div>
      {selected?.action && (
        <Dialog
          title={
            selected.action === "cancel" ? "Cancel subscription?" : `Switch to ${selected.name}?`
          }
          onClose={() => {
            if (!busy) select(undefined);
          }}
          description={`${selected.name} · ${money(selected.priceCents)} / ${selected.interval}`}
        >
          <p>
            {selected.action === "checkout"
              ? "Continue to secure checkout to review the final amount."
              : selected.action === "upgrade"
                ? "Your plan changes immediately with a prorated charge for the remaining period."
                : `Your current plan continues until ${date(view.end)} UTC. You’ll then move to ${selected.name} and its limits.`}
          </p>
          <button
            type="button"
            className={selected.action === "cancel" ? "btn danger" : "btn primary"}
            disabled={busy}
            onClick={() => void submit({ action: "plan", plan: selected.id })}
          >
            {selected.action === "checkout"
              ? "Continue to checkout"
              : selected.action === "cancel"
                ? "Confirm cancellation"
                : "Confirm change"}
          </button>
        </Dialog>
      )}
    </section>
  );
}

// The workspace shell checks both host opt-in and owner role before mounting this route.
export default function Billing() {
  const { org, request } = useWorkspace();
  const cache = useQueryClient();
  const query = useBilling();
  const [busy, setBusy] = useState(false);
  const [revision, update] = useState(0);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const submit = async (action: BillingAction) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await request<BillingResult>("/billing", action);
      if (!active.current) return;
      if (result?.url) {
        const target = new URL(result.url);
        if (target.protocol !== "https:" || target.username || target.password)
          throw new Error("Invalid billing destination.");
        location.assign(target.href);
        return;
      }
      if (action.action === "portal") throw new Error("Billing portal unavailable.");
      await cache.invalidateQueries({ queryKey: [org.id, "billing"] });
      if (!active.current) return;
      if (action.action === "plan") update((value) => value + 1);
      toast.success(
        action.action === "settings"
          ? "Usage controls saved."
          : action.action === "request"
            ? "Review requested."
            : "Plan change requested.",
      );
    } catch (error) {
      if (active.current)
        toast.error(error instanceof Error ? error.message : "Billing request failed.");
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const view = query.data;
  const plan = view?.plans.find((item) => item.id === view.current);
  const controls = { busy, submit };
  return (
    <Page
      title="Billing"
      description={`Plan, usage and sending access for ${org.name}.`}
      action={
        <button
          type="button"
          className="btn"
          disabled={busy || query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden /> Refresh
        </button>
      }
    >
      {query.isPending ? (
        <Loading />
      ) : query.error || !view || !plan ? (
        <ErrorState
          error={query.error ?? new Error("Current plan unavailable.")}
          retry={query.refetch}
        />
      ) : (
        <div className="stack">
          {view.warning && (
            <p role="alert" className="notice error">
              {view.warning}
            </p>
          )}
          <Overview view={view} plan={plan} {...controls} />
          <div className="billing-controls">
            <Limits
              view={view}
              plan={plan}
              key={`${plan.id}:${JSON.stringify(view.settings)}`}
              {...controls}
            />
            <Access state={view.approval} {...controls} />
          </div>
          <Plans key={`${view.current}:${revision}`} view={view} {...controls} />
        </div>
      )}
    </Page>
  );
}
