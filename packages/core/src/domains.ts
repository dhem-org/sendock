import { randomBytes } from "node:crypto";
import {
  pageQuery,
  registerDomain,
  updateDomain,
  type Domain,
  type DnsResult,
  type ListInput,
  type PageQuery,
  type RegisterDomain,
  type UpdateDomain,
} from "@sendock/contracts";
import {
  type Context,
  type RequireAccess,
  SendockError,
  found,
  idOf,
  page,
  parse,
} from "./access.js";
import { checkDns, type DnsOptions, normalizeDomain } from "./dns.js";

export type Registration = { domain: Domain; revision: number };
export interface DomainStore {
  register(
    org: string,
    name: string,
    challenge: string,
    providerReady: false | null,
  ): Promise<Domain>;
  list(org: string, query: PageQuery): Promise<Domain[]>;
  get(org: string, id: string): Promise<Registration | null>;
  change(
    org: string,
    id: string,
    revision: number,
    state: Domain["state"] | "deleted",
  ): Promise<Domain>;
  verify(
    org: string,
    id: string,
    revision: number,
    status: DnsResult["status"],
    providerReady: boolean | null,
    policy?: string,
  ): Promise<Domain>;
}

export function domainService(store: DomainStore, requireAccess: RequireAccess, dns: DnsOptions) {
  const admin = (ctx: Context) => requireAccess(ctx, "domains:manage");
  async function lookup(org: string, id: string) {
    return found(await store.get(org, idOf(id)));
  }
  async function change(
    id: string,
    state: Domain["state"] | "deleted",
    grant: Awaited<ReturnType<typeof admin>>,
  ) {
    const current = await lookup(grant.organizationId, id);
    if (
      (state === "suspended" || current.domain.state === "suspended") &&
      !grant.permissions.includes("domains:suspend")
    )
      throw new SendockError("forbidden");
    return store.change(grant.organizationId, current.domain.id, current.revision, state);
  }
  async function verify(id: string, ctx: Context, provision = false) {
    const { organizationId, permissions } = await admin(ctx);
    const { domain, revision } = await lookup(organizationId, id);
    const adapter = dns.providerDomains;
    const requirements = dns.providerDns?.(domain.name) ?? [];
    if (provision) {
      if (!permissions.includes("domains:provision")) throw new SendockError("forbidden");
      if (!adapter || domain.ownership !== "verified" || domain.state === "suspended")
        throw new SendockError(
          "state_conflict",
          "Configure the provider and verify ownership before provisioning an unsuspended domain.",
        );
    }
    if (!adapter && domain.providerReady !== null && !requirements.length)
      throw new SendockError(
        "state_conflict",
        "Verify using a host configured with this domain's provider DNS requirements.",
      );
    // Do not disclose identity information or create resources for an unproven name.
    const ownership = await checkDns(domain.challenge, dns);
    const identity =
      adapter && ownership.status === "match"
        ? await adapter.inspect(domain.name, provision)
        : undefined;
    const provider = await Promise.all(
      [...requirements, ...(identity?.records ?? [])].map((record) => checkDns(record, dns)),
    );
    for (const result of provider.slice(requirements.length)) {
      const conflict = result.status === "match" && adapter?.conflict?.(result);
      if (conflict) {
        result.status = "incorrect";
        result.message = conflict;
      }
    }
    const recordsReady = provider.every((record) => record.status === "match");
    const ready = adapter
      ? !!identity?.ready && recordsReady
      : provider.length
        ? recordsReady
        : null;
    const updated = await store.verify(
      organizationId,
      domain.id,
      revision,
      ownership.status,
      ready,
      adapter?.policy,
    );
    return {
      domain: updated,
      ownership,
      provider,
      ...(identity ? { providerMessage: identity.message } : {}),
    };
  }
  return {
    async register(input: RegisterDomain, ctx: Context) {
      const { organizationId } = await admin(ctx);
      const { name } = parse(
        registerDomain,
        input,
        "Provide only a domain name in the name field.",
      );
      const normalized = normalizeDomain(name);
      return store.register(
        organizationId,
        normalized,
        `sendock-verification=${randomBytes(32).toString("hex")}`,
        dns.providerDomains || dns.providerDns?.(normalized).length ? false : null,
      );
    },
    async list(input: ListInput, ctx: Context) {
      const { organizationId } = await admin(ctx);
      const query = parse(pageQuery, input, "Use limit 1–100 and an optional after UUID.");
      return page(await store.list(organizationId, query), query.limit);
    },
    async get(id: string, ctx: Context) {
      return (await lookup((await admin(ctx)).organizationId, id)).domain;
    },
    async update(id: string, input: UpdateDomain, ctx: Context) {
      const grant = await admin(ctx);
      const { state } = parse(updateDomain, input, "Set state to enabled, disabled or suspended.");
      return change(id, state, grant);
    },
    async delete(id: string, ctx: Context) {
      await change(id, "deleted", await admin(ctx));
    },
    verify: (id: string, ctx: Context) => verify(id, ctx),
    provision: (id: string, ctx: Context) => verify(id, ctx, true),
  };
}
