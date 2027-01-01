import type { EmailPage, Totals, usage } from "@sendock/contracts";
import { Link } from "@tanstack/react-router";
import { ChartColumn, Mail } from "lucide-react";
import { useState } from "react";
import type { z } from "zod";
import { useResource } from "./operations";
import { Status, when } from "./sending-ui";
import { Empty, ErrorState, Loading, Panel } from "./ui";
import { useWorkspace } from "./workspace";

type Series = z.infer<typeof usage>["data"];
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumSignificantDigits: 3 });
function rate(count: number, submitted: number) {
  return submitted ? percent.format(count / submitted) : "—";
}

export function Volume({ detailed = false }: { detailed?: boolean }) {
  const [days, set] = useState(detailed ? 30 : 7);
  const query = useResource<{ data: Series }>("usage", `/usage?days=${days}`);
  return (
    <Panel title="Sending volume" icon={ChartColumn}>
      <div className="panel-body stack">
        <div className="row flex-wrap">
          <select
            className="sm:w-auto"
            aria-label="Date range"
            value={days}
            onChange={(e) => set(Number(e.target.value))}
          >
            {[7, 14, 30, 90].map((n) => (
              <option key={n} value={n}>
                Last {n} days
              </option>
            ))}
          </select>
          <button type="button" className="btn ghost" onClick={() => void query.refetch()}>
            Refresh
          </button>
        </div>
        {query.error ? (
          <ErrorState error={query.error} retry={query.refetch} />
        ) : query.isPending ? (
          <Loading />
        ) : (
          <>
            <Trend rows={query.data.data} />
            {detailed && query.data.data.some((day) => day.accepted > 0) && (
              <Daily key={days} rows={query.data.data} />
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
function Trend({ rows }: { rows: Series }) {
  const sum = (field: keyof Totals) => rows.reduce((total, row) => total + row[field], 0);
  const submitted = sum("submitted");
  const metrics = {
    Accepted: sum("accepted"),
    Submitted: submitted,
    Delivered: sum("delivered"),
    Suppressed: sum("suppressed"),
    Failed: sum("failed"),
    Unknown: sum("unknown"),
    Bounced: sum("bounced"),
    "Hard bounces": sum("hardBounced"),
    Complaints: sum("complained"),
    "Bounce rate": rate(sum("bounced"), submitted),
    "Complaint rate": rate(sum("complained"), submitted),
    Billable: sum("billable"),
  };
  const peak = Math.max(...rows.map((r) => r.accepted));
  if (!sum("accepted"))
    return (
      <Empty
        title="No sending activity"
        description="No recipients were accepted in this UTC date range."
      />
    );
  return (
    <>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Object.entries(metrics).map(([label, value]) => (
          <div key={label}>
            <dt className="muted">{label}</dt>
            <dd className="text-xl font-semibold tabular-nums">{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      <div className="row flex-wrap">
        <strong>Daily recipients</strong>
        <span className="muted">● Accepted</span>
        <span style={{ color: "var(--accent)" }}>● Submitted</span>
        <span>● Delivered</span>
        <span className="muted">Scale: 0–{peak} accepted</span>
      </div>
      <div className="flex h-36 items-end gap-px border-b" style={{ borderColor: "var(--line)" }}>
        {rows.toReversed().map((row) => (
          <div
            key={row.date}
            className="flex h-full flex-1 items-end justify-center"
            title={`${row.date}: ${row.accepted} accepted, ${row.submitted} submitted, ${row.delivered} delivered`}
          >
            <div
              className="flex-1 max-w-4"
              style={{ background: "var(--muted)", height: `${(100 * row.accepted) / peak}%` }}
            />
            <div
              className="flex-1 max-w-4"
              style={{ background: "var(--accent)", height: `${(100 * row.submitted) / peak}%` }}
            />
            <div
              className="flex-1 max-w-4"
              style={{ background: "currentColor", height: `${(100 * row.delivered) / peak}%` }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between muted">
        <span>{rows.at(-1)?.date}</span>
        <span>{rows[0]?.date} UTC</span>
      </div>
      <p className="muted">
        Counted by UTC intake date, including today. Submitted means provider handoff; delivered
        means recipient server acceptance, not inbox placement. Feedback may arrive late or be
        unavailable. Outcomes can overlap.
      </p>
      <p className="muted">
        Bounce rate = bounced recipients ÷ submitted. Complaint rate = complaining recipients ÷
        submitted. No submissions: —.
      </p>
    </>
  );
}

function Daily({ rows }: { rows: Series }) {
  const [start, move] = useState(0);
  return (
    <>
      <h2>Daily breakdown</h2>
      <div className="table-wrap">
        <table className="stack-table">
          <thead>
            <tr>
              {[
                "Intake (UTC)",
                "Accepted",
                "Submitted",
                "Delivered",
                "Bounced",
                "Complaints",
                "Billable",
              ].map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + 10).map((d) => (
              <tr key={d.date}>
                <th scope="row">{d.date}</th>
                <td data-label="Accepted">{d.accepted}</td>
                <td data-label="Submitted">{d.submitted}</td>
                <td data-label="Delivered">{d.delivered}</td>
                <td data-label="Bounced">
                  {d.bounced} ({rate(d.bounced, d.submitted)})
                </td>
                <td data-label="Complaints">
                  {d.complained} ({rate(d.complained, d.submitted)})
                </td>
                <td data-label="Billable">{d.billable}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        {start > 0 && (
          <button type="button" className="btn" onClick={() => move(start - 10)}>
            Newer days
          </button>
        )}
        {start + 10 < rows.length && (
          <button type="button" className="btn" onClick={() => move(start + 10)}>
            Older days
          </button>
        )}
      </div>
    </>
  );
}

export function Activity() {
  const { org } = useWorkspace();
  const params = { orgId: org.id };
  const result = useResource<EmailPage>("emails", "/emails");
  return (
    <Panel title="Recent emails" icon={Mail}>
      <div className="stack panel-body">
        {result.error ? (
          <ErrorState error={result.error} retry={result.refetch} />
        ) : result.isPending ? (
          <Loading />
        ) : result.data.data.length ? (
          result.data.data.slice(0, 5).map((mail) => (
            <div className="row flex-wrap" key={mail.id}>
              <Link
                className="flex-1 wrap-anywhere"
                to="/$orgId/emails"
                params={params}
                search={{ messageId: mail.id }}
              >
                {mail.subject || "(No subject)"}
              </Link>
              <Status value={mail.status} />
              <span className="muted">{when(mail.createdAt)}</span>
            </div>
          ))
        ) : (
          <Empty title="No emails yet" description="Recent messages will appear here." />
        )}
        <Link to="/$orgId/emails" params={params}>
          View all emails →
        </Link>
      </div>
    </Panel>
  );
}
