import { zodResolver } from "@hookform/resolvers/zod";
import {
  type ApiKey,
  type acceptance,
  createKey,
  type Domain,
  type domainPage,
  type Email,
  type eventPage,
  type issuedKey,
  type keyPage,
  type Permission,
  registerDomain,
  testEmail as testInput,
  type verification,
} from "@sendock/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useRouter } from "@tanstack/react-router";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Globe2,
  KeyRound,
  ListChecks,
  Mail,
  Radio,
  Server,
  X,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { EmailHistory } from "./email-history";
import { Status, when } from "./sending-ui";
import { Dialog, Empty, ErrorState, Loading, Page, Panel } from "./ui";
import { useWorkspace } from "./workspace";
import "./sending.css";
import { Activity, Volume } from "./volume";

type Workspace = ReturnType<typeof useWorkspace>;
type Verification = z.infer<typeof verification>;
type IssuedKey = z.infer<typeof issuedKey>;
type DomainPage = z.infer<typeof domainPage>;
type KeyPage = z.infer<typeof keyPage>;
type EventPage = z.infer<typeof eventPage>;
type Acceptance = z.infer<typeof acceptance>;
const allowed = (org: Workspace["org"], permission: Permission) =>
  org.permissions.includes(permission);
const canSendFrom = (domain: Domain, provider: Workspace["provider"]) =>
  domain.state === "enabled" &&
  domain.ownership === "verified" &&
  (provider.kind === "ses" ? domain.providerReady === true : domain.providerReady !== false);
const isActive = (key: ApiKey) =>
  !key.revokedAt && (!key.expiresAt || Date.parse(key.expiresAt) > Date.now());
const displayError = (error: unknown) =>
  error instanceof Error ? error : new Error("The request could not be completed.");
