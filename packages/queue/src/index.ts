import type { Logger, Queue as DispatchQueue } from "@sendock/core";
import { Queue, Worker } from "bullmq";

// The host owns the publisher. Each consumer gets dedicated BullMQ connections.
export function bullQueue(
  url: string,
  logger?: Logger,
): DispatchQueue & { close(): Promise<void> } {
  return createQueue(url, "dispatch", "recipientId", logger);
}
export function webhookQueue(url: string, logger?: Logger) {
  return createQueue(url, "webhooks", "deliveryId", logger);
}
function createQueue(
  url: string,
  jobName: string,
  key: string,
  logger?: Logger,
): DispatchQueue & { close(): Promise<void> } {
  const name = `sendock-${jobName}`;
  const publisher = new Queue<Record<string, string>>(name, {
    connection: { url, maxRetriesPerRequest: 1 },
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  const report = () => {
    try {
      logger?.error("queue_error");
    } catch {
      /* Observers cannot interrupt Redis recovery. */
    }
  };
  publisher.on("error", report);
  return {
    async publish(ids) {
      await publisher.addBulk(
        ids.map((id) => ({
          name: jobName,
          data: { [key]: id },
          opts: { jobId: id },
        })),
      );
    },
    consume(process, concurrency) {
      const worker = new Worker<Record<string, string>>(
        name,
        (job) => {
          const id = job.data[key];
          if (!id) throw new Error("Missing job identifier");
          return process(id);
        },
        {
          connection: { url, maxRetriesPerRequest: null },
          concurrency,
        },
      );
      worker.on("error", report);
      return { close: () => worker.close() };
    },
    close: () => publisher.close(),
  };
}
