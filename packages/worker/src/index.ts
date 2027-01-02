import type { Sendock } from "@sendock/core";

export function createWorker(sendock: Sendock, { concurrency = 5, pollMs = 500 } = {}) {
  const dispatch = sendock.dispatch;
  if (!dispatch) throw new Error("Worker requires queue and provider");
  return start(sendock, dispatch, concurrency, pollMs, "dispatch_error");
}

export function createMarketingWorker(sendock: Sendock, { concurrency = 2, pollMs = 500 } = {}) {
  if (!sendock.marketingDispatch)
    throw new Error("Marketing worker requires dedicated queue and provider");
  return start(sendock, sendock.marketingDispatch, concurrency, pollMs, "dispatch_error");
}

export function createWebhookWorker(sendock: Sendock, { concurrency = 5, pollMs = 500 } = {}) {
  if (!sendock.webhookDispatch)
    throw new Error("Webhook worker requires dedicated queue and encryption key");
  return start(sendock, sendock.webhookDispatch, concurrency, pollMs, "webhook_error");
}

function start(
  sendock: Sendock,
  dispatch: NonNullable<Sendock["dispatch"]>,
  concurrency: number,
  pollMs: number,
  event: "dispatch_error" | "webhook_error",
) {
  if (
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    !Number.isSafeInteger(pollMs) ||
    pollMs < 1
  )
    throw new RangeError("Expected positive integer concurrency and pollMs");
  const consumer = dispatch.queue.consume(async (id) => {
    try {
      await dispatch.process(id);
    } catch {
      sendock.report(event);
      // Never store adapter error details (including SQL parameters) in Redis.
      throw new Error(event);
    }
  }, concurrency);
  let closing: Promise<void> | undefined;
  let timer: NodeJS.Timeout;
  let lastSuccess = -Infinity;
  const relay = async () => {
    try {
      await dispatch.relay();
      lastSuccess = performance.now();
    } catch {
      sendock.report("relay_error");
    }
    if (!closing)
      timer = setTimeout(() => {
        running = relay();
      }, pollMs);
  };
  let running = relay();
  return {
    healthy: () => !closing && performance.now() - lastSuccess < Math.max(15000, pollMs * 3),
    close() {
      clearTimeout(timer);
      closing ??= Promise.allSettled([running, consumer.close()]).then((results) => {
        if (results.some((r) => r.status === "rejected")) throw new Error("Worker drain failed");
      });
      return closing;
    },
  };
}
