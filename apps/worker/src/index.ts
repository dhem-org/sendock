import { onShutdown, workerRuntime } from "@sendock/runtime";
import { createWorker } from "@sendock/worker";

const runtime = workerRuntime();
const worker = createWorker(runtime.sendock);
onShutdown(async () => {
  try {
    await worker.close();
  } finally {
    await runtime.close();
  }
});
