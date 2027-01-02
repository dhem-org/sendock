import { randomBytes } from "node:crypto";
import {
  type ContactInput,
  type MarketingChange,
  type MarketingQuery,
  type MarketingResult,
  resourceId,
  type SegmentFilter,
} from "@sendock/contracts";
import { type ContactStore, digest, type SendingPolicy, SendockError } from "@sendock/core";
import { and, or, type SQL, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type HostHooks, hostQuery } from "./host.js";

type Contact = NonNullable<MarketingResult["contacts"]>[number];
type Consent = Extract<MarketingChange, { action: "consent" }>;
type Condition = SegmentFilter["groups"][number]["conditions"][number];
type Item = { id: string; name: string };
const columns = sql`c.id,c.email,c.first_name as "firstName",c.last_name as "lastName"
  ,c.tags,c.properties,c.metadata,c.status,c.generation,c.created_at as "createdAt"`;

function view(row: Contact): Contact {
  return { ...row, createdAt: new Date(row.createdAt).toISOString() };
}

function required<T>(value: T | undefined): T {
  if (!value) throw new SendockError("not_found");
  return value;
}

async function lock(tx: NodePgDatabase, org: string) {
  required(
    (await hostQuery(tx)`select id from sendock.organizations where id=${org} for update`)[0],
  );
}

function predicate(c: Condition): SQL {
  switch (c.field) {
    case "tag":
      return sql`c.tags @> array[${c.value}]::text[]`;
    case "audience":
      return sql`exists(select
        from sendock.audience_members m
        where m.organization_id=c.organization_id and m.contact_id=c.id and m.audience_id=${c.value})`;
    case "status":
      return sql`c.status=${c.value}`;
    case "createdAt":
      return sql`c.created_at ${c.op === "gt" ? sql`>` : sql`<`} ${c.value}::timestamptz`;
    case "property": {
      const field = sql`c.properties -> ${c.key}::text`;
      const value = sql`${JSON.stringify(c.value)}::jsonb`;
      const op = c.op === "gt" ? sql`>` : c.op === "lt" ? sql`<` : sql`=`;
      // JSONB has a built-in ordering across types; do not compare strings with numbers.
      return sql`(jsonb_typeof(${field})=jsonb_typeof(${value}) and ${field} ${op} ${value})`;
    }
    default: {
      const field = {
        email: sql`c.email`,
        firstName: sql`c.first_name`,
        lastName: sql`c.last_name`,
      }[c.field];
      return c.op === "eq"
        ? sql`lower(${field})=lower(${c.value})`
        : sql`strpos(lower(${field}),lower(${c.value}))>0`;
    }
  }
}
const combine = { and, or };

async function list(
  tx: NodePgDatabase,
  org: string,
  input: Extract<MarketingQuery, { action: "list" }>,
): Promise<MarketingResult> {
  const { search, filter, limit = 50, cursor } = input;
  const where = and(
    sql`c.organization_id=${org}`,
    search
      ? sql`strpos(lower(c.email || ' ' || c.first_name || ' ' || c.last_name),lower(${search}))>0`
      : undefined,
    filter
      ? combine[filter.join](
          ...filter.groups.map((g) => combine[g.join](...g.conditions.map(predicate))),
        )
      : undefined,
  );
  const sort = input.sort === "email" ? sql`email` : sql`created_at`;
  const asc = input.direction === "asc";
  const direction = asc ? sql`asc` : sql`desc`;
  if (cursor !== undefined && !resourceId.safeParse(cursor).success)
    throw new SendockError("invalid_request");
  // Use the scoped anchor in SQL so PostgreSQL timestamps retain microsecond precision.
  const after = cursor
    ? sql`(c.${sort},c.id) ${asc ? sql`>` : sql`<`} (select ${sort},id
      from sendock.contacts where organization_id=${org} and id=${cursor})`
    : undefined;
  const { rows } = await tx.execute<Contact>(
    sql`select ${columns}
      from sendock.contacts c
      where ${and(where, after)} order by c.${sort} ${direction},c.id ${direction} limit ${limit + 1}`,
  );
  const countQuery =
    filter || search
      ? sql`select count(*)::int as count from sendock.contacts c where ${where}`
      : sql`select contact_count as count from sendock.organizations where id=${org}`;
  const count = cursor
    ? undefined
    : (await tx.execute<{ count: number }>(countQuery)).rows[0]?.count;
  const contacts = rows.slice(0, limit).map(view);
  return { contacts, count, cursor: rows.length > limit ? (contacts.at(-1)?.id ?? null) : null };
}