async function allPages<T>(
  read: (query: string) => Promise<{ data: T[]; nextCursor: string | null }>,
  signal: AbortSignal,
) {
  const data: T[] = [];
  let after: string | null = null;
  do {
    signal.throwIfAborted();
    const page: { data: T[]; nextCursor: string | null } = await read(
      `?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
    );
    data.push(...page.data);
    after = page.nextCursor;
  } while (after);
  return data;
}

function useDomains({ org, request }: Workspace) {
  return useQuery({
    queryKey: [org.id, "domains"],
    queryFn: ({ signal }) => allPages((query) => request<DomainPage>(`/domains${query}`), signal),
    enabled: allowed(org, "domains:manage"),
  });
}

function useKeys({ org, request }: Workspace) {
  return useQuery({
    queryKey: [org.id, "keys"],
    queryFn: ({ signal }) => allPages((query) => request<KeyPage>(`/api-keys${query}`), signal),
    enabled: allowed(org, "keys:manage"),
  });
}

function FormMessage({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="sending-form-error">
      {children}
    </p>
  );
}

function CopyValue({ value, label }: { value: string; label: string }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Copy unavailable. Select the value and copy it manually.");
    }
  }
  return (
    <button
      className="btn ghost icon"
      type="button"
      aria-label={`Copy ${label}`}
      onClick={() => void copy()}
      title={`Copy ${label}`}
    >
      <Copy size={14} aria-hidden="true" />
    </button>
  );
}

function ProviderCard({ provider }: { provider: Workspace["provider"] }) {
  const name = provider.kind === "ses" ? "Amazon SES" : provider.mailpit ? "Mailpit" : "SMTP";
  return (
    <Panel title="Sending provider" icon={Server}>
      <div className="panel-body stack">
        <div className="sending-provider-name">
          <strong>{name}</strong>
          <span className="badge">{provider.mailpit ? "Local" : "Configured"}</span>
        </div>
        <p className="muted">
          {provider.mailpit
            ? "Messages are captured locally. No real recipients are contacted."
            : provider.kind === "ses"
              ? "Verify a domain to inspect its regional identity and required DNS records."
              : "Sendock uses the installation’s SMTP relay. Successful SMTP handoff does not prove recipient delivery."}
        </p>
        {provider.mailpit && (
          <p className="sending-note">
            <code className="mono">sendock.test</code> is a seeded sender domain for the development
            organization. It does not require public DNS.
          </p>
        )}
        {!provider.mailpit && (
          <p className="sending-note">
            Provider type is configured by your operator. Domain readiness and message events show
            what actually works.
          </p>
        )}
      </div>
    </Panel>
  );
}

function DomainRegistration({
  workspace,
  onSuccess,
}: {
  workspace: Workspace;
  onSuccess: (domain: Domain) => void;
}) {
  const { org, request } = workspace;
  const form = useForm({ resolver: zodResolver(registerDomain), defaultValues: { name: "" } });
  const id = useId();
  const cache = useQueryClient();
  async function submit(input: z.infer<typeof registerDomain>) {
    form.clearErrors("root");
    try {
      const domain = await request<Domain>("/domains", { name: input.name.trim() });
      form.reset();
      void cache.invalidateQueries({ queryKey: [org.id, "domains"] });
      toast.success("Domain added");
      onSuccess(domain);
    } catch (error) {
      form.setError("root", { message: displayError(error).message });
    }
  }
  return (
    <form className="stack sending-form" noValidate onSubmit={form.handleSubmit(submit)}>
      <div className="field">
        <label htmlFor={id}>Domain name</label>
        <input
          id={id}
          placeholder="mail.example.com"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!form.formState.errors.name}
          aria-describedby={`${id}-hint`}
          {...form.register("name")}
        />
        <small id={`${id}-hint`} className="muted">
          Use the exact domain that will appear in your From address.
        </small>
        {form.formState.errors.name && <FormMessage>Enter a domain name.</FormMessage>}
      </div>
      {form.formState.errors.root?.message && (
        <FormMessage>{form.formState.errors.root.message}</FormMessage>
      )}
      <div>
        <button className="btn primary" type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Adding…" : "Add domain"}
        </button>
      </div>
    </form>
  );
}

function DnsCopy({ record }: { record: Domain["challenge"] }) {
  return (
    <dl className="sending-dns">
      <div>
        <dt>Type</dt>
        <dd>
          <code className="mono">{record.type}</code>
        </dd>
      </div>
      <div>
        <dt>Name</dt>
        <dd>
          <code className="mono">{record.name}</code>
          <CopyValue value={record.name} label="record name" />
        </dd>
      </div>
      <div>
        <dt>Value</dt>
        <dd>
          <code className="mono">{record.expected}</code>
          <CopyValue value={record.expected} label="record value" />
        </dd>
      </div>
    </dl>
  );
}

function DomainCheck({ workspace, initial }: { workspace: Workspace; initial: Domain }) {
  const { org, request, provider } = workspace;
  const cache = useQueryClient();
  const [result, setResult] = useState<Verification>();
  const [confirmProvision, setConfirmProvision] = useState(false);
  const verification = useMutation({
    mutationFn: (operation: "verify" | "provision") =>
      request<Verification>(`/domains/${initial.id}/${operation}`, undefined, "POST"),
    async onSuccess(data) {
      setResult(data);
      setConfirmProvision(false);
      await cache.invalidateQueries({ queryKey: [org.id, "domains"] });
    },
  });
  const domain = result?.domain ?? initial;
  const local =
    provider.mailpit && domain.name === "sendock.test" && domain.ownership === "verified";
  return (
    <div className="stack sending-domain-check">
      <div className="sending-status-list">
        <div>
          <span>Ownership</span>
          <Status value={domain.ownership} />
        </div>
        <div>
          <span>Domain</span>
          <Status value={domain.state} />
        </div>
        <div>
          <span>Provider</span>
          <Status
            value={
              domain.providerReady === true
                ? "ready"
                : domain.providerReady === false
                  ? "pending"
                  : provider.kind === "ses"
                    ? "not_checked"
                    : "not_required"
            }
          />
        </div>
      </div>
      {local ? (
        <p className="sending-note">
          This development domain is preverified for Mailpit. No DNS record is needed.
        </p>
      ) : (
        <>
          <div className="stack sending-dns-block">
            <div>
              <h3>Ownership record</h3>
              <p className="muted">
                Publish this TXT record at your DNS provider. Leave it in place for future checks.
              </p>
            </div>
            <DnsCopy record={domain.challenge} />
            {result && (
              <p className="sending-dns-result" role="status">
                <Status value={result.ownership.status} /> {result.ownership.message}
              </p>
            )}
          </div>
          {(provider.kind === "ses" || !!result?.provider.length) && (
            <section className="stack sending-dns-block">
              <div>
                <h3>{provider.kind === "ses" ? "Amazon SES identity" : "Provider DNS"}</h3>
                <p className="muted">
                  {result?.providerMessage ??
                    "Ownership verification and provider readiness are checked separately."}
                </p>
              </div>
              {result?.provider.map((record) => (
                <div className="stack sending-dns-block" key={`${record.type}-${record.name}`}>
                  <DnsCopy record={record} />
                  <p className="sending-dns-result">
                    <Status value={record.status} /> {record.message}
                  </p>
                </div>
              ))}
              {provider.kind === "ses" &&
                domain.ownership === "verified" &&
                domain.state === "enabled" &&
                domain.providerReady !== true &&
                allowed(org, "domains:provision") &&
                (confirmProvision ? (
                  <div className="stack sending-note">
                    <p>
                      This asks the configured AWS account to create a missing identity after
                      rechecking your TXT proof. Existing identities aren’t overwritten.
                    </p>
                    <div className="row">
                      <button
                        className="btn"
                        type="button"
                        disabled={verification.isPending}
                        onClick={() => verification.mutate("provision")}
                      >
                        {verification.isPending ? "Checking…" : "Confirm provisioning"}
                      </button>
                      <button
                        className="btn ghost"
                        type="button"
                        disabled={verification.isPending}
                        onClick={() => setConfirmProvision(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <button
                      className="btn"
                      type="button"
                      disabled={verification.isPending}
                      onClick={() => setConfirmProvision(true)}
                    >
                      Provision SES identity
                    </button>
                  </div>
                ))}
            </section>
          )}
          {verification.error && <ErrorState error={verification.error} />}
          <div>
            <button
              className="btn primary"
              disabled={verification.isPending}
              type="button"
              onClick={() => verification.mutate("verify")}
            >
              <Radio size={14} aria-hidden="true" />
              {verification.isPending
                ? "Checking DNS…"
                : domain.ownership === "verified"
                  ? "Recheck DNS"
                  : "Verify DNS"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function DomainActions({ domain, close }: { domain: Domain; close: () => void }) {
  const { org, request } = useWorkspace();
  const cache = useQueryClient();
  const [action, setAction] = useState<"Disable" | "Enable" | "Delete">();
  const change = useMutation({
    mutationFn: async (choice: NonNullable<typeof action>) => {
      const path = `/domains/${domain.id}`;
      if (choice === "Delete") await request(path, undefined, "DELETE");
      else await request(path, { state: choice === "Enable" ? "enabled" : "disabled" }, "PATCH");
    },
    onSuccess() {
      void cache.invalidateQueries({ queryKey: [org.id, "domains"] });
      close();
    },
  });
  if (domain.state === "suspended" && !allowed(org, "domains:suspend")) return null;
  return (
    <section className="stack sending-dns-block">
      <h3>Manage domain</h3>
      {action ? (
        <>
          <p className="sending-note">
            {action} {domain.name}?{" "}
            {action === "Delete"
              ? "This permanently removes this registration. Bound keys will not work with a new registration. Queued mail may fail."
              : action === "Disable"
                ? "Sending will stop. Re-enabling will not restore queued mail."
                : "Sending can resume if ownership and provider checks pass."}
          </p>
          {change.error && <ErrorState error={change.error} />}
          <div className="row">
            <button
              type="button"
              className="btn"
              disabled={change.isPending}
              onClick={() => {
                change.reset();
                setAction(undefined);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className={action === "Enable" ? "btn primary" : "btn danger"}
              disabled={change.isPending}
              onClick={() => change.mutate(action)}
            >
              Confirm {action.toLowerCase()}
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <button
            type="button"
            className="btn"
            onClick={() => setAction(domain.state === "enabled" ? "Disable" : "Enable")}
          >
            {domain.state === "enabled" ? "Disable" : "Enable"} domain
          </button>
          <button type="button" className="btn danger" onClick={() => setAction("Delete")}>
            Delete domain
          </button>
        </div>
      )}
    </section>
  );
}
function DomainsPage() {
  const workspace = useWorkspace();
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<Domain>();
  const domains = useDomains(workspace);
  if (!allowed(workspace.org, "domains:manage"))
    return (
      <Page title="Domains">
        <Empty
          title="Domains are restricted"
          description="Ask an organization administrator for access."
        />
      </Page>
    );
  const add = (
    <button className="btn primary" type="button" onClick={() => setAdding(true)}>
      Add domain
    </button>
  );
  return (
    <Page
      title="Domains"
      description="Verify the exact domains you send from, and check their provider readiness."
      action={!domains.error && domains.data?.length === 0 ? undefined : add}
    >
      {domains.error ? (
        <ErrorState error={domains.error} retry={() => void domains.refetch()} />
      ) : domains.isPending ? (
        <Loading />
      ) : domains.data.length ? (
        <div className="panel table-wrap">
          <table className="stack-table">
            <caption className="sending-sr">Sender domains</caption>
            <thead>
              <tr>
                <th scope="col">Domain</th>
                <th scope="col">Ownership</th>
                <th scope="col">Provider</th>
                <th scope="col">
                  <span className="sending-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {domains.data.map((domain) => (
                <tr key={domain.id}>
                  <th scope="row">
                    <button
                      className="sending-text-button mono"
                      type="button"
                      onClick={() => setSelected(domain)}
                    >
                      {domain.name}
                    </button>
                    {domain.state !== "enabled" && <Status value={domain.state} />}
                  </th>
                  <td data-label="Ownership">
                    <Status value={domain.ownership} />
                  </td>
                  <td data-label="Provider">
                    <Status
                      value={
                        domain.providerReady === true
                          ? "ready"
                          : domain.providerReady === false
                            ? "pending"
                            : workspace.provider.kind === "ses"
                              ? "not_checked"
                              : "not_required"
                      }
                    />
                  </td>
                  <td className="table-action">
                    <button
                      className="btn ghost icon"
                      type="button"
                      aria-label={`Inspect ${domain.name}`}
                      onClick={() => setSelected(domain)}
                    >
                      <ArrowUpRight size={16} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="No sending domains"
          description="Add a domain you control to start verifying ownership."
          action={add}
        />
      )}
      {adding && (
        <Dialog title="Add domain" onClose={() => setAdding(false)}>
          <DomainRegistration
            workspace={workspace}
            onSuccess={(domain) => {
              setAdding(false);
              setSelected(domain);
            }}
          />
        </Dialog>
      )}
      {selected && (
        <Dialog
          title={selected.name}
          description="Sender domain · DNS and provider"
          onClose={() => setSelected(undefined)}
        >
          <DomainCheck workspace={workspace} initial={selected} />
          <DomainActions domain={selected} close={() => setSelected(undefined)} />
        </Dialog>
      )}
    </Page>
  );
}

const issueKey = createKey
  .pick({ name: true, permissions: true })
  .extend({ domainId: z.union([z.uuid(), z.literal("")]), expiration: z.string() });
function IssueKeyForm({
  workspace,
  domains,
  advanced = false,
  issued,
}: {
  workspace: Workspace;
  domains: Domain[];
  advanced?: boolean;
  issued: (key: IssuedKey) => void;
}) {
  const { org, request } = workspace;
  const id = useId();
  const cache = useQueryClient();
  const form = useForm<z.infer<typeof issueKey>>({
    resolver: zodResolver(issueKey),
    defaultValues: {
      name: "",
      domainId: domains[0]?.id ?? "",
      permissions: domains.length ? ["emails:send"] : [],
      expiration: "",
    },
  });
  const canChooseScope = advanced && (org.role === "owner" || org.role === "admin");
  const restricted = !!form.watch("domainId");
  async function submit(input: z.infer<typeof issueKey>) {
    form.clearErrors("root");
    try {
      // Credentials never pass through Query's cache, mutation state or toast notifications.
      const key = await request<IssuedKey>("/api-keys", {
        name: input.name,
        permissions: input.permissions,
        ...(input.domainId ? { domainId: input.domainId } : {}),
        ...(input.expiration ? { expiresAt: new Date(input.expiration).toISOString() } : {}),
      });
      issued(key);
      void cache.invalidateQueries({ queryKey: [org.id, "keys"] });
    } catch (error) {
      form.setError("root", { message: displayError(error).message });
    }
  }
  return (
    <form className="stack sending-form" noValidate onSubmit={form.handleSubmit(submit)}>
      <div className="field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          placeholder="Production receipts"
          maxLength={80}
          aria-invalid={!!form.formState.errors.name}
          {...form.register("name")}
        />
        {form.formState.errors.name && <FormMessage>Enter a name of 1–80 characters.</FormMessage>}
      </div>
      <div className="field">
        <label htmlFor={`${id}-domain`}>Sending domain</label>
        <select
          id={`${id}-domain`}
          aria-invalid={!!form.formState.errors.domainId}
          {...form.register("domainId", {
            onChange: (event) =>
              form.setValue("permissions", event.target.value ? ["emails:send"] : []),
          })}
        >
          {canChooseScope && <option value="">Organization-wide</option>}
          {domains.map((domain) => (
            <option value={domain.id} key={domain.id}>
              {domain.name}
            </option>
          ))}
        </select>
        {form.formState.errors.domainId && <FormMessage>Select a verified domain.</FormMessage>}
      </div>
      {advanced && (canChooseScope || allowed(org, "marketing:send")) ? (
        <fieldset className="stack">
          <legend>Permissions</legend>
          <p className="sending-note">
            {restricted
              ? "Selected domain only. Grant only the sending permissions you need."
              : "Organization-wide access applies to all domains. Grant only what this application needs."}
          </p>
          <div className="permission-grid">
            {org.permissions
              .filter((p) => !restricted || p === "emails:send" || p === "marketing:send")
              .map((permission) => (
                <label key={permission}>
                  <input type="checkbox" value={permission} {...form.register("permissions")} />
                  {permission}
                </label>
              ))}
          </div>
          {form.formState.errors.permissions && (
            <FormMessage>Select at least one permission.</FormMessage>
          )}
        </fieldset>
      ) : (
        <p className="sending-note">
          Permission: <code className="mono">emails:send</code> · Selected domain only.
        </p>
      )}
      {advanced && (
        <label className="field">
          Expires at (optional, local time)
          <input type="datetime-local" {...form.register("expiration")} />
        </label>
      )}
      {form.formState.errors.root?.message && (
        <FormMessage>{form.formState.errors.root.message}</FormMessage>
      )}
      <div>
        <button className="btn primary" type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Creating…" : "Create API key"}
        </button>
      </div>
    </form>
  );
}

function Secret({ credential, close }: { credential: IssuedKey; close: () => void }) {
  const id = useId();
  return (
    <Dialog
      title="Copy your API key"
      description="Store this in your server’s secret manager. Sendock won’t show it again."
      onClose={close}
    >
      <div className="stack">
        <div className="field">
          <label htmlFor={id}>{credential.name}</label>
          <div className="row sending-credential">
            <input
              id={id}
              className="mono"
              value={credential.token}
              readOnly
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
            <CopyValue value={credential.token} label="API key" />
          </div>
        </div>
        <div>
          <button className="btn primary" type="button" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  );
}

const keyWarnings = {
  Rename: "Only the display name changes.",
  Rotate:
    "The current secret will stop working immediately. Update every application with the new secret.",
  Expire:
    "Expiration can only be shortened. Applications using this key will stop working at the chosen time.",
  Revoke:
    "This permanently invalidates the credential. Applications using it will stop working immediately.",
};
function KeyDetails({
  item,
  close,
  issued,
}: {
  item: ApiKey;
  close: () => void;
  issued: (key: IssuedKey) => void;
}) {
  const { org, request } = useWorkspace();
  const cache = useQueryClient();
  const [action, setAction] = useState<keyof typeof keyWarnings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const manageable =
    item.permissions.every((p) => allowed(org, p)) && (org.role !== "developer" || !!item.domainId);
  async function submit(fields: FormData) {
    if (!action || busy) return;
    setBusy(true);
    setError(undefined);
    const path = `/api-keys/${item.id}`;
    try {
      switch (action) {
        case "Rename":
          await request(path, { name: fields.get("name") }, "PATCH");
          break;
        case "Expire":
          await request(`${path}/expire`, {
            expiresAt: new Date(String(fields.get("expiration"))).toISOString(),
          });
          break;
        case "Revoke":
          await request(path, undefined, "DELETE");
          break;
        case "Rotate":
          issued(await request<IssuedKey>(`${path}/rotate`, undefined, "POST"));
          break;
      }
      void cache.invalidateQueries({ queryKey: [org.id, "keys"] });
      close();
    } catch (err) {
      setError(displayError(err));
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={item.name}
      description={item.prefix ? `${item.prefix}…` : "API key"}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <dl className="key-meta">
        <dt>Key ID</dt>
        <dd>
          {item.id}
          <CopyValue value={item.id} label="key ID" />
        </dd>
        <dt>Permissions</dt>
        <dd>{item.permissions.join(", ")}</dd>
        <dt>Domain ID</dt>
        <dd>{item.domainId ?? "All domains"}</dd>
        <dt>Created</dt>
        <dd>{when(item.createdAt)}</dd>
        <dt>Last used</dt>
        <dd>{item.lastUsedAt ? when(item.lastUsedAt) : "Never"}</dd>
        <dt>Expires</dt>
        <dd>{item.expiresAt ? when(item.expiresAt) : "Never"}</dd>
        {item.revokedAt && (
          <>
            <dt>Revoked</dt>
            <dd>{when(item.revokedAt)}</dd>
          </>
        )}
      </dl>
      {!manageable ? (
        <p className="muted">Your permissions do not allow changes to this key.</p>
      ) : (
        isActive(item) &&
        (action ? (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              void submit(new FormData(event.currentTarget));
            }}
          >
            <p className="sending-note">{keyWarnings[action]}</p>
            {action === "Rename" && (
              <label className="field">
                Name
                <input name="name" required maxLength={80} defaultValue={item.name} />
              </label>
            )}
            {action === "Expire" && (
              <label className="field">
                Expires at (local time)
                <input required type="datetime-local" name="expiration" />
              </label>
            )}
            {error && <ErrorState error={error} />}
            <div className="row">
              <button
                disabled={busy}
                className="btn"
                type="button"
                onClick={() => {
                  setAction(undefined);
                  setError(undefined);
                }}
              >
                Cancel
              </button>
              <button
                disabled={busy}
                type="submit"
                className={action === "Rename" ? "btn primary" : "btn danger"}
              >
                Confirm {action.toLowerCase()}
              </button>
            </div>
          </form>
        ) : (
          <div className="row flex-wrap">
            {(Object.keys(keyWarnings) as (keyof typeof keyWarnings)[]).map((name) => (
              <button
                key={name}
                className={name === "Revoke" ? "btn danger" : "btn"}
                type="button"
                onClick={() => setAction(name)}
              >
                {name}
              </button>
            ))}
          </div>
        ))
      )}
    </Dialog>
  );
}

function KeysPage() {
  const workspace = useWorkspace();
  const { org } = workspace;
  const [creating, setCreating] = useState(false);
  const [credential, setCredential] = useState<IssuedKey>();
  const domains = useDomains(workspace);
  const keys = useKeys(workspace);
  const eligible =
    domains.data?.filter(
      (domain) => allowed(org, "emails:send") && canSendFrom(domain, workspace.provider),
    ) ?? [];
  const [selected, setSelected] = useState<ApiKey>();
  const admin = org.role === "owner" || org.role === "admin";
  const canIssue = admin || (allowed(org, "emails:send") && allowed(org, "domains:manage"));
  if (!allowed(org, "keys:manage"))
    return (
      <Page title="API Keys">
        <Empty
          title="API keys are restricted"
          description="Ask an organization administrator for access."
        />
      </Page>
    );
  const create = canIssue ? (
    <button className="btn primary" type="button" onClick={() => setCreating(true)}>
      Create API key
    </button>
  ) : null;
  return (
    <Page
      title="API Keys"
      description="Manage credentials, permissions and expiration. Last use updates at most every five minutes."
      action={!keys.error && keys.data?.length === 0 ? undefined : create}
    >
      {keys.error ? (
        <ErrorState error={keys.error} retry={() => void keys.refetch()} />
      ) : keys.isPending ? (
        <Loading />
      ) : keys.data.length ? (
        <div className="panel table-wrap">
          <table className="stack-table">
            <caption className="sending-sr">API keys</caption>
            <thead>
              <tr>
                <th scope="col">Key</th>
                <th scope="col">Scope</th>
                <th scope="col">Status</th>
                <th scope="col">Last used</th>
              </tr>
            </thead>
            <tbody>
              {keys.data.map((key) => (
                <tr key={key.id}>
                  <th scope="row">
                    <button
                      type="button"
                      className="sending-text-button"
                      onClick={() => setSelected(key)}
                    >
                      {key.name}
                    </button>
                    <small className="mono muted">
                      {key.prefix ? `${key.prefix}…` : "No prefix"}
                    </small>
                  </th>
                  <td data-label="Scope">
                    <code className="mono">
                      {key.domainId
                        ? (domains.data?.find((domain) => domain.id === key.domainId)?.name ??
                          "Restricted domain")
                        : "Organization"}
                    </code>
                    <small className="muted block">{key.permissions.join(", ")}</small>
                  </td>
                  <td data-label="Status">
                    <Status
                      value={key.revokedAt ? "revoked" : isActive(key) ? "active" : "expired"}
                    />
                  </td>
                  <td data-label="Last used">
                    {key.lastUsedAt ? (
                      <time dateTime={key.lastUsedAt}>{when(key.lastUsedAt)}</time>
                    ) : (
                      "Never"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="No API keys yet"
          description="Create a sending-only credential for a verified domain to connect your application."
          action={create}
        />
      )}
      {creating && (
        <Dialog
          title="Create API key"
          description="Select the narrowest scope for your application."
          onClose={() => setCreating(false)}
        >
          {domains.error ? (
            <ErrorState error={domains.error} retry={() => void domains.refetch()} />
          ) : domains.isLoading ? (
            <Loading />
          ) : admin || eligible.length ? (
            <IssueKeyForm
              advanced
              workspace={workspace}
              domains={eligible}
              issued={(key) => {
                setCreating(false);
                setCredential(key);
              }}
            />
          ) : (
            <Empty
              title="Verify a domain first"
              description="A sending key needs an enabled, verified domain with no outstanding provider checks."
              action={
                <Link className="btn" to="/$orgId/domains" params={{ orgId: org.id }}>
                  Open domains <ArrowRight size={14} aria-hidden="true" />
                </Link>
              }
            />
          )}
        </Dialog>
      )}
      {selected && (
        <KeyDetails item={selected} close={() => setSelected(undefined)} issued={setCredential} />
      )}
      {credential && <Secret credential={credential} close={() => setCredential(undefined)} />}
    </Page>
  );
}

function TestForm({
  workspace,
  domain,
  sent,
}: {
  workspace: Workspace;
  domain?: Domain;
  sent: (id: string) => void;
}) {
  const { provider, request, refresh } = workspace;
  const id = useId();
  const previous = useRef<{ payload: string; key: string } | undefined>(undefined);
  const form = useForm({
    resolver: zodResolver(testInput),
    defaultValues: {
      from: domain ? `hello@${domain.name}` : "",
      to: provider.mailpit ? "reader@example.test" : "",
      subject: "Sendock test email",
      text: "Your Sendock test message was sent.",
    },
  });
  async function submit(input: z.infer<typeof testInput>) {
    form.clearErrors("root");
    const payload = JSON.stringify(input);
    if (previous.current?.payload !== payload)
      previous.current = { payload, key: crypto.randomUUID() };
    try {
      const receipt = await request<Acceptance>("/emails", input, "POST", {
        "Idempotency-Key": previous.current.key,
      });
      previous.current = undefined;
      sent(receipt.id);
      toast.success("Test email queued");
      void refresh().catch(() => toast.error("Email queued. Reload to refresh saved progress."));
    } catch (error) {
      form.setError("root", { message: displayError(error).message });
    }
  }
  return (
    <form className="stack sending-form" noValidate onSubmit={form.handleSubmit(submit)}>
      <div className="sending-addresses">
        {(["from", "to"] as const).map((field) => (
          <div className="field" key={field}>
            <label htmlFor={`${id}-${field}`}>{field === "from" ? "From" : "To"}</label>
            <input
              id={`${id}-${field}`}
              type="email"
              autoComplete="off"
              spellCheck={false}
              placeholder={field === "from" ? "hello@mail.example.com" : "you@example.com"}
              aria-invalid={!!form.formState.errors[field]}
              {...form.register(field)}
            />
            {form.formState.errors[field] && (
              <FormMessage>
                {field === "from"
                  ? "Use an email address on an enabled, verified domain."
                  : "Enter one valid recipient address."}
              </FormMessage>
            )}
          </div>
        ))}
      </div>
      <div className="field">
        <label htmlFor={`${id}-subject`}>Subject</label>
        <input
          id={`${id}-subject`}
          maxLength={255}
          aria-invalid={!!form.formState.errors.subject}
          {...form.register("subject")}
        />
        {form.formState.errors.subject && (
          <FormMessage>Enter a subject of 1–255 characters.</FormMessage>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-text`}>Message</label>
        <textarea
          id={`${id}-text`}
          rows={3}
          maxLength={100000}
          aria-invalid={!!form.formState.errors.text}
          {...form.register("text")}
        />
        {form.formState.errors.text && <FormMessage>Enter a message.</FormMessage>}
      </div>
      {form.formState.errors.root?.message && (
        <FormMessage>{form.formState.errors.root.message}</FormMessage>
      )}
      <div className="sending-submit">
        <button className="btn primary" type="submit" disabled={form.formState.isSubmitting}>
          <Mail size={15} aria-hidden="true" />
          {form.formState.isSubmitting ? "Queueing…" : "Send test email"}
        </button>
        <small className="muted">
          {provider.mailpit
            ? "Captured locally by Mailpit."
            : "This sends a real email to the recipient."}
        </small>
      </div>
    </form>
  );
}

