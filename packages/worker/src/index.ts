import type { Sendock } from "@sendock/core";

export function createWorker(sendock: Sendock, { concurrency = 5, pollMs = 500 } = {}) {
  const dispatch = sendock.dispatch;
  if (!dispatch) throw new Error("Worker requires queue and provider");
  return start(sendock, dispatch, concurrency, pollMs, "dispatch_error");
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
  const relay = async () => {
    try {
      await dispatch.relay();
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
    close() {
      clearTimeout(timer);
      closing ??= Promise.all([running, consumer.close()]).then(() => undefined);
      return closing;
    },
  };
}
