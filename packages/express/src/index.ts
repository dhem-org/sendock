import type { ErrorCode, ListInput } from "@sendock/contracts";
import { type Sendock, SendockError } from "@sendock/core";
import { Router, json, type Request, type ErrorRequestHandler } from "express";

const codes: Record<ErrorCode, number> = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  idempotency_conflict: 409,
  domain_conflict: 409,
  state_conflict: 409,
  payload_too_large: 413,
  internal_error: 500,
};
function context(req: Request) {
  return { token: /^Bearer ([^\s,]+)$/i.exec(req.get("Authorization") ?? "")?.[1] ?? "" };
}

export function expressAdapter({
  emails,
  domains,
  apiKeys,
  suppressions,
  report,
}: Sendock): Router {
  const router = Router();
  const body = json({ limit: "256kb", inflate: false });
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.post("/emails", body, async (req, res) => {
    const result = await emails.send(req.body, {
      ...context(req),
      key: req.get("Idempotency-Key"),
    });
    res.status(202).json(result);
  });
  router.get("/emails/:id", async (req, res) => {
    res.json(await emails.get(req.params.id, context(req)));
  });

  router.get("/emails/:id/events", async (req, res) => {
    res.json(await emails.events(req.params.id, req.query as ListInput, context(req)));
  });
  router.get("/suppressions", async (req, res) => {
    res.json(await suppressions.list(req.query as ListInput, context(req)));
  });
  router.post("/suppressions", body, async (req, res) => {
    res.status(201).json(await suppressions.add(req.body, context(req)));
  });
  router.delete("/suppressions/:id", async (req, res) => {
    await suppressions.remove(req.params.id, context(req));
    res.sendStatus(204);
  });
  router.post("/domains/:id/provision", async (req, res) => {
    res.json(await domains.provision(req.params.id, context(req)));
  });
  router.post("/domains", body, async (req, res) => {
    res.status(201).json(await domains.register(req.body, context(req)));
  });
  router.get("/domains", async (req, res) => {
    res.json(await domains.list(req.query as ListInput, context(req)));
  });
  router.get("/domains/:id", async (req, res) => {
    res.json(await domains.get(req.params.id, context(req)));
  });
  router.patch("/domains/:id", body, async (req, res) => {
    res.json(await domains.update(req.params.id, req.body, context(req)));
  });
  router.post("/domains/:id/verify", async (req, res) => {
    res.json(await domains.verify(req.params.id, context(req)));
  });
  router.delete("/domains/:id", async (req, res) => {
    await domains.delete(req.params.id, context(req));
    res.sendStatus(204);
  });

  router.post("/api-keys", body, async (req, res) => {
    res.status(201).json(await apiKeys.create(req.body, context(req)));
  });
  router.get("/api-keys", async (req, res) => {
    res.json(await apiKeys.list(req.query as ListInput, context(req)));
  });
  router.get("/api-keys/:id", async (req, res) => {
    res.json(await apiKeys.get(req.params.id, context(req)));
  });
  router.patch("/api-keys/:id", body, async (req, res) => {
    res.json(await apiKeys.rename(req.params.id, req.body, context(req)));
  });
  router.post("/api-keys/:id/rotate", async (req, res) => {
    res.json(await apiKeys.rotate(req.params.id, context(req)));
  });
  router.delete("/api-keys/:id", async (req, res) => {
    await apiKeys.revoke(req.params.id, context(req));
    res.sendStatus(204);
  });

  const handle: ErrorRequestHandler = (error, _req, res, _next) => {
    let code: ErrorCode = "internal_error";
    if (error instanceof SendockError) code = error.code;
    else if (error?.type === "entity.too.large") code = "payload_too_large";
    else if (error?.status >= 400 && error.status < 500) code = "invalid_request";
    if (code === "internal_error") report("request_error");
    res
      .status(codes[code])
      .json({ error: { code, message: error instanceof SendockError ? error.hint : undefined } });
  };
  router.use(handle);
  return router;
}
