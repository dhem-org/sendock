import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Request, RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { getDomain } from "tldts";
import { tables } from "./schema.js";

const basePath = "/api/auth";
const freshAge = 600;
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const mailAddress = z.email().max(254);
const mutations = new Set([
  "/sign-up/email",
  "/sign-in/email",
  "/sign-out",
  "/request-password-reset",
  "/reset-password",
  "/send-verification-email",
  "/revoke-other-sessions",
  "/revoke-sessions",
]);

type Options = {
  pool: Pool;
  secret: string;
  apiOrigin: string;
  uiOrigin: string;
  registration: "closed" | "invite" | "public";
  canRegister: (email: string, token: string) => Promise<boolean>;
  mail: (email: string, subject: string, text: string) => Promise<void>;
  github?: { clientId: string; clientSecret: string };
};

function origin(value: string) {
  const url = new URL(value);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback.has(url.hostname))) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Authentication origins must be HTTPS origins (or HTTP loopback for development)",
    );
  return url;
}

export type Standalone = {
  handler: RequestHandler;
  github: boolean;
  authenticate(req: Request): Promise<{
    issuer: string;
    subject: string;
    email: string;
    name: string;
    fresh: boolean;
  } | null>;
};

export function standalone(options: Options): Standalone {
  const { pool, secret, registration, github } = options;
  const api = origin(options.apiOrigin);
  const ui = origin(options.uiOrigin);
  const site = (url: URL) => getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname;
  if (api.protocol !== ui.protocol || site(api) !== site(ui) || Buffer.byteLength(secret) < 32)
    throw new Error(
      "Same-site authentication origins and a secret of at least 32 bytes are required",
    );

  const signIn = new URL("/sign-in", ui);
  const verificationLanding = new URL(signIn);
  verificationLanding.searchParams.set("verified", "1");
  async function send(email: string, subject: string, text: string) {
    try {
      await options.mail(email, subject, text);
    } catch {
      // Delivery is not proof an address exists. Keep provider errors and links out of logs.
      console.error(JSON.stringify({ level: "error", event: "auth_mail_error" }));
    }
  }

  const auth = betterAuth({
    appName: "Sendock",
    database: drizzleAdapter(drizzle(pool), { provider: "pg", schema: tables, transaction: true }),
    baseURL: api.origin,
    basePath,
    secret,
    trustedOrigins: [ui.origin],
    telemetry: { enabled: false },
    logger: { disabled: true },
    onAPIError: { errorURL: signIn.href },
    advanced: {
      disableCSRFCheck: false,
      disableOriginCheck: false,
      trustedProxyHeaders: false,
      useSecureCookies: api.protocol === "https:",
      cookiePrefix: "sendock",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      ipAddress: { ipAddressHeaders: ["x-sendock-client-ip"] },
      // Mail delivery latency must not disclose whether the account exists.
      backgroundTasks: {
        handler: (task) => {
          void task;
        },
      },
    },
    session: {
      expiresIn: 7 * 86_400,
      disableSessionRefresh: true,
      freshAge,
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      max: 120,
      window: 60,
      customRules: {
        "/sign-in/*": { max: 10, window: 60 },
        "/sign-up/*": { max: 5, window: 300 },
        "/send-verification-email": { max: 5, window: 300 },
        "/request-password-reset": { max: 5, window: 300 },
        "/reset-password": { max: 10, window: 300 },
      },
    },
    verification: { storeIdentifier: "hashed" },
    emailAndPassword: {
      enabled: true,
      autoSignIn: false,
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 1800,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        const link = new URL("/reset-password", ui);
        link.hash = new URLSearchParams({ token }).toString();
        await send(
          user.email,
          "Reset your Sendock password",
          `Reset your password within 30 minutes:\n\n${link.href}\n\nIf you didn't ask for this, ignore this email.`,
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      expiresIn: 3600,
      async sendVerificationEmail({ user, token }) {
        const link = new URL(`${basePath}/verify-email`, api);
        link.searchParams.set("token", token);
        link.searchParams.set("callbackURL", verificationLanding.href);
        await send(
          user.email,
          "Verify your Sendock email",
          `Verify your email within one hour:\n\n${link.href}`,
        );
      },
    },
    account: { accountLinking: { enabled: false }, encryptOAuthTokens: true },
    socialProviders: github
      ? { github: { ...github, disableSignUp: registration !== "public" } }
      : {},
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") return;
        const email = mailAddress.safeParse(ctx.body.email);
        const name = z.string().trim().min(1).max(80).safeParse(ctx.body.name);
        if (!email.success || !name.success)
          throw new APIError("BAD_REQUEST", {
            message: "Provide a valid email and a name of 1–80 characters.",
          });
        if (registration !== "public") {
          const token = ctx.headers?.get("x-sendock-invitation");
          if (
            !token ||
            token.length > 256 ||
            !(await options.canRegister(email.data.toLowerCase(), token))
          )
            throw new APIError("FORBIDDEN", {
              message: "A valid invitation or setup link is required.",
            });
        }
      }),
    },
  });

  const nodeHandler = toNodeHandler(async (request) => {
    const response = await auth.handler(request);
    const path = new URL(request.url).pathname.slice(basePath.length);
    if (
      !response.ok ||
      !["/get-session", "/sign-in/email", "/sign-up/email", "/sign-in/social"].includes(path)
    )
      return response;
    // Browser authentication uses only the signed cookie. Never return session tokens to JS.
    const body = (await response.json()) as { token?: string; session?: { token?: string } } | null;
    if (body) {
      delete body.token;
      if (body.session) delete body.session.token;
    }
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(JSON.stringify(body), { status: response.status, headers });
  });

  const handler: RequestHandler = async (req, res) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const path = req.originalUrl.split("?", 1)[0]?.slice(basePath.length);
    const allowed =
      req.method === "GET"
        ? path === "/get-session" ||
          path === "/verify-email" ||
          (github && path === "/callback/github")
        : req.method === "POST" &&
          path !== undefined &&
          (mutations.has(path) || (github && path === "/sign-in/social"));
    if (!req.originalUrl.startsWith(`${basePath}/`) || !allowed) {
      res.sendStatus(404);
      return;
    }
    if (req.method === "POST") {
      const source = req.get("Origin");
      if (source !== ui.origin && source !== api.origin) {
        res.status(403).json({ code: "INVALID_ORIGIN", message: "Untrusted request origin." });
        return;
      }
      if (req.get("Transfer-Encoding") || Number(req.get("Content-Length") ?? 0) > 16_384) {
        res.status(413).json({
          code: "PAYLOAD_TOO_LARGE",
          message: "Authentication requests require a body of at most 16 KiB with Content-Length.",
        });
        return;
      }
    }
    // Better Call constructs a request URL from these headers; use configured values,
    // and overwrite the throttling header with Express's trusted client address.
    req.headers["x-sendock-client-ip"] = req.ip ?? req.socket.remoteAddress;
    req.headers["x-forwarded-proto"] = api.protocol.slice(0, -1);
    req.headers.host = api.host;
    delete req.headers[":authority"];
    try {
      await nodeHandler(req, res);
    } catch {
      console.error(JSON.stringify({ level: "error", event: "auth_request_error" }));
      if (!res.headersSent)
        res
          .status(500)
          .json({ code: "INTERNAL_ERROR", message: "Authentication service unavailable." });
      else res.end();
    }
  };

  return {
    handler,
    github: Boolean(github),
    async authenticate(req: Request) {
      const result = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
        query: { disableCookieCache: true, disableRefresh: true },
      });
      if (!result?.user.emailVerified || !result.user.email) return null;
      const age = Date.now() - result.session.createdAt.getTime();
      return {
        issuer: "sendock:standalone",
        subject: result.user.id,
        email: result.user.email,
        name: result.user.name,
        fresh: age >= 0 && age <= freshAge * 1000,
      };
    },
  };
}
