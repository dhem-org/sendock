import {
  type Webhook,
  type WebhookDelivery,
  type WebhookAttempt,
  type SendingPolicy,
  type Domain,
  type Suppression,
  type DeliveryReason,
  recipientStates,
} from "@sendock/contracts";
import type { Permission } from "@sendock/core";
import {
  jsonb,
  date,
  boolean,
  bigint,
  integer,
  pgSchema,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const s = pgSchema("sendock");
const time = (name: string) => timestamp(name, { withTimezone: true });
const classification = () =>
  text("classification").$type<"transactional" | "marketing">().notNull().default("transactional");
const org = () => uuid("organization_id").notNull();
const recipientId = () => uuid("recipient_id").notNull();
const status = s.enum("recipient_status", recipientStates);
export const organizations = s.table("organizations", {
  id: uuid().defaultRandom().primaryKey(),
  name: text().notNull(),
  policy: jsonb("sending_policy")
    .$type<SendingPolicy>()
    .notNull()
    .default({ mode: "production", allow: [] }),
  suspended: boolean().notNull().default(false),
  sendingGeneration: integer("sending_generation").notNull().default(0),
});
export const policyAudit = s.table("policy_audit", {
  id: bigint({ mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  organizationId: org(),
  createdAt: time("created_at").notNull().defaultNow(),
  actor: text().notNull(),
  action: text().notNull(),
  details: jsonb().notNull(),
});
export const buckets = s.table("request_buckets", {
  organizationId: org(),
  scope: text().notNull(),
  availableAt: time("available_at").notNull(),
});
const usageColumns = () => ({
  organizationId: org(),
  day: date().notNull(),
  category: text().notNull(),
});
export const ledger = s.table("usage_ledger", {
  ...usageColumns(),
  recipientId: recipientId(),
  eventId: bigint("event_id", { mode: "bigint" }).notNull(),
});
export const daily = s.table("usage_daily", {
  ...usageColumns(),
  amount: bigint({ mode: "number" }).notNull(),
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
  classification: classification(),
  topicId: uuid("topic_id"),
  marketingGeneration: integer("marketing_generation"),
  id: uuid().defaultRandom().primaryKey(),
  organizationId: org(),
  domainId: uuid("domain_id"),
  sendingGeneration: integer("sending_generation").notNull().default(0),
  domainGeneration: integer("domain_generation").default(0).notNull(),
  from: text("sender").notNull(),
  subject: text().notNull(),
  contentExpired: boolean("content_expired").notNull().default(false),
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
  contactId: uuid("contact_id"),
  consentGeneration: integer("consent_generation"),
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
  createdAt: time("created_at").defaultNow(),
  recipientId: recipientId(),
  status: status().notNull(),
  attempt: integer().notNull(),
  messageId: text("message_id"),
  publicId: uuid("public_id").defaultRandom(),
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
export const webhooks = s.table("webhooks", {
  id: uuid().primaryKey(),
  organizationId: org(),
  url: text().notNull(),
  events: text().array().$type<Webhook["events"]>().notNull(),
  enabled: boolean().notNull().default(true),
  generation: integer().notNull().default(0),
  secret: text(),
  previousSecret: text("previous_secret"),
  previousUntil: time("previous_until"),
  createdAt: time("created_at").defaultNow().notNull(),
  deletedAt: time("deleted_at"),
});
export const deliveries = s.table("webhook_deliveries", {
  id: uuid().defaultRandom().primaryKey(),
  endpointId: uuid("endpoint_id").notNull(),
  generation: integer().notNull(),
  eventId: uuid("event_id").notNull(),
  type: text().$type<WebhookDelivery["type"]>().notNull(),
  payload: text().notNull(),
  status: text().$type<WebhookDelivery["status"]>().default("pending").notNull(),
  attempts: integer().default(0).notNull(),
  replays: integer().default(0).notNull(),
  cycleAttempts: integer("cycle_attempts").default(0).notNull(),
  createdAt: time("created_at").defaultNow().notNull(),
  terminalAt: time("terminal_at"),
  runAt: time("run_at").defaultNow(),
  relayAt: time("relay_at").defaultNow(),
});
export const attempts = s.table("webhook_attempts", {
  id: uuid().defaultRandom().primaryKey(),
  deliveryId: uuid("delivery_id").notNull(),
  attempt: integer().notNull(),
  startedAt: time("started_at").defaultNow().notNull(),
  finishedAt: time("finished_at"),
  httpStatus: integer("http_status"),
  error: text().$type<WebhookAttempt["error"]>(),
});
export const outbox = s.table("outbox", {
  classification: classification(),
  recipientId: recipientId().primaryKey(),
  runAt: time("run_at").defaultNow().notNull(),
  relayAt: time("relay_at").defaultNow().notNull(),
});

// Constraint and index definitions are maintained in 0005_teams.sql.
export const dashboardUsers = s.table("dashboard_users", {
  id: uuid().defaultRandom().primaryKey(),
  issuer: text().notNull(),
  subject: text().notNull(),
  email: text().notNull(),
  name: text().notNull(),
});
export const memberships = s.table("memberships", {
  organizationId: org(),
  userId: uuid("user_id").notNull(),
  role: text().notNull(),
  onboardingDismissed: boolean("onboarding_dismissed").notNull().default(false),
  lastEmailId: uuid("last_email_id"),
});
export const invitations = s.table("invitations", {
  id: uuid().defaultRandom().primaryKey(),
  organizationId: org(),
  email: text().notNull(),
  role: text().notNull(),
  tokenDigest: text("token_digest").notNull().unique(),
  invitedBy: uuid("invited_by"),
  createdAt: time("created_at").notNull().defaultNow(),
  expiresAt: time("expires_at").notNull(),
  closedAt: time("closed_at"),
});
