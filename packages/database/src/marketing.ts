import { SendockError, type Message, type SendingPolicy } from "@sendock/core";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { marketingTarget, preferenceToken } from "./contacts.js";
import { hostQuery, type HostHooks } from "./host.js";

export function publicBase(value?: string) {
  if (value === undefined) return;
  const url = new URL(value);
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/marketing/public")
  )
    throw new Error("Configure an HTTPS marketing public endpoint without a trailing slash.");
  return url.href;
}

// Evaluate marketing reputation separately so a healthy transactional stream cannot mask abuse.
async function eligible(tx: NodePgDatabase, org: string, from: string, policy: SendingPolicy) {
  const rule = policy.marketing?.reputation;
  if (policy.marketing?.enabled === false) return;
  const q = hostQuery(tx);
  const [settings] = await q<{
    generation: number;
    monthly_limit: number | null;
    reservation: number;
  }>`
 SELECT generation,monthly_limit,reservation FROM sendock.marketing_settings
 WHERE organization_id=${org} AND enabled AND lower(sender)=lower(${from})`;
  if (!settings) return;
  if (rule) {
    const [r] = await q<{ submitted: number; complaints: number; bounces: number }>`
 SELECT coalesce(sum(amount) FILTER (WHERE category='submitted'),0)::int submitted,
 coalesce(sum(amount) FILTER (WHERE category='complained'),0)::int complaints,
 coalesce(sum(amount) FILTER (WHERE category='hardBounced'),0)::int bounces
 FROM sendock.marketing_daily WHERE organization_id=${org} AND day BETWEEN
 (now() AT TIME ZONE 'UTC')::date-${rule.days - 1}::int AND (now() AT TIME ZONE 'UTC')::date`;
    if (
      !r ||
      (r.submitted >= rule.minimum &&
        ((rule.complaintRate && r.complaints / r.submitted >= rule.complaintRate) ||
          (rule.hardBounceRate && r.bounces / r.submitted >= rule.hardBounceRate)))
    )
      return;
  }
  return settings;
}

export async function admitMarketing(
  tx: NodePgDatabase,
  org: string,
  message: Message,
  policy: SendingPolicy,
  n: number,
  hooks: HostHooks,
  url?: string,
) {
  const settings = url && (await eligible(tx, org, message.from, policy));
  const q = hostQuery(tx);
  const limits = await hooks.marketing?.(q, org);
  if (!settings || (hooks.marketing && !limits?.enabled))
    throw new SendockError(
      "forbidden",
      "Enable marketing, check sender and review sending restrictions.",
    );
  const [row] = await q<{
    used: string;
  }>`SELECT used FROM sendock.marketing_usage WHERE organization_id=${org} AND month=date_trunc('month',now() AT TIME ZONE 'UTC')::date`;
  const used = Number(row?.used ?? 0);
  const reserve = Math.max(settings.reservation, policy.marketing?.reservation ?? 0);
  const localCap = Math.min(
    settings.monthly_limit ?? Infinity,
    policy.marketing?.monthly ?? Infinity,
    (policy.monthly ?? Infinity) - reserve,
  );
  const hostCap = Math.min(
    limits?.monthlyLimit ?? Infinity,
    (limits?.sharedLimit ?? Infinity) - Math.max(reserve, limits?.reservation ?? 0),
  );
  if (n && (used + n > localCap || (limits?.periodUsed ?? used) + n > hostCap))
    throw new SendockError(
      "quota_exceeded",
      "Marketing limit reached. Reserved transactional capacity is unavailable for marketing.",
    );
  const targets = [];
  for (const address of message.to) {
    const target = await marketingTarget(tx, org, address, message.topicId ?? null);
    if (!target)
      throw new SendockError(
        "forbidden",
        "Every marketing recipient must have current consent for this subscription.",
      );
    targets.push(target);
  }
  return { generation: settings.generation, targets };
}

export async function marketingLinks(
  tx: NodePgDatabase,
  email: {
    organizationId: string;
    from: string;
    topicId: string | null;
    marketingGeneration: number | null;
  },
  recipient: { address: string; contactId: string | null; consentGeneration: number | null },
  policy: SendingPolicy,
  url?: string,
) {
  const org = email.organizationId;
  if (
    !url ||
    !recipient.contactId ||
    (await eligible(tx, org, email.from, policy))?.generation !== email.marketingGeneration
  )
    return;
  const target = await marketingTarget(tx, org, recipient.address, email.topicId);
  if (
    !target ||
    target.id !== recipient.contactId ||
    target.generation !== recipient.consentGeneration
  )
    return;
  const link = `${url}/${await preferenceToken(tx, org, target.id)}`;
  return { preferencesUrl: link, unsubscribeUrl: link };
}