const inProgress = new Set(["accepted", "submitting", "deferred", "processing"]);
function useReceipt({ org, provider, request }: Workspace, id: string | null) {
  return useQuery({
    queryKey: [org.id, "email", id],
    staleTime: 0, // Refresh the summary when opening the full receipt from Overview.
    queryFn: () => request<Email>(`/emails/${id}`),
    enabled: !!id && allowed(org, "emails:read"),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === "submitted" && provider.kind === "ses") return 10000;
      return inProgress.has(status ?? "") ? 2000 : false;
    },
  });
}

function Receipt({ workspace, id }: { workspace: Workspace; id: string }) {
  const { org, provider, request } = workspace;
  const receipt = useReceipt(workspace, id);
  const status = receipt.data?.status;
  const events = useQuery({
    queryKey: [org.id, "email-events", id, status],
    queryFn: ({ signal }) =>
      allPages((query) => request<EventPage>(`/emails/${id}/events${query}`), signal),
    refetchInterval: inProgress.has(status ?? "") ? 3000 : false,
    enabled: !!status,
  });
  if (receipt.error)
    return <ErrorState error={receipt.error} retry={() => void receipt.refetch()} />;
  if (!receipt.data) return <Loading />;
  const email = receipt.data;
  return (
    <section className="panel sending-receipt" aria-label="Email details">
      <div className="sending-receipt-top">
        <div>
          <p className="sending-kicker">Email details</p>
          <h2>{email.subject}</h2>
        </div>
        <Status value={email.status} />
      </div>
      <dl className="sending-receipt-meta">
        <div>
          <dt>Message ID</dt>
          <dd>
            <code className="mono">{email.id}</code>
            <CopyValue value={email.id} label="message ID" />
          </dd>
        </div>
        <div>
          <dt>From</dt>
          <dd>
            <code className="mono">{email.from}</code>
          </dd>
        </div>
        <div>
          <dt>Accepted</dt>
          <dd>
            <time dateTime={email.createdAt}>{when(email.createdAt)}</time>
          </dd>
        </div>
      </dl>
      <div className="sending-receipt-detail stack">
        <div className="sending-between">
          <h3>Recipients</h3>
          <button
            className="btn ghost"
            type="button"
            onClick={() => {
              void receipt.refetch();
              void events.refetch();
            }}
          >
            Refresh status
          </button>
        </div>
        <ul className="sending-recipient-list">
          {email.recipients.map((recipient) => (
            <li key={recipient.id}>
              <div>
                <code className="mono">{recipient.address}</code>
                <small className="muted">
                  <time dateTime={recipient.updatedAt}>{when(recipient.updatedAt)}</time> ·{" "}
                  {recipient.attempts} {recipient.attempts === 1 ? "attempt" : "attempts"}
                  {recipient.reason ? ` · ${recipient.reason.replaceAll("_", " ")}` : ""}
                </small>
                <details>
                  <summary>Identifiers</summary>
                  <small>
                    Recipient: {recipient.id}{" "}
                    <CopyValue value={recipient.id} label="recipient ID" />
                  </small>
                  {recipient.messageId && (
                    <small>
                      Provider: {recipient.messageId}{" "}
                      <CopyValue value={recipient.messageId} label="provider ID" />
                    </small>
                  )}
                </details>
              </div>
              <Status value={recipient.status} />
            </li>
          ))}
        </ul>
        {email.status === "submitted" && (
          <p className="sending-note">
            {provider.mailpit
              ? "Mailpit accepted the message. Open your local Mailpit inbox to inspect the captured email."
              : "Your provider accepted the message. This is not confirmation of recipient delivery."}
          </p>
        )}
        {email.status === "delivered" && (
          <p className="sending-note">
            The recipient server accepted the email. Inbox placement cannot be verified.
          </p>
        )}
        {email.status === "unknown" && (
          <p className="sending-note">
            The handoff could not be confirmed. Check your provider before sending another copy.
          </p>
        )}
        <h3>Delivery events</h3>
        {events.error ? (
          <ErrorState error={events.error} retry={() => void events.refetch()} />
        ) : events.isPending ? (
          <Loading />
        ) : events.data.length ? (
          <ol className="sending-events">
            {[...events.data]
              .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
              .map((event) => (
                <li key={event.id}>
                  <Status value={event.status} />
                  <small className="muted">
                    {email.recipients.find((r) => r.id === event.recipientId)?.address} ·{" "}
                    {event.attempt > 0 ? `Attempt ${event.attempt} · ` : ""}
                    {event.source === "provider" ? "Provider" : "Sendock"}
                    {event.reason ? ` · ${event.reason.replaceAll("_", " ")}` : ""}
                  </small>
                  <CopyValue label="event ID" value={event.id} />
                  <time className="muted" dateTime={event.occurredAt}>
                    {when(event.occurredAt)}
                  </time>
                </li>
              ))}
          </ol>
        ) : (
          <p className="muted">No delivery events recorded yet.</p>
        )}
      </div>
    </section>
  );
}