async function topics(tx: NodePgDatabase, org: string, id: string) {
  return hostQuery(tx)<
    Item & { subscribed: boolean }
  >`select t.id,t.name,coalesce(p.status='subscribed',false) as subscribed
    from sendock.topics t left join sendock.topic_preferences p
      on p.organization_id=t.organization_id and p.topic_id=t.id and p.contact_id=${id}
    where t.organization_id=${org} order by t.name,t.id`;
}

async function query(
  tx: NodePgDatabase,
  org: string,
  input: MarketingQuery,
  host?: HostHooks,
  url?: string,
): Promise<MarketingResult> {
  const q = hostQuery(tx);
  if (input.action === "list") return list(tx, org, input);
  if (input.action === "detail") {
    const { id } = input;
    const contact = required(
      (
        await tx.execute<Contact>(
          sql`select ${columns} from sendock.contacts c where c.organization_id=${org} and c.id=${id}`,
        )
      ).rows[0],
    );
    const history = await q<{
      status: Contact["status"];
      source: string;
      evidence: string;
      topicId: string | null;
      createdAt: string;
    }>`select status,source,evidence,topic_id as "topicId",created_at as "createdAt"
      from sendock.consent_history where organization_id=${org} and contact_id=${id} order by id desc`;
    const audiences = await q<
      Item & { count: number }
    >`select a.id,a.name,(select count(*)::int from sendock.audience_members m
      where m.organization_id=a.organization_id and m.audience_id=a.id) as count
      from sendock.audiences a join sendock.audience_members link
        on link.organization_id=a.organization_id and link.audience_id=a.id
      where a.organization_id=${org} and link.contact_id=${id} order by a.name,a.id`;
    return {
      contacts: [view(contact)],
      history: history.map((h) => ({ ...h, createdAt: new Date(h.createdAt).toISOString() })),
      topics: await topics(tx, org, id),
      audiences,
    };
  }
  const limits = await host?.marketing?.(q, org);
  const [settings] = await q<{
    enabled: boolean;
    sender: string | null;
    monthlyLimit: number | null;
    reservation: number;
  }>`select enabled,sender,monthly_limit as "monthlyLimit",reservation
    from sendock.marketing_settings where organization_id=${org}`;
  const [usage] = await q<{
    used: string;
  }>`select used
    from sendock.marketing_usage
    where organization_id=${org} and month=date_trunc('month',now() at time zone 'UTC')::date`;
  const total = required(
    (
      await q<{ count: number; policy: SendingPolicy; suspended: boolean }>`
    select contact_count as count,sending_policy as policy,suspended from sendock.organizations where id=${org}`
    )[0],
  );
  const policy = total.policy;
  const reservation = Math.max(settings?.reservation ?? 0, policy.marketing?.reservation ?? 0);
  const cap = Math.max(
    0,
    Math.min(
      settings?.monthlyLimit ?? Infinity,
      policy.marketing?.monthly ?? Infinity,
      (policy.monthly ?? Infinity) - reservation,
      limits?.monthlyLimit ?? Infinity,
      (limits?.sharedLimit ?? Infinity) - Math.max(reservation, limits?.reservation ?? 0),
    ),
  );
  return {
    count: total.count,
    settings: {
      enabled: settings?.enabled ?? false,
      sender: settings?.sender ?? null,
      configuredMonthlyLimit: settings?.monthlyLimit ?? null,
      configuredReservation: settings?.reservation ?? 0,
      monthlyLimit: Number.isFinite(cap) ? cap : null,
      reservation: Math.max(reservation, limits?.reservation ?? 0),
      used: limits?.periodUsed ?? Number(usage?.used ?? 0),
      available:
        !!url &&
        !total.suspended &&
        policy.marketing?.enabled !== false &&
        (limits?.enabled ?? true),
      contactLimit: limits?.contactLimit ?? null,
    },
    audiences: await q<
      Item & { count: number }
    >`select a.id,a.name,count(m.contact_id)::int as count
      from sendock.audiences a left join sendock.audience_members m
        on m.organization_id=a.organization_id and m.audience_id=a.id
      where a.organization_id=${org} group by a.organization_id,a.id order by a.name,a.id`,
    topics:
      await q<Item>`select id,name from sendock.topics where organization_id=${org} order by name,id`,
    segments: await q<
      Item & { filter: SegmentFilter }
    >`select id,name,filter from sendock.segments where organization_id=${org} order by name,id`,
  };
}

