import { recipientStates } from "@sendock/contracts";
import type { Permission } from "@sendock/core";
import { bigint, integer, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
});
export const domains = s.table("domains", {
  name: text().primaryKey(),
  organizationId: org(),
  verifiedAt: time("verified_at"),
});
export const emails = s.table("emails", {
  id: uuid().defaultRandom().primaryKey(),
  organizationId: org(),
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
  attempts: integer().default(0).notNull(),
});
export const events = s.table("events", {
  id: bigint({ mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  createdAt: time("created_at").defaultNow().notNull(),
  recipientId: recipientId(),
  status: status().notNull(),
  attempt: integer().notNull(),
});
export const outbox = s.table("outbox", {
  recipientId: recipientId().primaryKey(),
  runAt: time("run_at").defaultNow().notNull(),
  relayAt: time("relay_at").defaultNow().notNull(),
});
