import {
  acceptInvitation,
  type DashboardSession,
  dashboardSession,
  invitation,
  type ListInput,
  memberRole,
  newOrganization,
  onboarding,
  resourceId,
  team,
  testEmail,
} from "@sendock/contracts";
import { createSendock, dashboardAuth, type Sendock, SendockError } from "@sendock/core";
import { apiErrors } from "@sendock/express";
import { json, type Request, type Response, Router } from "express";
import { z } from "zod";
import type { Identity, teams } from "./teams.js";

export { type Identity, type TeamHooks, teams } from "./teams.js";

export type DashboardOptions = {
  uiOrigin: string;
  hostedBilling?: (input: {
    method: "GET" | "POST";
    organizationId: string;
    user: DashboardSession["user"];
    fresh: boolean;
    body: unknown;
  }) => Promise<unknown>;
  authenticate: (request: Request) => Promise<Identity | null>;
  teams: ReturnType<typeof teams>;
  provider: DashboardSession["provider"];
  mail: (email: string, subject: string, text: string) => Promise<void>;
  http: Omit<Parameters<typeof createSendock>[0], "auth" | "queue" | "provider">;
};

const proof = z.object({
  issuer: z.string().min(1).max(1024),
  subject: z.string().min(1).max(512),
  email: z.email().max(254),
  name: z.string().max(512),
  fresh: z.boolean(),
});

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new SendockError("invalid_request");
  return result.data;
}