async function upsert(
  tx: NodePgDatabase,
  org: string,
  contacts: ContactInput[],
  host?: HostHooks,
): Promise<MarketingResult> {
  const unique = new Map<string, ContactInput>();
  for (const input of contacts) {
    const email = input.email.toLowerCase();
    unique.set(email, { ...unique.get(email), ...input, email });
  }
  const q = hostQuery(tx);
  const limit = (await host?.marketing?.(q, org))?.contactLimit;
  if (limit != null) {
    const [counts] = await q<{
      total: number;
      existing: number;
    }>`select contact_count as total,
      (select count(*)::int
        from sendock.contacts where organization_id=${org} and email=any(${[...unique.keys()]}::text[])) as existing
      from sendock.organizations where id=${org}`;
    if (
      counts &&
      counts.existing < unique.size &&
      counts.total + unique.size - counts.existing > limit
    )
      throw new SendockError("quota_exceeded");
  }
  // Merge only supplied fields; neither import nor profile edits can grant consent.
  const data = JSON.stringify([...unique.values()]);
  const { rows } = await tx.execute<Contact>(sql`
    with input as (select x->>'email' as address,x from jsonb_array_elements(${data}::jsonb) x)
    insert into sendock.contacts as c(organization_id,email,first_name,last_name,tags,properties,metadata,status)
    select ${org},address,coalesce(x->>'firstName',prior.first_name,''),coalesce(x->>'lastName',prior.last_name,''),
      case when x?'tags' then array(select distinct jsonb_array_elements_text(x->'tags') order by 1)
        else coalesce(prior.tags,'{}') end,
      coalesce(x->'properties',prior.properties,'{}'),coalesce(x->'metadata',prior.metadata,'{}'),
      case when exists(select from sendock.contact_optouts where organization_id=${org}
        and address_hash=sha256(convert_to(${org}::uuid::text||':'||address,'UTF8')))
        then 'unsubscribed' else 'pending' end::sendock.consent_status
    from input left join sendock.contacts prior on prior.organization_id=${org} and prior.email=address
    on conflict (organization_id,email) do update set
      first_name=excluded.first_name,last_name=excluded.last_name,tags=excluded.tags,
      properties=excluded.properties,metadata=excluded.metadata
    returning ${columns}`);
  return { count: rows.length, contacts: rows.map(view) };
}

export async function marketingTarget(
  tx: NodePgDatabase,
  org: string,
  address: string,
  topicId: string | null,
): Promise<{ id: string; generation: number } | null> {
  const [row] = await hostQuery(tx)<{
    id: string;
    generation: number;
  }>`select c.id,c.generation from sendock.contacts c
 where c.organization_id=${org} and c.email=${address.toLowerCase()} and c.status='subscribed'
 and (${topicId}::uuid is null or exists(select
   from sendock.topic_preferences p
   where p.organization_id=c.organization_id
   and p.contact_id=c.id and p.topic_id=${topicId} and p.status='subscribed'))`;
  return row ?? null;
}

export async function preferenceToken(
  tx: NodePgDatabase,
  org: string,
  id: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await hostQuery(tx)`insert into sendock.contact_tokens(digest,organization_id,contact_id)
    values(${digest(token)},${org},${id})`;
  return token;
}

