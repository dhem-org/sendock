import { fileURLToPath } from "node:url";
import { dashboardConfig } from "@sendock/contracts";
import { dashboardAdapter, teams, type DashboardOptions } from "@sendock/dashboard-api";
import type { apiRuntime } from "@sendock/runtime";
import express, { type Express } from "express";
import { createTransport } from "nodemailer";
import { z } from "zod";

function setting<T>(key: string, schema: z.ZodType<T>): T {
  const result = schema.safeParse(process.env[key] || undefined);
  if (!result.success) throw new Error(`Invalid dashboard setting: ${key}`);
  return result.data;
}
const text = z.string().trim().min(1);
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");
const origin = z.url().refine((v) => {
  const url = new URL(v);
  return (
    url.origin === v &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  );
});
function accountMail(): DashboardOptions["mail"] {
  const host = setting("SENDOCK_AUTH_SMTP_HOST", text);
  const port = setting("SENDOCK_AUTH_SMTP_PORT", z.coerce.number().int().min(1).max(65535));
  const user = setting("SENDOCK_AUTH_SMTP_USER", text.optional());
  const from = setting("SENDOCK_AUTH_FROM", z.email());
  const local =
    process.env.NODE_ENV === "development" && ["mailpit", "127.0.0.1", "localhost"].includes(host);
  const smtp = createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: !local,
    connectionTimeout: 10000,
    socketTimeout: 20000,
    ...(user
      ? { auth: { user, pass: setting("SENDOCK_AUTH_SMTP_PASSWORD", z.string().min(1)) } }
      : {}),
  });
  return async (to, subject, body) => {
    try {
      await smtp.sendMail({ from, to, subject, text: body });
    } catch {
      throw new Error("Account mail unavailable");
    }
  };
}

export async function mountDashboard(
  app: Express,
  runtime: Awaited<ReturnType<typeof apiRuntime>>,
) {
  const proxies = setting("SENDOCK_TRUSTED_PROXIES", text.optional());
  if (proxies) {
    const ips = z
      .array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]))
      .safeParse(proxies.split(",").map((v) => v.trim()));
    if (!ips.success) throw new Error("Invalid dashboard proxy allowlist");
    app.set("trust proxy", ips.data);
  }
  const apiBase = setting("SENDOCK_API_ORIGIN", origin);
  const uiOrigin = setting("SENDOCK_UI_ORIGIN", origin.default(apiBase));
  const allowCreate = setting("SENDOCK_ALLOW_ORG_CREATION", flag);
  const mode = setting("SENDOCK_DASHBOARD", z.enum(["standalone", "logto"]));
  const githubId = setting("SENDOCK_GITHUB_ID", text.optional());
  const parsed = dashboardConfig.safeParse({
    apiBase,
    auth:
      mode === "standalone"
        ? {
            mode,
            github: !!githubId,
            registration: process.env.SENDOCK_REGISTRATION || "invite",
          }
        : {
            mode,
            endpoint: setting("LOGTO_ENDPOINT", origin),
            appId: setting("LOGTO_APP_ID", text),
            resource: setting("LOGTO_RESOURCE", text.default("https://api.dhem.io")),
            scopes: setting("LOGTO_SCOPES", text).split(/\s+/),
          },
  });
  if (!parsed.success) throw new Error("Invalid public dashboard configuration");
  const { auth } = parsed.data;
  const mail = accountMail();
  const members = teams(runtime.pool, allowCreate);
  app.use(["/api/auth", "/api/dashboard"], (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).vary("Origin");
    if (req.get("Origin") === uiOrigin) {
      res.set({
        "Access-Control-Allow-Origin": uiOrigin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Headers":
          "Authorization, Content-Type, X-Sendock-Invitation, X-Sendock-Profile, X-Sendock-Dashboard, Idempotency-Key",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE",
      });
      if (req.method === "OPTIONS") {
        res.sendStatus(204);
        return;
      }
    }
    next();
  });
  let authenticate: DashboardOptions["authenticate"];
  if (auth.mode === "standalone") {
    const { standalone } = await import("@sendock/dashboard-auth");
    const service = standalone({
      pool: runtime.pool,
      apiOrigin: apiBase,
      uiOrigin,
      mail,
      secret: setting("SENDOCK_AUTH_SECRET", z.string().min(32)),
      registration: auth.registration,
      canRegister: (email, token) =>
        members.canRegister(email, token, auth.registration === "closed"),
      ...(githubId
        ? { github: { clientId: githubId, clientSecret: setting("SENDOCK_GITHUB_SECRET", text) } }
        : {}),
    });
    app.all("/api/auth/*splat", service.handler);
    authenticate = service.authenticate;
  } else if (auth.mode === "logto") {
    const { logto } = await import("./logto.js");
    authenticate = logto(auth);
  } else throw new Error("Use dashboardAdapter for host identity");
  const kind = runtime.http.providerDomains ? "ses" : "smtp";
  const mailpit =
    kind === "smtp" && process.env.NODE_ENV === "development" && setting("SENDOCK_MAILPIT", flag);
  app.use(
    "/api/dashboard",
    dashboardAdapter({
      uiOrigin,
      mail,
      teams: members,
      provider: { kind, mailpit },
      http: runtime.http,
      authenticate,
    }),
  );
  app.get("/config.json", (_, res) => res.set("Cache-Control", "no-store").json(parsed.data));
  if (setting("SENDOCK_STATIC", z.enum(["true", "false"]).default("true")) === "false") return;
  const root = fileURLToPath(new URL("../../dashboard/dist/", import.meta.url));
  app.use((_req, res, next) => {
    res.set({
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": `default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${apiBase} ${auth.mode === "logto" ? auth.endpoint : ""}`,
    });
    next();
  });
  app.use(express.static(root));
  app.get("/{*splat}", (req, res, next) => {
    if (/^\/(?:api|v1|assets)(?:\/|$)/.test(req.path) || !req.accepts("html")) return next();
    res.sendFile("index.html", { root });
  });
}
