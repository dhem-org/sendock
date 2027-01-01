import { expressAdapter } from "@sendock/express";
import { apiRuntime, onShutdown } from "@sendock/runtime";
import express from "express";

const runtime = await apiRuntime();
if (!(await runtime.ready())) {
  await runtime.close();
  throw new Error("API database not ready");
}
const app = express();
app.disable("x-powered-by");
app.get("/health", (_req, res) => res.sendStatus(200));
app.get("/ready", async (_req, res) => {
  res.set("Cache-Control", "no-store").sendStatus((await runtime.ready()) ? 200 : 503);
});
app.use("/v1", expressAdapter(runtime.sendock));
if (process.env.SENDOCK_DASHBOARD && process.env.SENDOCK_DASHBOARD !== "off") {
  const { mountDashboard } = await import("./dashboard.js");
  await mountDashboard(app, runtime);
}
const server = app.listen(runtime.port, runtime.host, () =>
  console.log(JSON.stringify({ event: "listening", port: runtime.port })),
);
onShutdown(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await runtime.close();
});
