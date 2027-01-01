import {
  type Webhook,
  type WebhookAttempt,
  type WebhookDelivery,
  webhookEvent,
} from "@sendock/contracts";
import { useState } from "react";
import { Confirm, type Operation, Records, useResource } from "./operations";
import { Status, when } from "./sending-ui";
import { ErrorState, Loading, Page } from "./ui";

const group = "webhooks";
function editor(hook?: Webhook): Operation {
  return {
    title: hook ? "Edit endpoint" : "Add endpoint",
    description:
      "Use public HTTPS without credentials. Changing the URL cancels pending deliveries. Select at least one event.",
    path: `/webhooks${hook ? `/${hook.id}` : ""}`,
    ...(hook ? { method: "PATCH" } : { issue: true }),
    fields: (
      <>
        <label>
          Endpoint URL
          <input required type="url" name="url" defaultValue={hook?.url} />
        </label>
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend>Subscriptions</legend>
          {webhookEvent.options.map((event) => (
            <label className="row" key={event}>
              <input
                type="checkbox"
                name="events"
                value={event}
                defaultChecked={hook?.events.includes(event)}
              />
              {event}
            </label>
          ))}
        </fieldset>
      </>
    ),
    body: (fields) => ({
      ...(fields.get("url") !== hook?.url ? { url: fields.get("url") } : {}),
      events: fields.getAll("events"),
    }),
  };
}
export function Webhooks() {
  const [action, set] = useState<Operation>();
  const [hook, select] = useState<Webhook>();
  const [job, inspect] = useState<string>();
  const path = `/webhooks/${hook?.id}`;
  return (
    <Page
      title="Webhooks"
      description="Send signed email events to your application."
      action={
        !hook && (
          <button type="button" className="btn primary" onClick={() => set(editor())}>
            Add endpoint
          </button>
        )
      }
    >
      {!hook ? (
        <Records<Webhook>
          group={group}
          path="/webhooks"
          columns={["Endpoint", "Subscriptions", "State", "Actions"]}
          empty="No endpoints"
          cells={(h) => [
            <span key="url" className="wrap-anywhere">
              {h.url}
            </span>,
            h.events.join(", "),
            <Status key="state" value={h.enabled ? "enabled" : "disabled"} />,
            <div key="actions" className="row flex-wrap">
              <button type="button" className="btn" onClick={() => select(h)}>
                Deliveries
              </button>
              <button type="button" className="btn" onClick={() => set(editor(h))}>
                Edit
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  set({
                    title: h.enabled ? "Disable" : "Enable",
                    description:
                      h.url +
                      (h.enabled ? " · Cancels pending deliveries." : " · Resume notifications."),
                    path: `/webhooks/${h.id}`,
                    method: "PATCH",
                    body: () => ({ enabled: !h.enabled }),
                  })
                }
              >
                {h.enabled ? "Disable" : "Enable"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  set({
                    title: "Rotate secret",
                    description:
                      h.url +
                      " · Replace the signing secret. The previous secret expires within five minutes.",
                    path: `/webhooks/${h.id}/rotate`,
                    issue: true,
                  })
                }
              >
                Rotate secret
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() =>
                  set({
                    title: "Delete endpoint",
                    description: `${h.url} · Permanently retire this endpoint and clear its credentials.`,
                    method: "DELETE",
                    path: `/webhooks/${h.id}`,
                  })
                }
              >
                Delete
              </button>
            </div>,
          ]}
        />
      ) : (
        <div className="stack">
          <div className="row flex-wrap">
            <button
              type="button"
              className="btn"
              onClick={() => (job ? inspect(undefined) : select(undefined))}
            >
              Back to {job ? "deliveries" : "endpoints"}
            </button>
            <strong className="wrap-anywhere">{hook.url}</strong>
            {!job && hook.enabled && (
              <button
                type="button"
                className="btn primary"
                onClick={() =>
                  set({
                    title: "Send test",
                    description: `Queue webhook.test for ${hook.url}`,
                    path: `${path}/test`,
                    done: inspect,
                  })
                }
              >
                Send test
              </button>
            )}
          </div>
          {job ? (
            <Diagnostics id={job} replay={set} />
          ) : (
            <Records<WebhookDelivery>
              group={group}
              path={`${path}/deliveries`}
              columns={["Event", "Created", "State", "Attempts", "Details"]}
              empty="No deliveries"
              cells={(d) => [
                d.type,
                when(d.createdAt),
                <Status key="status" value={d.status} />,
                d.attempts,
                <button type="button" key="inspect" className="btn" onClick={() => inspect(d.id)}>
                  Inspect
                </button>,
              ]}
            />
          )}
        </div>
      )}
      {action && <Confirm group={group} action={action} close={() => set(undefined)} />}
    </Page>
  );
}
function Diagnostics({ id, replay }: { id: string; replay: (a: Operation) => void }) {
  const path = `/webhook-deliveries/${id}`;
  const info = useResource<WebhookDelivery>(group, path);
  const payload = useResource<unknown>(group, `${path}/payload`);
  if (info.error) return <ErrorState error={info.error} retry={info.refetch} />;
  if (info.isPending) return <Loading />;
  const d = info.data;
  return (
    <div className="stack">
      <div className="row flex-wrap">
        <h2>{d.type}</h2>
        <Status value={d.status} />
        <span>{d.replays} replays</span>
        {d.nextAttemptAt && <span>Next attempt: {when(d.nextAttemptAt)}</span>}
        <button type="button" className="btn" onClick={() => void info.refetch()}>
          Refresh status
        </button>
        {d.status === "failed" && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              replay({
                title: "Replay",
                description:
                  "Send this event again with the same ID. The receiver may already have processed it.",
                path: `${path}/replay`,
              })
            }
          >
            Replay
          </button>
        )}
      </div>
      <h2>Payload</h2>
      {payload.error ? (
        <ErrorState error={payload.error} retry={payload.refetch} />
      ) : payload.isPending ? (
        <Loading />
      ) : (
        <pre className="panel panel-body overflow-auto whitespace-pre-wrap wrap-anywhere">
          {JSON.stringify(payload.data, null, 2)}
        </pre>
      )}
      <h2>Attempts</h2>
      <p className="muted">Response bodies are not retained. Records are paged by ID, not time.</p>
      <Records<WebhookAttempt>
        group={group}
        path={`${path}/attempts`}
        columns={["Attempt", "Started", "Finished", "Response", "Error"]}
        empty="No attempts yet"
        cells={(a) => [
          a.attempt,
          when(a.startedAt),
          a.finishedAt ? when(a.finishedAt) : "In progress",
          a.httpStatus ? `HTTP ${a.httpStatus}` : "—",
          a.error ?? "—",
        ]}
      />
    </div>
  );
}
