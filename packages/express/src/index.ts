import type { ErrorCode } from "@sendock/contracts";
import { type Sendock, SendockError } from "@sendock/core";
import { Router, json, type Request, type ErrorRequestHandler } from "express";

const codes: Record<ErrorCode, number> = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  idempotency_conflict: 409,
  payload_too_large: 413,
  internal_error: 500,
};
function bearer(req: Request) {
  return /^Bearer ([^\s,]+)$/i.exec(req.get("Authorization") ?? "")?.[1] ?? "";
}

export function expressAdapter(sendock: Sendock): Router {
  const router = Router();
  router.post("/emails", json({ limit: "256kb", inflate: false }), async (req, res) => {
    const result = await sendock.emails.send(req.body, {
      token: bearer(req),
      key: req.get("Idempotency-Key"),
    });
    res.status(202).json(result);
  });
  router.get("/emails/:id", async (req, res) => {
    const email = await sendock.emails.get(req.params.id, { token: bearer(req) });
    res.set("Cache-Control", "no-store").json(email);
  });
  const handle: ErrorRequestHandler = (error, _req, res, _next) => {
    let code: ErrorCode = "internal_error";
    if (error instanceof SendockError) code = error.code;
    else if (error?.type === "entity.too.large") code = "payload_too_large";
    else if (error?.status >= 400 && error.status < 500) code = "invalid_request";
    if (code === "internal_error") sendock.report("request_error");
    res.status(codes[code]).json({ error: { code } });
  };
  router.use(handle);
  return router;
}
