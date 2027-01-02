import { zodResolver } from "@hookform/resolvers/zod";
import { contactInput, type MarketingResult } from "@sendock/contracts";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { type Contact, useChange, useMarketing } from "./marketing-api";
import { when, Status } from "./sending-ui";
import { Dialog, ErrorState, Loading } from "./ui";

const json = z.string().transform((text, ctx) => {
  try {
    return JSON.parse(text || "{}") as unknown;
  } catch {
    ctx.addIssue({ code: "custom", message: "Enter a valid JSON object." });
    return z.NEVER;
  }
});
const profile = contactInput.extend({
  email: z.string().trim().pipe(contactInput.shape.email),
  tags: z
    .string()
    .transform((s) => s.split(/\r?\n/).filter((t) => t.trim()))
    .pipe(contactInput.shape.tags.unwrap()),
  properties: json.pipe(contactInput.shape.properties.unwrap()),
  metadata: json.pipe(contactInput.shape.metadata.unwrap()),
});
export function Profile({ contact, close }: { contact?: Contact; close: () => void }) {
  const { pending, error, save } = useChange();
  const form = useForm<z.input<typeof profile>, unknown, z.output<typeof profile>>({
    resolver: zodResolver(profile),
    defaultValues: {
      email: contact?.email ?? "",
      firstName: contact?.firstName ?? "",
      lastName: contact?.lastName ?? "",
      tags: contact?.tags?.join("\n") ?? "",
      properties: JSON.stringify(contact?.properties ?? {}, null, 2),
      metadata: JSON.stringify(contact?.metadata ?? {}, null, 2),
    },
  });
  const invalid = Object.keys(form.formState.errors);
  const fields = form.formState.dirtyFields;
  return (
    <Dialog
      title={contact ? "Edit contact" : "Add contact"}
      description="Saving a profile does not grant permission to send. Matching email addresses update the existing profile."
      onClose={() => {
        if (!pending) close();
      }}
    >
      <form
        className="stack"
        onSubmit={form.handleSubmit((data) => {
          // A matching address updates an existing profile. Leave untouched fields intact.
          const changes = {
            email: data.email,
            ...(fields.firstName ? { firstName: data.firstName } : {}),
            ...(fields.lastName ? { lastName: data.lastName } : {}),
            ...(fields.tags ? { tags: data.tags } : {}),
            ...(fields.properties ? { properties: data.properties } : {}),
            ...(fields.metadata ? { metadata: data.metadata } : {}),
          };
          return save({ action: "upsert", contacts: [changes] }, close);
        })}
      >
        <label className="field">
          Email
          <input type="email" required readOnly={!!contact} {...form.register("email")} />
        </label>
        <div className="row">
          <label>
            First name
            <input {...form.register("firstName")} />
          </label>
          <label>
            Last name
            <input {...form.register("lastName")} />
          </label>
        </div>
        <label>
          Tags · one per line
          <textarea {...form.register("tags")} />
        </label>
        <p className="muted text-sm">
          Use JSON objects with text, numbers or booleans, e.g.{" "}
          <code>{'{"visits": 3, "active": true}'}</code>.
        </p>
        <label>
          Properties · available to segments
          <textarea className="mono" rows={3} {...form.register("properties")} />
        </label>
        <label>
          Metadata
          <textarea className="mono" rows={3} {...form.register("metadata")} />
        </label>
        {invalid.length > 0 && (
          <p className="notice error" role="alert">
            Check {invalid.join(", ")}. Use valid JSON with simple values and keys starting with a
            letter.
          </p>
        )}
        {!!error && <ErrorState error={error} />}
        <button type="submit" className="btn primary" disabled={pending}>
          Save contact
        </button>
      </form>
    </Dialog>
  );
}

function Consent({
  contact,
  topics,
}: {
  contact: Contact;
  topics: NonNullable<MarketingResult["topics"]>;
}) {
  const { save, pending, error } = useChange();
  const [topicId, setTopic] = useState("");
  const [status, setStatus] = useState<Contact["status"]>("unsubscribed");
  const [link, setLink] = useState("");
  const [linkMissing, setLinkMissing] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fields = new FormData(form);
        setLink("");
        setLinkMissing(false);
        void save(
          {
            action: "consent",
            id: contact.id,
            status,
            source: String(fields.get("source")),
            evidence: String(fields.get("evidence")),
            ...(topicId ? { topicId } : {}),
          },
          (result) => {
            form.reset();
            setLink(result.confirmationUrl ?? "");
            if (status === "pending" && !result.confirmationUrl) setLinkMissing(true);
          },
        );
      }}
    >
      <h3>Record consent</h3>
      <label>
        Preference
        <select
          value={topicId}
          onChange={(e) => {
            setTopic(e.target.value);
            setStatus("unsubscribed");
            setLink("");
          }}
        >
          <option value="">All marketing</option>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Decision
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as Contact["status"]);
            setLink("");
          }}
        >
          <option value="unsubscribed">Unsubscribe</option>
          <option value="pending">Pending · double opt-in</option>
          <option value="subscribed">
            {!topicId && contact.status === "unsubscribed" ? "Resubscribe" : "Subscribe"}
          </option>
        </select>
      </label>
      <label>
        Source
        <input required name="source" maxLength={100} placeholder="Signup form" />
      </label>
      <label>
        Evidence
        <textarea
          name="evidence"
          required
          maxLength={512}
          placeholder="When and how was this decision recorded?"
        />
      </label>
      {status === "subscribed" && (
        <label className="row">
          <input className="size-4 shrink-0" type="checkbox" required />I have explicit consent for
          this subscription.
        </label>
      )}
      {!!error && <ErrorState error={error} />}
      <button type="submit" className="btn primary" disabled={pending}>
        Record decision
      </button>
      {linkMissing && (
        <p role="alert">
          This confirmation was already issued. Record a new decision to generate another link.
        </p>
      )}
      {link && (
        <label>
          Private confirmation link · valid for 48 hours. Share only with this contact.
          <textarea readOnly value={link} onFocus={(e) => e.target.select()} />
        </label>
      )}
    </form>
  );
}

