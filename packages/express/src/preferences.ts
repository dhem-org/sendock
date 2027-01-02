import { Router, raw } from "express";
import { type Sendock, SendockError } from "@sendock/core";

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
function page(content: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email preferences</title><style>body{font:1rem/1.6 system-ui;color:#193036;background:#f4f7f8;padding:5vh 1rem}main{max-width:30rem;margin:auto;background:white;border-radius:1rem;padding:2rem;overflow-wrap:anywhere}label{display:block;padding:.5rem 0}button{font:inherit;cursor:pointer;background:#11635b;color:white;border:none;border-radius:.5rem;padding:.65rem 1rem;margin-top:1rem}button[value=unsubscribe]{background:#fff;color:#952427;border:1px solid}</style><main><h1>Email preferences</h1>${content}</main></html>`;
}

// Capability URLs: no redirects, third-party content, cookies or state changes on GET.
export function preferences(marketing: Sendock["marketing"]): Router {
  const router = Router();
  router.use((_, res, next) => {
    res.set({
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });
  router.get("/:token", async (req, res) => {
    const result = await marketing.public(req.params.token, "view");
    const topics = (result.topics ?? [])
      .map(
        (t) =>
          `<label><input name="topic" value="${escapeHtml(t.id)}" type="checkbox" ${t.subscribed ? "checked" : ""}> ${escapeHtml(t.name)}</label>`,
      )
      .join("");
    res.send(
      page(
        result.id
          ? `<p>Confirm your request to receive marketing email.</p><form method="post"><button name="action" value="confirm">Confirm subscription</button></form>`
          : `<p>Choose the updates you want. Receipts and other essential messages are not affected.</p>${topics ? `<form method="post">${topics}<button name="action" value="preferences">Save topics</button></form>` : ""}<form method="post"><button name="action" value="unsubscribe">Unsubscribe from all marketing</button></form>`,
      ),
    );
  });
  router.post(
    "/:token",
    raw({
      type: ["application/x-www-form-urlencoded", "multipart/form-data"],
      limit: "32kb",
      inflate: false,
    }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) throw new SendockError("invalid_request");
      let fields: FormData;
      try {
        fields = await new Response(new Uint8Array(req.body), {
          headers: { "content-type": req.get("content-type") ?? "" },
        }).formData();
      } catch {
        throw new SendockError("invalid_request");
      }
      if (fields.get("List-Unsubscribe") === "One-Click") {
        await marketing.public(req.params.token, "unsubscribe");
        res.status(200).send("Unsubscribed");
        return;
      }
      const action = fields.get("action");
      if (
        req.get("Sec-Fetch-Site") === "cross-site" ||
        (action !== "confirm" && action !== "preferences" && action !== "unsubscribe")
      )
        throw new SendockError("invalid_request");
      await marketing.public(req.params.token, action, fields.getAll("topic").map(String));
      res.send(
        page(
          `<p>${action === "unsubscribe" ? "You are unsubscribed from all marketing email." : action === "confirm" ? "Subscription confirmed." : "Topic preferences saved."}</p>`,
        ),
      );
    },
  );
  return router;
}
