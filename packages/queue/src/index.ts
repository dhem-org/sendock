import type { Logger, Queue as DispatchQueue } from "@sendock/core";
import { Queue, Worker } from "bullmq";

// The host owns the publisher. Each consumer gets dedicated BullMQ connections.
export function bullQueue(
  url: string,
  logger?: Logger,
): DispatchQueue & { close(): Promise<void> } {
  const name = "sendock-dispatch";
  const publisher = new Queue<{ recipientId: string }>(name, {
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
        ids.map((recipientId) => ({
          name: "dispatch",
          data: { recipientId },
          opts: { jobId: recipientId },
        })),
      );
    },
    consume(process, concurrency) {
      const worker = new Worker<{ recipientId: string }>(
        name,
        (job) => process(job.data.recipientId),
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
