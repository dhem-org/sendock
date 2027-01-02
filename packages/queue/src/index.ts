import type { Queue as DispatchQueue, Logger } from "@sendock/core";
import { Queue, Worker } from "bullmq";

// The host owns the publisher. Each consumer gets dedicated BullMQ connections.
export type QueueOptions = { prefix?: string };
export function bullQueue(
  url: string,
  logger?: Logger,
  options?: QueueOptions & { ratePerSecond?: number },
) {
  return createQueue(url, "dispatch", "recipientId", logger, options, options?.ratePerSecond);
}
export function marketingQueue(
  url: string,
  logger?: Logger,
  options?: QueueOptions & { ratePerSecond?: number },
) {
  const rate = options?.ratePerSecond ?? 5;
  return createQueue(url, "marketing", "recipientId", logger, options, rate);
}
export function webhookQueue(url: string, logger?: Logger, options?: QueueOptions) {
  return createQueue(url, "webhooks", "deliveryId", logger, options);
}
function createQueue(
  url: string,
  jobName: string,
  key: string,
  logger?: Logger,
  { prefix = "bull" }: QueueOptions = {},
  ratePerSecond?: number,
): DispatchQueue & { close(): Promise<void>; ready(): Promise<boolean> } {
  if (ratePerSecond !== undefined && (!Number.isSafeInteger(ratePerSecond) || ratePerSecond < 1))
    throw new RangeError("Invalid delivery rate");
  // Use BullMQ's namespace on both sides, never ioredis keyPrefix.
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(prefix)) throw new Error("Invalid queue prefix");
  const name = `sendock-${jobName}`;
  const publisher = new Queue<Record<string, string>>(name, {
    prefix,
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
  const consumers = new Set<Worker>();
  return {
    async ready() {
      if (!consumers.size || (await publisher.isPaused())) return false;
      for (const worker of consumers) {
        if (!worker.isRunning() || worker.isPaused() || (await worker.client).status !== "ready")
          return false;
      }
      return true;
    },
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
          prefix,
          connection: { url, maxRetriesPerRequest: null },
          concurrency,
          ...(ratePerSecond && { limiter: { max: ratePerSecond, duration: 1000 } }),
        },
      );
      worker.on("error", report);
      consumers.add(worker);
      return {
        close: () => {
          consumers.delete(worker);
          return worker.close();
        },
      };
    },
    close: () => publisher.close(),
  };
}