const emailsRoute = getRouteApi("/$orgId/emails");
function EmailsPage() {
  const workspace = useWorkspace();
  const { org } = workspace;
  const domains = useDomains(workspace);
  const { messageId, ...filters } = emailsRoute.useSearch();
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const canRead = allowed(org, "emails:read");
  const canSend = allowed(org, "emails:send");

  const from = domains.data?.find((domain) => canSendFrom(domain, workspace.provider));
  const open = (
    <button className="btn primary" type="button" onClick={() => setShowForm(true)}>
      <Mail size={15} aria-hidden="true" />
      Send test email
    </button>
  );
  return (
    <Page
      title="Emails"
      description="Review delivery history and recipient outcomes."
      action={canSend ? open : null}
    >
      {!canRead ? (
        <Empty
          title="Delivery history is restricted"
          description="Ask an organization administrator for permission to read delivery status."
        />
      ) : messageId ? (
        <>
          <div>
            <Link
              className="btn ghost"
              to="/$orgId/emails"
              params={{ orgId: org.id }}
              search={filters}
            >
              ← Back to emails
            </Link>
          </div>
          <Receipt key={messageId} workspace={workspace} id={messageId} />
        </>
      ) : (
        <EmailHistory filters={filters} />
      )}
      {showForm && canSend && (
        <Dialog
          title="Send a test email"
          description="Send one message from a verified domain to test this installation."
          onClose={() => setShowForm(false)}
        >
          <TestForm
            workspace={workspace}
            {...(from ? { domain: from } : {})}
            sent={(acceptedId) => {
              setShowForm(false);
              if (router.state.location.pathname !== `/${org.id}/emails`) return;
              void router.navigate({
                to: "/$orgId/emails",
                params: { orgId: org.id },
                search: { messageId: acceptedId },
                replace: true,
              });
            }}
          />
        </Dialog>
      )}
    </Page>
  );
}