// Mount before body parsers; the host must authenticate the actual request and attest a verified email.
export function dashboardAdapter(options: DashboardOptions): Router {
  const { teams, uiOrigin, http } = options;
  const router = Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      req.get("X-Sendock-Dashboard") !== "1" ||
      (req.method !== "GET" && req.get("Origin") !== uiOrigin)
    )
      throw new SendockError("forbidden");
    next();
  });
  router.use(json({ limit: "256kb", inflate: false }));
  router.use(async (req, res, next) => {
    const result = proof.safeParse(await options.authenticate(req));
    if (!result.success) throw new SendockError("unauthorized");
    res.locals.actor = { user: await teams.user(result.data), fresh: result.data.fresh };
    next();
  });
  const actor = (res: Response): { user: DashboardSession["user"]; fresh: boolean } =>
    res.locals.actor;
  router.get("/session", async (_, res) => {
    const { user } = actor(res);
    const organizations = await teams.list(user.id);
    if (http.authorize)
      for (const org of organizations) {
        const effective: typeof org.permissions = [];
        for (const permission of org.permissions)
          if (
            await http.authorize(
              { organizationId: org.id, permissions: org.permissions },
              permission,
            )
          )
            effective.push(permission);
        org.permissions = effective;
      }
    res.json(
      dashboardSession.parse({
        user,
        organizations,
        provider: options.provider,
        allowCreate: teams.allowCreate,
      }),
    );
  });
  router.post("/organizations", async (req, res) => {
    res
      .status(201)
      .json(await teams.create(actor(res).user.id, parse(newOrganization, req.body).name));
  });
  router.post("/invitations/accept", async (req, res) => {
    res.json(await teams.accept(actor(res).user, parse(acceptInvitation, req.body).token));
  });
  const scoped = Router({ mergeParams: true });
  router.use("/organizations/:orgId", scoped);
  scoped.use((req, res, next) => {
    const org = parse(resourceId, req.params.orgId);
    const { user } = actor(res);
    // Only the authenticated, request-local reference reaches core. Never forward an
    // Authorization header to the key verifier or share this instance between requests.
    const auth = dashboardAuth(
      async (id) => (id === user.id ? user : null),
      (subject) => teams.grant(subject.id, org),
    );
    res.locals.scope = {
      org,
      uid: user.id,
      ctx: { token: user.id },
      api: createSendock({ ...http, auth }),
    };
    next();
  });
  const scope = (
    res: Response,
  ): { org: string; uid: string; ctx: { token: string }; api: Sendock } => res.locals.scope;
  const billing = options.hostedBilling;
  if (billing) {
    const handle = async (req: Request, res: Response) => {
      const { org, uid } = scope(res);
      const { user, fresh } = actor(res);
      const grant = await teams.grant(uid, org);
      if (!grant) throw new SendockError("not_found");
      if (grant.role !== "owner") throw new SendockError("forbidden");
      const method = req.method === "POST" ? "POST" : "GET";
      res.json(
        await billing({
          method,
          organizationId: org,
          user,
          fresh,
          body: method === "POST" ? req.body : undefined,
        }),
      );
    };
    scoped.get("/billing", handle);
    scoped.post("/billing", handle);
  }
  scoped.get("/members", async (_, res) => {
    const { uid, org } = scope(res);
    res.json(team.parse(await teams.members(uid, org)));
  });
  scoped.post("/invitations", async (req, res) => {
    const { uid, org } = scope(res);
    const { email, role } = parse(invitation, req.body);
    const invite = await teams.invite(uid, org, email, role);
    try {
      await options.mail(
        invite.email,
        "Join a team on Sendock",
        `You have been invited to join a Sendock organization. Sign in with this email address to accept:\n\n${uiOrigin}/join#${encodeURIComponent(invite.token)}\n\nIf you weren’t expecting this, ignore this message.`,
      );
    } catch {
      throw new SendockError(
        "internal_error",
        "Invitation saved, but mail failed. Cancel it before trying again.",
      );
    }
    res.sendStatus(204);
  });
  scoped.delete("/invitations/:id", async (req, res) => {
    const { uid, org } = scope(res);
    await teams.cancel(uid, org, parse(resourceId, req.params.id));
    res.sendStatus(204);
  });
  scoped
    .route("/members/:id")
    .patch(async (req, res) => {
      const { uid, org } = scope(res);
      await teams.change(
        uid,
        org,
        parse(resourceId, req.params.id),
        parse(memberRole, req.body).role,
      );
      res.sendStatus(204);
    })
    .delete(async (req, res) => {
      const { uid, org } = scope(res);
      await teams.change(uid, org, parse(resourceId, req.params.id), null);
      res.sendStatus(204);
    });
  scoped.post("/members/:id/transfer", async (req, res) => {
    const { uid, org } = scope(res);
    await teams.transfer(uid, org, parse(resourceId, req.params.id), actor(res).fresh);
    res.sendStatus(204);
  });
  scoped.post("/progress", async (req, res) => {
    const { uid, org } = scope(res);
    await teams.progress(uid, org, parse(onboarding, req.body));
    res.sendStatus(204);
  });
  scoped.post("/domains", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(201).json(await api.domains.register(req.body, ctx));
  });
  scoped.get("/domains", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.domains.list(req.query as ListInput, ctx));
  });
  scoped.get("/domains/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.domains.get(req.params.id, ctx));
  });
  for (const action of ["verify", "provision"] as const)
    scoped.post(`/domains/:id/${action}`, async (req, res) => {
      const { api, ctx } = scope(res);
      res.json(await api.domains[action](req.params.id, ctx));
    });
  scoped.patch("/domains/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.domains.update(req.params.id, req.body, ctx));
  });
  scoped.delete("/domains/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    await api.domains.delete(req.params.id, ctx);
    res.sendStatus(204);
  });
  scoped.get("/api-keys", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.apiKeys.list(req.query as ListInput, ctx));
  });
  scoped.post("/api-keys", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(201).json(await api.apiKeys.create(req.body, ctx));
  });
  scoped.patch("/api-keys/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.apiKeys.rename(req.params.id, req.body, ctx));
  });
  scoped.post("/api-keys/:id/rotate", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.apiKeys.rotate(req.params.id, ctx));
  });
  scoped.post("/api-keys/:id/expire", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.apiKeys.expire(req.params.id, req.body, ctx));
  });
  scoped.delete("/api-keys/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    await api.apiKeys.revoke(req.params.id, ctx);
    res.sendStatus(204);
  });
  scoped.get("/webhooks", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.list(req.query as ListInput, ctx));
  });
  scoped.post("/webhooks", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(201).json(await api.webhooks.create(req.body, ctx));
  });
  scoped.patch("/webhooks/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.update(req.params.id, req.body, ctx));
  });
  scoped.delete("/webhooks/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    await api.webhooks.delete(req.params.id, ctx);
    res.sendStatus(204);
  });
  scoped.post("/webhooks/:id/rotate", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.rotate(req.params.id, ctx));
  });
  scoped.post("/webhooks/:id/test", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(202).json(await api.webhooks.test(req.params.id, ctx));
  });
  scoped.get("/webhooks/:id/deliveries", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.deliveries(req.params.id, req.query as ListInput, ctx));
  });
  scoped.get("/webhook-deliveries/:id/attempts", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.attempts(req.params.id, req.query as ListInput, ctx));
  });
  scoped.get("/webhook-deliveries/:id/payload", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.payload(req.params.id, ctx));
  });
  scoped.post("/webhook-deliveries/:id/replay", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(202).json(await api.webhooks.replay(req.params.id, ctx));
  });
  scoped.get("/webhook-deliveries/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.webhooks.delivery(req.params.id, ctx));
  });
  scoped.get("/suppressions", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.suppressions.list(req.query as ListInput, ctx));
  });
  scoped.post("/suppressions", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(201).json(await api.suppressions.add(req.body, ctx));
  });
  scoped.delete("/suppressions/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    await api.suppressions.remove(req.params.id, ctx);
    res.sendStatus(204);
  });
  scoped.post("/marketing/query", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.marketing.query(req.body, ctx));
  });
  scoped.post("/marketing/change", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.marketing.change(req.body, ctx));
  });
  scoped.get("/usage", async (req, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.usage.list(req.query, ctx));
  });
  scoped.get("/usage/summary", async (_, res) => {
    const { api, ctx } = scope(res);
    res.status(200).json(await api.usage.summary(ctx));
  });
  scoped.get("/emails", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.emails.list(req.query, ctx));
  });
  scoped.post("/emails", async (req, res) => {
    const { uid, org, api, ctx } = scope(res);
    const accepted = await api.emails.send(parse(testEmail, req.body), {
      ...ctx,
      key: req.get("Idempotency-Key"),
    });
    // Progress is ancillary: never turn a committed send into a retryable error.
    try {
      await teams.progress(uid, org, { lastEmailId: accepted.id });
    } catch {
      api.report("request_error");
    }
    res.status(202).json(accepted);
  });
  scoped.get("/emails/:id", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.emails.get(req.params.id, ctx));
  });
  scoped.get("/emails/:id/events", async (req, res) => {
    const { api, ctx } = scope(res);
    res.json(await api.emails.events(req.params.id, req.query as ListInput, ctx));
  });
  router.use(() => {
    throw new SendockError("not_found");
  });
  router.use(apiErrors(createSendock(http).report));
  return router;
}
