import { createServer } from "node:http";
import { onShutdown, workerRuntime } from "@sendock/runtime";
import { createMarketingWorker, createWebhookWorker, createWorker } from "@sendock/worker";

const runtime = await workerRuntime();
const worker = createWorker(runtime.sendock, { concurrency: runtime.dispatchConcurrency });
const marketing = runtime.sendock.marketingDispatch
  ? createMarketingWorker(runtime.sendock, { concurrency: runtime.marketingConcurrency })
  : null;
const hooks = runtime.sendock.webhookDispatch
  ? createWebhookWorker(runtime.sendock, { concurrency: runtime.concurrency })
  : null;
const health = runtime.healthPort
  ? createServer(async (req, res) => {
      if (req.url !== "/ready") return res.writeHead(404).end();
      const ready =
        worker.healthy() &&
        (!marketing || marketing.healthy()) &&
        (!hooks || hooks.healthy()) &&
        (await runtime.ready());
      res.writeHead(ready ? 200 : 503).end();
    }).listen(runtime.healthPort, "127.0.0.1")
  : null;

onShutdown(async () => {
  health?.close();
  await runtime.close(worker, hooks, marketing);
});
