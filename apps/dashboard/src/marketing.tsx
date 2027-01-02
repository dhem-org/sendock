import type { MarketingResult, SegmentFilter } from "@sendock/contracts";
import { ListFilter, Plus, Settings2 } from "lucide-react";
import { useState } from "react";
import { Detail, Profile } from "./contact";
import { Transfer } from "./contacts-transfer";
import { type Listing, useChange, useMarketing } from "./marketing-api";
import { Segment } from "./segment";
import { Status, when } from "./sending-ui";
import { Dialog, Empty, ErrorState, Loading, Page, Panel } from "./ui";

const tabs = {
  list: "Contacts",
  audience: "Audiences",
  segment: "Segments",
  topic: "Topics",
  settings: "Marketing settings",
};
type Tab = keyof typeof tabs;
type Kind = Exclude<Tab, "list" | "settings">;
type Item = { id: string; name: string; count?: number; filter?: SegmentFilter };
type Filter = { filter: SegmentFilter; name: string };
function Directory({
  kind,
  overview,
  apply,
}: {
  kind: Kind;
  overview: MarketingResult;
  apply: (selection: Filter) => void;
}) {
  const { save, pending, write, error, clearError } = useChange();
  const [edit, setEdit] = useState<Item | null>();
  const [deleting, setDeleting] = useState<Item>();
  const items: Item[] = overview[`${kind}s`] ?? [];
  const description = {
    audience: "Manage membership on each contact. Joining an audience does not subscribe anyone.",
    segment: "Use conditions to find contacts as their data changes.",
    topic: "Manage opt-in choices independently from global marketing consent.",
  }[kind];
  const close = () => {
    if (!pending) {
      clearError();
      setEdit(undefined);
      setDeleting(undefined);
    }
  };
  return (
    <div className="stack">
      <div className="row flex-wrap justify-between">
        <p className="muted">{description}</p>
        {write && (
          <button className="btn primary" type="button" onClick={() => setEdit(null)}>
            <Plus size={16} />
            New {kind}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <Empty
          title={`No ${kind}s`}
          description={
            write ? `Create a ${kind} to get started.` : `No ${kind}s have been created.`
          }
        />
      ) : (
        items.map((item) => (
          <div className="panel panel-body row flex-wrap justify-between" key={item.id}>
            <div className="wrap-anywhere min-w-0">
              <h3>{item.name}</h3>
              {item.count !== undefined && <p className="muted">{item.count} members</p>}
              {item.filter && (
                <p className="muted">
                  {item.filter.groups.length} condition groups · {item.filter.join.toUpperCase()}
                </p>
              )}
            </div>
            <div className="row flex-wrap">
              {kind !== "topic" && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    apply({
                      name: item.name,
                      filter: item.filter ?? {
                        join: "and",
                        groups: [
                          { join: "and", conditions: [{ field: "audience", value: item.id }] },
                        ],
                      },
                    })
                  }
                >
                  View contacts
                </button>
              )}
              {write && (
                <>
                  <button className="btn" type="button" onClick={() => setEdit(item)}>
                    Edit
                  </button>
                  <button className="btn danger" type="button" onClick={() => setDeleting(item)}>
                    Delete
                  </button>
                </>
              )}
            </div>
          </div>
        ))
      )}
      {deleting && (
        <Dialog
          title={`Delete ${kind}?`}
          description="Contacts will not be deleted."
          onClose={close}
        >
          <strong className="wrap-anywhere">{deleting.name}</strong>
          {!!error && <ErrorState error={error} />}
          <button
            className="btn danger"
            type="button"
            disabled={pending}
            onClick={() => save({ action: "remove", kind, id: deleting.id }, close)}
          >
            Confirm deletion
          </button>
        </Dialog>
      )}
      {edit !== undefined &&
        (kind === "segment" ? (
          <Segment
            item={edit?.filter ? { id: edit.id, name: edit.name, filter: edit.filter } : undefined}
            audiences={overview.audiences ?? []}
            close={close}
            apply={(filter) => apply({ filter, name: edit?.name ?? "Custom filters" })}
          />
        ) : (
          <Dialog title={`${edit ? "Edit" : "New"} ${kind}`} onClose={close}>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void save(
                  {
                    action: kind,
                    name: String(new FormData(e.currentTarget).get("name")),
                    id: edit?.id,
                  },
                  close,
                );
              }}
            >
              <label>
                Name
                <input required name="name" maxLength={100} defaultValue={edit?.name} />
              </label>
              {!!error && <ErrorState error={error} />}
              <button className="btn primary" disabled={pending} type="submit">
                Save {kind}
              </button>
            </form>
          </Dialog>
        ))}
    </div>
  );
}
function Settings({ settings: s }: { settings: NonNullable<MarketingResult["settings"]> }) {
  const { save, pending, error, manage } = useChange();
  const [enabled, toggle] = useState(s.enabled);
  return (
    <Panel title="Marketing settings" icon={Settings2}>
      <form
        className="panel-body stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void save({
            action: "settings",
            enabled: f.has("enabled"),
            sender: String(f.get("sender")) || null,
            monthlyLimit: f.get("monthlyLimit") ? Number(f.get("monthlyLimit")) : null,
            reservation: Number(f.get("reservation")),
          });
        }}
      >
        <p>
          {s.used}
          {s.monthlyLimit != null ? ` of ${s.monthlyLimit}` : ""} marketing sends this period ·{" "}
          {s.reservation} reserved for transactional email.
        </p>
        <p className="muted">
          Host limits and sending restrictions still apply. Saving settings invalidates queued
          marketing sends.
        </p>
        {!s.available && (
          <p className="notice" role="status">
            Marketing sending is unavailable for this organization. Contact your operator.
          </p>
        )}
        <fieldset className="stack min-w-0" disabled={!manage || pending}>
          <label className="row">
            <input
              className="size-4"
              type="checkbox"
              name="enabled"
              checked={enabled}
              onChange={(e) => toggle(e.target.checked)}
            />
            Enable marketing sending
          </label>
          <label>
            Marketing sender
            <input
              type="email"
              name="sender"
              required={enabled}
              defaultValue={s.sender ?? ""}
              maxLength={254}
              placeholder="news@example.com"
            />
          </label>
          <label>
            Monthly marketing limit
            <input
              type="number"
              name="monthlyLimit"
              min="0"
              max="2147483647"
              defaultValue={s.configuredMonthlyLimit ?? ""}
              placeholder="No organization limit"
            />
          </label>
          <label>
            Capacity reserved for transactional email
            <input
              type="number"
              required
              min="0"
              max="2147483647"
              name="reservation"
              defaultValue={s.configuredReservation}
            />
          </label>
          {manage && (
            <button className="btn primary self-start" type="submit">
              Save settings
            </button>
          )}
        </fieldset>
        {!!error && <ErrorState error={error} />}
      </form>
    </Panel>
  );
}
function Results({ overview, listing }: { overview: MarketingResult; listing: Listing }) {
  const [history, setHistory] = useState<string[]>([]);
  const [selected, select] = useState<string[]>([]);
  const [audience, choose] = useState("");
  const [confirm, ask] = useState(false);
  const { write, pending, save, error: changeError } = useChange();
  function page(cursors: string[]) {
    select([]);
    setHistory(cursors);
  }
  const [id, open] = useState<string>();
  const { data, isPending, error, refetch, isFetching } = useMarketing({
    ...listing,
    cursor: history.at(-1),
    limit: 25,
  });
  if (error) return <ErrorState error={error} retry={refetch} />;
  if (isPending) return <Loading />;
  const { cursor, contacts = [], count } = data;
  const ids = contacts.filter((c) => selected.includes(c.id)).map((c) => c.id);
  const all = ids.length === contacts.length;
  const clear = () => {
    ask(false);
    select([]);
  };
  const update = (member: boolean) =>
    save({ action: "membership", member, ids, audienceId: audience }, clear);
  return (
    <>
      <p className="muted text-sm" role="status">
        {count} matching contacts · Page {history.length + 1}
      </p>
      {write && contacts.length > 0 && (
        <div className="row flex-wrap">
          <label className="row text-sm">
            <input
              type="checkbox"
              checked={all}
              disabled={pending}
              onChange={() => select(all ? [] : contacts.map((c) => c.id))}
            />{" "}
            Select page
          </label>
          {ids.length > 0 && (
            <>
              <span role="status">{ids.length} selected</span>
              {!!overview.audiences?.length && (
                <>
                  <select
                    className="w-auto max-w-full"
                    aria-label="Choose audience"
                    value={audience}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="">Choose audience</option>
                    {overview.audiences.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    disabled={pending || !audience}
                    onClick={() => update(true)}
                  >
                    Add to audience
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={pending || !audience}
                    onClick={() => update(false)}
                  >
                    Remove from audience
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn danger"
                disabled={pending}
                onClick={() => ask(true)}
              >
                Delete selected
              </button>
            </>
          )}
        </div>
      )}
      {!!changeError && !confirm && <ErrorState error={changeError} />}
      {confirm && (
        <Dialog
          title={`Delete ${ids.length} selected contacts?`}
          description="Profiles, membership, preferences and consent history will be erased. Global opt-outs remain blocked. This cannot be undone."
          onClose={() => {
            if (!pending) ask(false);
          }}
        >
          {!!changeError && <ErrorState error={changeError} />}
          <button
            type="button"
            className="btn danger"
            disabled={pending || !ids.length}
            onClick={() => save({ action: "delete", ids }, clear)}
          >
            Confirm deletion
          </button>
        </Dialog>
      )}
      {contacts.length ? (
        <div className="panel table-wrap">
          <table className="stack-table">
            <thead>
              <tr>
                <th scope="col">Contact</th>
                <th scope="col">Consent</th>
                <th scope="col">Tags</th>
                <th scope="col">Created</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map((c) => (
                <tr key={c.id}>
                  <th scope="row">
                    {write && (
                      <input
                        type="checkbox"
                        className="mr-2"
                        aria-label={`Select ${c.email}`}
                        disabled={pending}
                        checked={ids.includes(c.id)}
                        onChange={(e) =>
                          select(
                            e.target.checked ? [...ids, c.id] : ids.filter((key) => key !== c.id),
                          )
                        }
                      />
                    )}
                    <button
                      type="button"
                      className="text-link text-left wrap-anywhere"
                      onClick={() => open(c.id)}
                    >
                      {c.email}
                    </button>
                    <small className="muted">
                      {c.firstName} {c.lastName}
                    </small>
                  </th>
                  <td data-label="Consent">
                    <Status value={c.status} />
                  </td>
                  <td data-label="Tags">
                    <span className="wrap-anywhere">{c.tags?.join(", ") || "—"}</span>
                  </td>
                  <td data-label="Created">{when(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="No matching contacts"
          description="Try another search or add contacts to your organization."
        />
      )}
      <div className="row flex-wrap">
        {history.length > 0 && (
          <button type="button" className="btn" onClick={() => page(history.slice(0, -1))}>
            Previous
          </button>
        )}
        {cursor && (
          <button type="button" className="btn" onClick={() => page([...history, cursor])}>
            Next
          </button>
        )}
        <button
          type="button"
          className="btn ghost"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          Refresh
        </button>
      </div>
      {id && <Detail id={id} overview={overview} close={() => open(undefined)} />}
    </>
  );
}
function Contacts({
  overview,
  selection,
  select,
}: {
  overview: MarketingResult;
  selection: Filter | undefined;
  select: (value?: Filter) => void;
}) {
  const { write } = useChange();
  const [modal, open] = useState<"create" | "import" | "export" | "filter">();
  const [search, find] = useState("");
  const [order, sort] = useState("newest");
  const listing: Listing = {
    action: "list",
    search,
    filter: selection?.filter,
    sort: order === "email" || order === "reverse" ? "email" : "createdAt",
    direction: order === "email" || order === "oldest" ? "asc" : "desc",
  };
  const close = () => open(undefined);
  return (
    <>
      <div className="row flex-wrap justify-between">
        <div className="row flex-wrap">
          <button className="btn" type="button" onClick={() => open("export")}>
            Export CSV
          </button>
          {write && (
            <button className="btn" type="button" onClick={() => open("import")}>
              Import CSV
            </button>
          )}
        </div>
        {write && (
          <button className="btn primary" type="button" onClick={() => open("create")}>
            <Plus size={16} />
            Add contact
          </button>
        )}
      </div>
      <form
        className="row flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          find(String(new FormData(e.currentTarget).get("search")).trim());
        }}
        onReset={() => {
          select();
          sort("newest");
          find("");
        }}
      >
        <input
          className="flex-1 basis-52"
          aria-label="Search contacts"
          name="search"
          maxLength={512}
          placeholder="Search by email or name"
        />
        <button type="submit" className="btn">
          Search
        </button>
        <select
          className="w-auto"
          aria-label="Sort contacts"
          value={order}
          onChange={(e) => sort(e.target.value)}
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="email">Email A–Z</option>
          <option value="reverse">Email Z–A</option>
        </select>
        <button type="button" className="btn" onClick={() => open("filter")}>
          <ListFilter size={15} />
          Filters
        </button>
        <button className="btn ghost" type="reset">
          Clear
        </button>
      </form>
      {selection && (
        <div className="row flex-wrap">
          <strong className="wrap-anywhere">{selection.name}</strong>
          <button type="button" className="text-link" onClick={() => select()}>
            Remove filter
          </button>
        </div>
      )}
      <Results key={JSON.stringify(listing)} overview={overview} listing={listing} />
      {modal === "create" && <Profile close={close} />}
      {modal === "filter" && (
        <Segment
          item={undefined}
          initialFilter={selection?.filter}
          audiences={overview.audiences ?? []}
          close={close}
          apply={(filter) => {
            select({ filter, name: "Custom filters" });
            close();
          }}
        />
      )}
      {(modal === "import" || modal === "export") && (
        <Transfer listing={modal === "export" ? listing : null} close={close} />
      )}
    </>
  );
}
export default function Marketing() {
  const [tab, setTab] = useState<Tab>("list");
  const [selection, select] = useState<Filter>();
  const { data, isPending, error, refetch } = useMarketing({ action: "overview" });
  const settings = data?.settings;
  return (
    <Page
      title="Contacts"
      description="Organize contacts and manage permission to receive marketing email."
    >
      {error ? (
        <ErrorState error={error} retry={refetch} />
      ) : isPending ? (
        <Loading />
      ) : (
        <>
          <nav className="row flex-wrap" aria-label="Contacts and marketing">
            {(Object.keys(tabs) as Tab[]).map((key) => (
              <button
                key={key}
                type="button"
                className={tab === key ? "btn" : "btn ghost"}
                aria-pressed={tab === key}
                onClick={() => {
                  setTab(key);
                  select(undefined);
                }}
              >
                {tabs[key]}
              </button>
            ))}
          </nav>
          <p className="muted text-sm">
            {data.count}
            {settings?.contactLimit != null ? ` of ${settings.contactLimit}` : ""} contacts ·
            Marketing{" "}
            {settings?.available ? (settings.enabled ? "enabled" : "disabled") : "unavailable"}
          </p>
          {tab === "list" ? (
            <Contacts overview={data} selection={selection} select={select} />
          ) : tab === "settings" ? (
            settings && <Settings settings={settings} />
          ) : (
            <Directory
              key={tab}
              kind={tab}
              overview={data}
              apply={(value) => {
                select(value);
                setTab("list");
              }}
            />
          )}
        </>
      )}
    </Page>
  );
}
