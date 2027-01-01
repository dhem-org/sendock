import {
  bigint,
  boolean,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

const schema = pgSchema("sendock");
const time = (name: string) => timestamp(name, { withTimezone: true });
const id = () => text().primaryKey();
const dates = () => ({
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

const user = schema.table("auth_users", {
  id: id(),
  name: text().notNull(),
  email: text().notNull().unique("auth_user_email"),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  ...dates(),
});
const userId = () =>
  text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });
const session = schema.table(
  "auth_sessions",
  {
    id: id(),
    token: text().notNull().unique("auth_session_token"),
    expiresAt: time("expires_at").notNull(),
    userId: userId(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...dates(),
  },
  (row) => [index("auth_session_user").on(row.userId)],
);
const account = schema.table(
  "auth_accounts",
  {
    id: id(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: userId(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    password: text(),
    scope: text(),
    ...dates(),
  },
  (row) => [
    unique("auth_account_identity").on(row.providerId, row.accountId),
    index("auth_account_user").on(row.userId),
  ],
);
const verification = schema.table(
  "auth_verifications",
  {
    id: id(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: time("expires_at").notNull(),
    ...dates(),
  },
  (row) => [
    index("auth_verification_identifier").on(row.identifier),
    index("auth_verification_expiry").on(row.expiresAt),
  ],
);
const rateLimit = schema.table(
  "auth_rate_limits",
  {
    id: id(),
    key: text().notNull().unique("auth_rate_limit_key"),
    count: integer().notNull(),
    lastRequest: bigint("last_request", { mode: "number" }).notNull(),
  },
  (row) => [index("auth_rate_limit_expiry").on(row.lastRequest)],
);

export const tables = { user, session, account, verification, rateLimit };
