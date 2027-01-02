import {
  createKey,
  expireKey,
  renameKey,
  pageQuery,
  type ListInput,
  type PageQuery,
  type CreateKey,
  type ApiKey,
  type RenameKey,
} from "@sendock/contracts";
import {
  type Context,
  type Credential,
  type Grant,
  type RequireAccess,
  SendockError,
  found,
  idOf,
  page,
  parse,
  generateCredential,
} from "./access.js";

export interface KeyStore {
  create(org: string, input: CreateKey, credential: Credential): Promise<ApiKey>;
  list(org: string, query: PageQuery): Promise<ApiKey[]>;
  get(org: string, id: string): Promise<ApiKey | null>;
  rename(org: string, id: string, name: string): Promise<ApiKey>;
  rotate(org: string, current: ApiKey, credential: Credential): Promise<ApiKey>;
  expire(org: string, id: string, expiresAt: Date): Promise<ApiKey>;
  revoke(org: string, id: string): Promise<void>;
}

function canDelegate(grant: Grant, key: CreateKey | ApiKey) {
  if (
    (grant.requireDomainKey && !key.domainId) ||
    key.permissions.some((p) => !grant.permissions.includes(p)) ||
    (grant.expiresAt != null &&
      (!key.expiresAt || Date.parse(key.expiresAt) > Date.parse(grant.expiresAt)))
  )
    throw new SendockError(
      "forbidden",
      "Cannot delegate broader permissions or a longer lifetime.",
    );
}

export function keyService(store: KeyStore, requireAccess: RequireAccess) {
  const admin = (ctx: Context) => requireAccess(ctx, "keys:manage");
  async function target(id: string, ctx: Context) {
    const grant = await admin(ctx);
    const key = found(await store.get(grant.organizationId, idOf(id)));
    canDelegate(grant, key);
    return { org: grant.organizationId, key };
  }
  return {
    async create(input: CreateKey, ctx: Context) {
      const grant = await admin(ctx);
      const key = parse(
        createKey,
        input,
        "Provide a name, unique permissions and optionally a domainId and ISO expiration with timezone.",
      );
      if (grant.requireDomainKey && !key.domainId)
        throw new SendockError("invalid_request", "Select a sending domain.");
      if (
        key.domainId &&
        key.permissions.some((p) => p !== "emails:send" && p !== "marketing:send")
      )
        throw new SendockError(
          "invalid_request",
          "Domain-restricted keys allow only emails:send or marketing:send.",
        );
      if (key.expiresAt && Date.parse(key.expiresAt) <= Date.now())
        throw new SendockError("invalid_request", "expiresAt must be in the future.");
      canDelegate(grant, key);
      const { stored, token } = generateCredential();
      return { ...(await store.create(grant.organizationId, key, stored)), token };
    },
    async list(input: ListInput, ctx: Context) {
      const { organizationId } = await admin(ctx);
      const query = parse(pageQuery, input, "Use limit 1–100 and an optional after UUID.");
      return page(await store.list(organizationId, query), query.limit);
    },
    async get(id: string, ctx: Context) {
      return found(await store.get((await admin(ctx)).organizationId, idOf(id)));
    },
    async rename(id: string, input: RenameKey, ctx: Context) {
      const { org, key } = await target(id, ctx);
      const { name } = parse(renameKey, input, "Provide a name of 1–80 characters.");
      return store.rename(org, key.id, name);
    },
    async rotate(id: string, ctx: Context) {
      const { org, key } = await target(id, ctx);
      const { stored, token } = generateCredential();
      return { ...(await store.rotate(org, key, stored)), token };
    },
    async expire(id: string, input: unknown, ctx: Context) {
      const { org, key } = await target(id, ctx);
      const { expiresAt } = parse(expireKey, input, "Provide an ISO expiration with timezone.");
      if (
        Date.parse(expiresAt) <= Date.now() ||
        (key.expiresAt && Date.parse(expiresAt) >= Date.parse(key.expiresAt))
      )
        throw new SendockError(
          "invalid_request",
          "Choose a future time earlier than the current expiration.",
        );
      return store.expire(org, key.id, new Date(expiresAt));
    },
    async revoke(id: string, ctx: Context) {
      const { org, key } = await target(id, ctx);
      await store.revoke(org, key.id);
    },
  };
}