export function Detail({
  id,
  overview,
  close,
}: {
  id: string;
  overview: MarketingResult;
  close: () => void;
}) {
  const { data, error, isPending, refetch } = useMarketing({ action: "detail", id });
  const { save, pending, error: changeError, write } = useChange();
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const c = data?.contacts?.[0];
  const topics = data?.topics ?? [];
  if (c && mode === "edit") return <Profile contact={c} close={() => setMode("view")} />;
  if (c && mode === "delete")
    return (
      <Dialog
        title="Delete contact?"
        description="The contact profile will be removed. Opt-outs remain in effect."
        onClose={() => setMode("view")}
      >
        <p className="wrap-anywhere">{c.email}</p>
        {!!changeError && <ErrorState error={changeError} />}
        <button
          type="button"
          className="btn danger"
          disabled={pending}
          onClick={() => save({ action: "delete", ids: [id] }, close)}
        >
          Confirm deletion
        </button>
      </Dialog>
    );
  return (
    <Dialog title="Contact details" onClose={close}>
      {error ? (
        <ErrorState error={error} retry={refetch} />
      ) : isPending ? (
        <Loading />
      ) : !c ? (
        <p>Contact unavailable.</p>
      ) : (
        <div className="stack text-sm wrap-anywhere">
          <div>
            <strong>{c.email}</strong>
            <p>
              {c.firstName} {c.lastName}
            </p>
            <p className="muted">Added {when(c.createdAt)}</p>
          </div>
          <div className="row flex-wrap">
            <Status value={c.status} />
            {write && (
              <>
                <button type="button" className="btn" onClick={() => setMode("edit")}>
                  Edit profile
                </button>
                <button type="button" className="btn danger" onClick={() => setMode("delete")}>
                  Delete
                </button>
              </>
            )}
          </div>
          <p>Tags: {c.tags?.join(", ") || "None"}</p>
          <details>
            <summary>Properties and metadata</summary>
            <pre className="whitespace-pre-wrap">
              {JSON.stringify(
                { properties: c.properties ?? {}, metadata: c.metadata ?? {} },
                null,
                2,
              )}
            </pre>
          </details>
          {!!overview.audiences?.length && (
            <fieldset className="stack">
              <legend>Audience membership</legend>
              {overview.audiences.map((a) => (
                <label className="row" key={a.id}>
                  <input
                    type="checkbox"
                    className="size-4 shrink-0"
                    disabled={!write || pending}
                    checked={data.audiences?.some((v) => v.id === a.id) ?? false}
                    onChange={(e) =>
                      save({
                        action: "membership",
                        ids: [id],
                        audienceId: a.id,
                        member: e.target.checked,
                      })
                    }
                  />
                  {a.name}
                </label>
              ))}
            </fieldset>
          )}
          {!!changeError && <ErrorState error={changeError} />}
          <h3>Topic preferences</h3>
          <p className="muted">A global opt-out overrides all topic subscriptions.</p>
          {topics.map((t) => (
            <div className="row justify-between" key={t.id}>
              {t.name}
              <Status value={t.subscribed ? "subscribed" : "not subscribed"} />
            </div>
          ))}
          <details>
            <summary>Consent history ({data.history?.length ?? 0})</summary>
            {data.history?.map((h) => (
              <div key={`${h.createdAt}-${h.topicId}-${h.status}`} className="py-2">
                <strong>
                  {h.topicId
                    ? (topics.find((t) => t.id === h.topicId)?.name ?? "Removed topic")
                    : "All marketing"}{" "}
                  · {h.status}
                </strong>
                <p>
                  {when(h.createdAt)} · {h.source}
                </p>
                <p>{h.evidence}</p>
              </div>
            ))}
          </details>
          {write && <Consent contact={c} topics={topics} />}
        </div>
      )}
    </Dialog>
  );
}
