import type { Sendock } from "@sendock/core";
import { expressAdapter } from "@sendock/express";
import express from "express";

export function embeddedApp(sendock: Sendock): express.Express {
  const app = express();
  app.get("/", (_req, res) => res.send("Existing application"));
  app.use("/api/sendock/v1", expressAdapter(sendock));
  return app;
}