async function consent(
  tx: NodePgDatabase,
  org: string,
  input: Consent,
  url?: string,
): Promise<MarketingResult> {
  const q = hostQuery(tx);
  const { id, status, topicId, source, evidence } = input;
  const contact = required(
    (
      await q<{
        email: string;
      }>`update sendock.contacts set generation=generation+1,status=case when ${topicId ?? null}::uuid is null then ${status}::sendock.consent_status else status end
        where organization_id=${org} and id=${id} returning email`
    )[0],
  );
  if (topicId) {
    required(
      (await q`select id from sendock.topics where organization_id=${org} and id=${topicId}`)[0],
    );
    await q`insert into sendock.topic_preferences(organization_id,contact_id,topic_id,status)
      values(${org},${id},${topicId},${status})
      on conflict(organization_id,contact_id,topic_id) do update set status=excluded.status`;
  } else if (status === "unsubscribed") {
    await q`insert into sendock.contact_optouts(organization_id,address_hash)
      values(${org},sha256(convert_to(${org}::uuid::text||':'||${contact.email},'UTF8'))) on conflict do nothing`;
  } else if (status === "subscribed") {
    await q`delete
      from sendock.contact_optouts
      where organization_id=${org}
      and address_hash=sha256(convert_to(${org}::uuid::text||':'||${contact.email},'UTF8'))`;
  }
  await q`insert into sendock.consent_history(organization_id,contact_id,topic_id,status,source,evidence)
    values(${org},${id},${topicId ?? null},${status},${source},${evidence})`;
  // Supersede older confirmations in this scope. Global opt-out revokes all confirmations.
  await q`delete
    from sendock.contact_tokens
    where organization_id=${org} and contact_id=${id}
    and expires_at is not null and (${!topicId && status === "unsubscribed"} or topic_id is not distinct from ${topicId ?? null}::uuid)`;
  if (status !== "pending") return { id };
  if (!url) throw new SendockError("state_conflict", "Configure a public confirmation URL first.");
  const token = randomBytes(32).toString("base64url");
  await q`insert into sendock.contact_tokens(digest,organization_id,contact_id,topic_id,expires_at)
    values(${digest(token)},${org},${id},${topicId ?? null},now()+interval '48 hours')`;
  return { id, confirmationUrl: `${url}/${token}` };
}
const tables = {
  audience: sql`sendock.audiences`,
  segment: sql`sendock.segments`,
  topic: sql`sendock.topics`,
};

async function change(
  tx: NodePgDatabase,
  org: string,
  input: MarketingChange,
  host?: HostHooks,
  url?: string,
): Promise<MarketingResult> {
  await lock(tx, org);
  if (!input.requestId) return applyChange(tx, org, input, host, url);
  const q = hostQuery(tx);
  // JSONB normalizes object key order. Never retain a command, contact profile or raw token.
  const { hash } = required(
    (
      await q<{
        hash: Buffer;
      }>`select sha256(convert_to(${org}::uuid::text||':'||${JSON.stringify(input)}::jsonb::text,'UTF8')) as hash`
    )[0],
  );
  const [receipt] = await q<{ id: string | null; matches: boolean }>`
    select result_id as id,command_hash=${hash} as matches from sendock.contact_receipts
    where organization_id=${org} and request_id=${input.requestId}`;
  if (receipt) {
    if (!receipt.matches) throw new SendockError("idempotency_conflict");
    return receipt.id ? { id: receipt.id } : {};
  }
  const result = await applyChange(tx, org, input, host, url);
  await q`insert into sendock.contact_receipts(organization_id,request_id,command_hash,result_id)
    values(${org},${input.requestId},${hash},${result.id ?? null})`;
  return result;
}

async function applyChange(
  tx: NodePgDatabase,
  org: string,
  input: MarketingChange,
  host?: HostHooks,
  url?: string,
): Promise<MarketingResult> {
  const q = hostQuery(tx);
  switch (input.action) {
    case "upsert":
      return upsert(tx, org, input.contacts, host);
    case "consent":
      return consent(tx, org, input, url);
    case "settings": {
      const { enabled, sender, monthlyLimit, reservation } = input;
      await q`insert into sendock.marketing_settings as s
        (organization_id,enabled,sender,monthly_limit,reservation,generation)
        values(${org},${enabled},${sender},${monthlyLimit},${reservation},1)
        on conflict(organization_id) do update set enabled=excluded.enabled,sender=excluded.sender,
          monthly_limit=excluded.monthly_limit,reservation=excluded.reservation,generation=s.generation+1`;
      return {};
    }
    case "delete": {
      const deleted =
        await q`delete from sendock.contacts where organization_id=${org} and id=any(${input.ids}::uuid[]) returning id`;
      return { count: deleted.length };
    }
    case "membership": {
      const { audienceId, ids } = input;
      required(
        (
          await q`select id from sendock.audiences where organization_id=${org} and id=${audienceId}`
        )[0],
      );
      const matched =
        await q`select id from sendock.contacts where organization_id=${org} and id=any(${ids}::uuid[])`;
      if (matched.length !== new Set(ids.map((id) => id.toLowerCase())).size)
        throw new SendockError("not_found");
      if (input.member)
        await q`insert into sendock.audience_members(organization_id,audience_id,contact_id) select ${org},${audienceId},unnest(${ids}::uuid[])
          on conflict do nothing`;
      else
        await q`delete
          from sendock.audience_members
          where organization_id=${org} and audience_id=${audienceId} and contact_id=any(${ids}::uuid[])`;
      return { count: matched.length };
    }
    case "remove":
      return required(
        (
          await tx.execute<{ id: string }>(
            sql`delete from ${tables[input.kind]} where organization_id=${org} and id=${input.id} returning id`,
          )
        ).rows[0],
      );
    default: {
      const table = tables[input.action];
      const filter =
        input.action === "segment" ? sql`${JSON.stringify(input.filter)}::jsonb` : undefined;
      const statement = input.id
        ? sql`update ${table} set name=${input.name} ${filter ? sql`,filter=${filter}` : sql``}
          where organization_id=${org} and id=${input.id} returning id`
        : sql`insert into ${table}(organization_id,name ${filter ? sql`,filter` : sql``})
          values(${org},${input.name} ${filter ? sql`,${filter}` : sql``}) returning id`;
      return required((await tx.execute<{ id: string }>(statement)).rows[0]);
    }
  }
}

