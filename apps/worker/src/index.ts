import { onShutdown, workerRuntime } from "@sendock/runtime";
import { createWorker, createWebhookWorker } from "@sendock/worker";

const runtime = await workerRuntime();
const worker = createWorker(runtime.sendock);
const hooks = runtime.sendock.webhookDispatch
  ? createWebhookWorker(runtime.sendock, { concurrency: runtime.concurrency })
  : null;
onShutdown(async () => {
  try {
    await Promise.all([worker.close(), hooks?.close()]);
  } finally {
    await runtime.close();
  }
});
