import type { Suppression } from "@sendock/contracts";
import { useState } from "react";
import { Confirm, type Operation, Records } from "./operations";
import { when } from "./sending-ui";
import { Page } from "./ui";

const reasons = { hard_bounce: "Hard bounce", complaint: "Complaint", manual: "Manual" };
const group = "suppressions";
const add: Operation = {
  title: "Add suppression",
  description: "Block new and queued sends to this address for this organization.",
  path: "/suppressions",
  fields: (
    <label>
      Recipient email
      <input type="email" required name="address" />
    </label>
  ),
  body: (f) => ({ address: f.get("address") }),
};

export function Suppressions() {
  const [filters, apply] = useState("");
  const [action, set] = useState<Operation>();
  return (
    <Page
      title="Suppressions"
      description="Each active entry blocks delivery. Removed entries stay in the history."
      action={
        <button type="button" className="btn primary" onClick={() => set(add)}>
          Add suppression
        </button>
      }
    >
      <form
        className="row flex-wrap"
        onReset={() => apply("")}
        onSubmit={(e) => {
          e.preventDefault();
          const params = new URLSearchParams();
          new FormData(e.currentTarget).forEach((v, k) => {
            if (v) params.set(k, String(v));
          });
          apply(params.toString());
        }}
      >
        <input
          type="email"
          aria-label="Exact recipient email"
          placeholder="Exact recipient email"
          name="address"
        />
        <select aria-label="Reason" name="reason">
          <option value="">All reasons</option>
          {Object.entries(reasons).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <button type="submit" className="btn">
          Search
        </button>
        <button type="reset" className="btn ghost">
          Clear
        </button>
      </form>
      <Records<Suppression>
        key={filters}
        group={group}
        path={`/suppressions${filters ? `?${filters}` : ""}`}
        empty={filters ? "No matching entries" : "No suppressions"}
        columns={["Recipient", "Reason", "Added", "State", "History"]}
        cells={(s) => [
          s.address,
          <strong key="reason">{reasons[s.reason]}</strong>,
          when(s.createdAt),
          s.removedAt ? (
            `Removed ${when(s.removedAt)}`
          ) : (
            <div className="row" key="active">
              Active
              <button
                type="button"
                className="btn danger"
                onClick={() =>
                  set({
                    title: "Remove suppression",
                    description:
                      reasons[s.reason] +
                      " · " +
                      s.address +
                      ". Confirm consent before allowing future email. Other active blocks still apply.",
                    path: `/suppressions/${s.id}`,
                    method: "DELETE",
                  })
                }
              >
                Remove
              </button>
            </div>
          ),
          <details key="history" className="wrap-anywhere">
            <summary>Details</summary>Entry: {s.id}
            {s.recipientId && <p>Recipient: {s.recipientId}</p>}
            {s.createdByKeyId && <p>Added by key: {s.createdByKeyId}</p>}
            {s.removedByKeyId && <p>Removed by key: {s.removedByKeyId}</p>}
          </details>,
        ]}
      />
      {action && <Confirm group={group} action={action} close={() => set(undefined)} />}
    </Page>
  );
}