async function publicAction(
  tx: NodePgDatabase,
  token: string,
  action: Parameters<ContactStore["public"]>[1],
  selected: string[],
): Promise<MarketingResult> {
  const q = hostQuery(tx);
  const hash = digest(token);
  const { org } = required(
    (
      await q<{
        org: string;
      }>`select organization_id as org from sendock.contact_tokens where digest=${hash}`
    )[0],
  );
  if (action !== "view") await lock(tx, org);
  // Re-read under the organization lock: a concurrent confirmation or revocation wins.
  const { id, topic, confirmation } = required(
    (
      await q<{
        id: string;
        topic: string | null;
        confirmation: boolean;
      }>`select contact_id as id,topic_id as topic,expires_at is not null as confirmation
        from sendock.contact_tokens
        where digest=${hash} and organization_id=${org} and (expires_at is null or expires_at>clock_timestamp())`
    )[0],
  );
  if (action === "view") return confirmation ? { id } : { topics: await topics(tx, org, id) };
  if (confirmation !== (action === "confirm")) throw new SendockError("not_found");
  if (
    action === "unsubscribe" &&
    (
      await q`select id from sendock.contacts where organization_id=${org} and id=${id} and status='unsubscribed'`
    ).length
  )
    return {};
  const event = { action: "consent", id, source: "recipient", evidence: action } as const;
  if (action === "confirm" || action === "unsubscribe") {
    await consent(tx, org, {
      ...event,
      status: action === "confirm" ? "subscribed" : "unsubscribed",
      topicId: topic ?? undefined,
    });
  } else {
    const checked = [...new Set(selected.map((v) => v.toLowerCase()))];
    const matched = await q`select id from sendock.topics
      where organization_id=${org} and id=any(${checked}::uuid[])`;
    if (matched.length !== checked.length) throw new SendockError("invalid_request");
    // Replace the selection in one batch, recording changes only. An unchecked pending
    // invitation is a rejection; never infer global permission from a topic selection.
    await q`with changes as (
      insert into sendock.topic_preferences as p(organization_id,contact_id,topic_id,status)
      select ${org},${id},t.id,case when t.id=any(${checked}::uuid[]) then 'subscribed'
        else 'unsubscribed' end::sendock.consent_status
      from sendock.topics t left join sendock.topic_preferences old
        on old.organization_id=t.organization_id and old.contact_id=${id} and old.topic_id=t.id
      where t.organization_id=${org} and (t.id=any(${checked}::uuid[]) or old.status is not null)
      on conflict(organization_id,contact_id,topic_id) do update set status=excluded.status
        where p.status<>excluded.status returning topic_id,status
    ), history as (
      insert into sendock.consent_history(organization_id,contact_id,topic_id,status,source,evidence)
      select ${org},${id},topic_id,status,${event.source},${event.evidence} from changes
    ) update sendock.contacts set generation=generation+1
      where organization_id=${org} and id=${id} and exists(select from changes)`;
    // A saved selection also cancels pending topic invitations left unchecked.
    await q`delete from sendock.contact_tokens where organization_id=${org} and contact_id=${id} and topic_id is not null`;
  }
  return {};
}

export function contactsStore(db: NodePgDatabase, host?: HostHooks, url?: string): ContactStore {
  return {
    query: (org, input) =>
      db.transaction((tx) => query(tx, org, input, host, url), {
        isolationLevel: "repeatable read",
      }),
    change: (org, input) => db.transaction((tx) => change(tx, org, input, host, url)),
    public: (token, action, selected) =>
      db.transaction((tx) => publicAction(tx, token, action, selected)),
  };
}
