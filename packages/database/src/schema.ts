import {
  type Domain,
  type Suppression,
  type DeliveryReason,
  recipientStates,
} from "@sendock/contracts";
import type { Permission } from "@sendock/core";
import { boolean, bigint, integer, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

const s = pgSchema("sendock");
const time = (name: string) => timestamp(name, { withTimezone: true });
const org = () => uuid("organization_id").notNull();
const recipientId = () => uuid("recipient_id").notNull();
const status = s.enum("recipient_status", recipientStates);
export const organizations = s.table("organizations", {
  id: uuid().defaultRandom().primaryKey(),
  name: text().notNull(),
});
export const keys = s.table("api_keys", {
  digest: text().primaryKey(),
  organizationId: org(),
  permissions: text().array().$type<Permission[]>().notNull(),
  revokedAt: time("revoked_at"),
  id: uuid().defaultRandom().notNull(),
  name: text().notNull().default("Legacy key"),
  prefix: text(),
  createdAt: time("created_at").defaultNow().notNull(),
  expiresAt: time("expires_at"),
  lastUsedAt: time("last_used_at"),
  domainId: uuid("domain_id"),
});
export const domains = s.table("domains", {
  id: uuid().defaultRandom().primaryKey(),
  name: text().notNull(),
  challenge: text().notNull(),
  state: text().$type<Domain["state"]>().default("enabled").notNull(),
  createdAt: time("created_at").defaultNow().notNull(),
  deletedAt: time("deleted_at"),
  providerPolicy: text("provider_policy"),
  providerReady: boolean("provider_ready"),
  revision: integer().default(0).notNull(),
  generation: integer().default(0).notNull(),
  organizationId: org(),
  verifiedAt: time("verified_at"),
});
export const emails = s.table("emails", {
  id: uuid().defaultRandom().primaryKey(),
  organizationId: org(),
  domainId: uuid("domain_id"),
  domainGeneration: integer("domain_generation").default(0).notNull(),
  from: text("sender").notNull(),
  subject: text().notNull(),
  text: text("body_text"),
  html: text("body_html"),
  createdAt: time("created_at").defaultNow().notNull(),
});
export const requests = s.table("idempotency", {
  organizationId: org(),
  key: text().notNull(),
  hash: text("request_hash").notNull(),
  emailId: uuid("email_id").notNull(),
});
export const recipients = s.table("recipients", {
  id: uuid().defaultRandom().primaryKey(),
  emailId: uuid("email_id").notNull(),
  position: integer().notNull(),
  address: text().notNull(),
  status: status().default("accepted").notNull(),
  correlationId: uuid("correlation_id"),
  messageId: text("message_id"),
  updatedAt: time("updated_at").defaultNow().notNull(),
  reason: text().$type<DeliveryReason>(),
  attempts: integer().default(0).notNull(),
});
export const events = s.table("events", {
  id: bigint({ mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  createdAt: time("created_at").defaultNow().notNull(),
  recipientId: recipientId(),
  status: status().notNull(),
  attempt: integer().notNull(),
  messageId: text("message_id"),
  publicId: uuid("public_id").defaultRandom().notNull(),
  providerEventId: text("provider_event_id"),
  reason: text().$type<DeliveryReason>(),
  occurredAt: time("occurred_at"),
});
export const suppressions = s.table("suppressions", {
  id: uuid().defaultRandom().primaryKey(),
  organizationId: org(),
  address: text().notNull(),
  reason: text().$type<Suppression["reason"]>().notNull(),
  recipientId: uuid("recipient_id"),
  createdAt: time("created_at").defaultNow().notNull(),
  createdByKeyId: uuid("created_by_key_id"),
  removedAt: time("removed_at"),
  removedByKeyId: uuid("removed_by_key_id"),
});
export const outbox = s.table("outbox", {
  recipientId: recipientId().primaryKey(),
  runAt: time("run_at").defaultNow().notNull(),
  relayAt: time("relay_at").defaultNow().notNull(),
});