function OverviewPage() {
  const workspace = useWorkspace();
  const { org, provider, request, refresh } = workspace;
  const domains = useDomains(workspace);
  const keys = useKeys(workspace);
  const [newDomain, setNewDomain] = useState<Domain>();
  const [secret, setSecret] = useState<IssuedKey>();
  const [sentId, setSentId] = useState<string>();
  const [expanded, setExpanded] = useState<number>();
  const canDomains = allowed(org, "domains:manage");
  const canKeys = allowed(org, "keys:manage") && allowed(org, "emails:send");
  const canSend = allowed(org, "emails:send");
  const canRead = allowed(org, "emails:read");
  const eligible = domains.data?.filter((domain) => canSendFrom(domain, provider)) ?? [];
  const first = eligible[0];
  const activeKey = keys.data?.some(
    (key) =>
      key.domainId &&
      key.permissions.includes("emails:send") &&
      isActive(key) &&
      eligible.some((domain) => domain.id === key.domainId),
  );
  const receiptId = sentId ?? org.lastEmailId;
  const showSetup = canSend && !org.dismissed;
  const receipt = useReceipt(workspace, showSetup ? receiptId : null);
  const params = { orgId: org.id };
  const progress = useMutation({
    mutationFn: async (dismissed: boolean) => {
      await request("/progress", { dismissed });
      await refresh();
    },
  });
  const pendingDomain =
    newDomain ??
    domains.data?.find((domain) => domain.state === "enabled" && !canSendFrom(domain, provider));
  const steps = [
    {
      title: "Inspect your sending provider",
      visible: true,
      icon: Server,
      done: true,
      hint: provider.mailpit
        ? "Mailpit is configured for local capture."
        : provider.kind === "ses"
          ? "Amazon SES is configured."
          : "An SMTP relay is configured.",
      body: (
        <p className="muted">
          See the provider panel for setup details. Registration and message events will confirm
          readiness.
        </p>
      ),
    },
    {
      title: "Verify a sending domain",
      visible: canDomains,
      icon: Globe2,
      done: !!first,
      hint: first ? first.name : "Prove you control the domain in your From address.",
      body: domains.error ? (
        <ErrorState error={domains.error} retry={() => void domains.refetch()} />
      ) : domains.isPending ? (
        <Loading />
      ) : first ? (
        <Link className="btn" to="/$orgId/domains" params={params}>
          Open domains <ArrowRight size={14} aria-hidden="true" />
        </Link>
      ) : pendingDomain ? (
        <div className="stack">
          <p className="muted">
            Checking <code className="mono">{pendingDomain.name}</code>
          </p>
          <DomainCheck key={pendingDomain.id} workspace={workspace} initial={pendingDomain} />
        </div>
      ) : (
        <DomainRegistration workspace={workspace} onSuccess={setNewDomain} />
      ),
    },
    {
      title: "Create a sending API key",
      visible: canKeys && canDomains,
      icon: KeyRound,
      done: !!activeKey,
      hint: activeKey
        ? "An active domain-scoped key is available."
        : "Give your application permission to send from one domain.",
      body: keys.error ? (
        <ErrorState error={keys.error} retry={() => void keys.refetch()} />
      ) : keys.isPending ? (
        <Loading />
      ) : !first ? (
        <p className="muted">Verify a sending domain before creating a key.</p>
      ) : (
        <IssueKeyForm
          workspace={workspace}
          domains={eligible}
          issued={(key) => {
            setSecret(key);
            setExpanded(undefined);
          }}
        />
      ),
    },
    {
      title: "Send a test email",
      visible: canSend,
      icon: Mail,
      done: !!receiptId,
      hint: receiptId
        ? "Sendock recorded a test message."
        : "Send a message through your configured provider.",
      body:
        !first && canDomains ? (
          <p className="muted">Verify a sending domain before sending a message.</p>
        ) : (
          <TestForm
            workspace={workspace}
            {...(first ? { domain: first } : {})}
            sent={(id) => {
              setSentId(id);
              setExpanded(undefined);
            }}
          />
        ),
    },
    {
      title: "Inspect delivery status",
      visible: canRead,
      icon: ListChecks,
      done: !!receipt.data,
      hint: receiptId
        ? "Follow the latest test and its recipient events."
        : "Follow the message from acceptance to handoff.",
      body: receiptId ? (
        <div className="sending-submit">
          <Link
            className="btn primary"
            to="/$orgId/emails"
            params={params}
            search={{ messageId: receiptId }}
          >
            View test email <ArrowRight size={14} aria-hidden="true" />
          </Link>
          {receipt.data && <Status value={receipt.data.status} />}
        </div>
      ) : (
        <p className="muted">Send a test email to open its delivery timeline.</p>
      ),
    },
  ].filter((step) => step.visible);
  const completed = steps.filter((step) => step.done).length;
  const next = steps.findIndex((step) => !step.done);
  const open = expanded ?? (next < 0 ? steps.length - 1 : next);
  return (
    <Page
      title="Overview"
      action={
        canSend && org.dismissed ? (
          <button
            className="btn"
            type="button"
            disabled={progress.isPending}
            onClick={() => progress.mutate(false)}
          >
            Show setup checklist
          </button>
        ) : null
      }
    >
      {progress.error && <ErrorState error={progress.error} />}
      <div className="sending-overview">
        <div className="stack">
          {showSetup ? (
            <section className="panel sending-checklist" aria-label="Setup checklist">
              <header className="sending-checklist-head">
                <svg className="flight" viewBox="0 0 170 86" fill="none" aria-hidden="true">
                  <path
                    d="M3 68C65 80 76 30 53 39S61 98 119 38"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeDasharray="4 5"
                    strokeLinecap="round"
                  />
                  <g stroke="currentColor" strokeLinejoin="round">
                    <path d="M103 20 157 6 137 55 125 34Z" fill="var(--tint)" />
                    <path d="m125 34 32-28-37 23 1 14 7-5" fill="currentColor" />
                  </g>
                </svg>
                <div>
                  <p className="sending-kicker">First send</p>
                  <h2>Get started with Sendock</h2>
                  <p className="muted">Complete these steps to send a test email.</p>
                </div>
                <button
                  className="btn ghost icon"
                  type="button"
                  disabled={progress.isPending}
                  aria-label="Dismiss setup checklist"
                  title="Dismiss setup checklist"
                  onClick={() => progress.mutate(true)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </header>
              <div
                className="sending-progress"
                role="progressbar"
                aria-label="Setup progress"
                aria-valuenow={completed}
                aria-valuemin={0}
                aria-valuemax={steps.length}
              >
                <div aria-hidden="true">
                  {steps.map((step) => (
                    <i key={step.title} data-complete={step.done} />
                  ))}
                </div>
                <span className="mono muted">
                  {completed} / {steps.length}
                </span>
              </div>
              <ol className="sending-steps">
                {steps.map((step, index) => {
                  const StepIcon = step.icon;
                  const isOpen = open === index;
                  return (
                    <li key={step.title} data-open={isOpen} data-done={step.done}>
                      <button
                        type="button"
                        className="sending-step"
                        aria-expanded={isOpen}
                        aria-controls={`sending-step-${index}`}
                        onClick={() => setExpanded(isOpen ? -1 : index)}
                      >
                        <span className="sending-step-icon">
                          {step.done ? (
                            <Check size={15} aria-hidden="true" />
                          ) : (
                            <StepIcon size={15} aria-hidden="true" />
                          )}
                        </span>
                        <span className="sending-step-label">
                          <strong>{step.title}</strong>
                          <small className="muted">{step.hint}</small>
                        </span>
                        {step.done && <span className="sending-sr">Complete</span>}
                        <ChevronDown
                          size={15}
                          className="sending-step-chevron"
                          aria-hidden="true"
                        />
                      </button>
                      <div
                        id={`sending-step-${index}`}
                        className="sending-step-body"
                        hidden={!isOpen}
                      >
                        {isOpen && step.body}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : allowed(org, "usage:read") ? (
            <Volume />
          ) : null}
        </div>
        <aside className="stack sending-sidebar">
          <ProviderCard provider={provider} />
          {(canDomains || canKeys || (canRead && receiptId)) && (
            <Panel title="Quick access" icon={ArrowUpRight}>
              <div className="sending-shortcuts">
                {canDomains && (
                  <Link to="/$orgId/domains" params={params}>
                    <Globe2 size={15} aria-hidden="true" /> <span>Domains</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                )}
                {canKeys && (
                  <Link to="/$orgId/keys" params={params}>
                    <KeyRound size={15} aria-hidden="true" /> <span>API Keys</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                )}
                {canRead && receiptId && (
                  <Link to="/$orgId/emails" params={params} search={{ messageId: receiptId }}>
                    <Mail size={15} aria-hidden="true" /> <span>Latest test email</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                )}
              </div>
            </Panel>
          )}
        </aside>
      </div>
      {showSetup && allowed(org, "usage:read") && <Volume />}
      {canRead && <Activity />}
      {secret && <Secret credential={secret} close={() => setSecret(undefined)} />}
    </Page>
  );
}

// Remount org-specific form fields, dialogs and one-time credentials on switching.
export function Overview() {
  return <OverviewPage key={useWorkspace().org.id} />;
}
export function Domains() {
  return <DomainsPage key={useWorkspace().org.id} />;
}
export function Keys() {
  return <KeysPage key={useWorkspace().org.id} />;
}
export function Emails() {
  return <EmailsPage key={useWorkspace().org.id} />;
}
