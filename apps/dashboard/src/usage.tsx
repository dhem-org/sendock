import type { Totals, UsageSummary } from "@sendock/contracts";
import { Gauge } from "lucide-react";
import { useResource } from "./operations";
import { ErrorState, Loading, Page, Panel } from "./ui";
import { Volume } from "./volume";

function Quota({ title, totals, limit }: { title: string; totals: Totals; limit: number | null }) {
  const used = totals.reserved + totals.unknown + totals.billable;
  return (
    <div className="stack">
      <h3>{title} · UTC</h3>
      <strong className="text-xl">
        {used.toLocaleString()} / {limit === null ? "Unlimited" : limit.toLocaleString()}
      </strong>
      {limit !== null && (
        <>
          <progress
            className="w-full"
            style={{ accentColor: "var(--accent)" }}
            aria-label={title}
            max={Math.max(limit, 1)}
            value={Math.min(used, limit)}
          />
          <span>{Math.max(0, limit - used).toLocaleString()} remaining</span>
        </>
      )}
      <p className="muted">
        {totals.billable} billable · {totals.reserved} reserved · {totals.unknown} unknown
      </p>
    </div>
  );
}

export function Usage() {
  const result = useResource<UsageSummary>("usage", "/usage/summary");
  const summary = result.data;
  return (
    <Page title="Usage" description="Recipient quotas and outcomes by intake day.">
      <Panel icon={Gauge} title="Sending limits">
        <div className="panel-body stack">
          {result.error ? (
            <ErrorState error={result.error} retry={result.refetch} />
          ) : !summary ? (
            <Loading />
          ) : (
            <>
              <div className="row flex-wrap">
                <strong>
                  {summary.suspended
                    ? "Sending suspended"
                    : summary.mode === "sandbox"
                      ? "Sandbox"
                      : "Production"}
                </strong>
                <button type="button" className="btn ghost" onClick={() => void result.refetch()}>
                  Refresh limits
                </button>
              </div>
              <div className="grid gap-6 sm:grid-cols-2">
                <Quota title="Today" totals={summary.today} limit={summary.dailyLimit} />
                <Quota title="This month" totals={summary.month} limit={summary.monthlyLimit} />
              </div>
              <p className="muted">
                Quota used = accepted − suppressed − failed. Unknown handoffs consume capacity but
                aren’t billed. Limits always show the current calendar periods.
              </p>
            </>
          )}
        </div>
      </Panel>
      <Volume detailed />
    </Page>
  );
}
