import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { SESv2Client } from "@aws-sdk/client-sesv2";
import { createSendock, type Database } from "@sendock/core";
import { sesProvider } from "@sendock/provider-ses";
import { smtpProvider } from "@sendock/provider-smtp";
import { createMarketingWorker } from "@sendock/worker";
import { expect, it, vi } from "vitest";

const bull = { publish: vi.fn(), consumer: vi.fn(), close: vi.fn() };
const queueRequire = createRequire(import.meta.resolve("@sendock/queue"));
vi.doMock(queueRequire.resolve("bullmq"), () => ({
  Queue: class {
    on() {}
    addBulk = bull.publish;
    close = bull.close;
  },
  Worker: class {
    constructor(...args: unknown[]) {
      bull.consumer(...args);
    }
    on() {}
    close = bull.close;
  },
}));
const delivery = {
  recipientId: crypto.randomUUID(),
  correlationId: crypto.randomUUID(),
  attempt: 1,
  from: "news@sendock.test",
  to: "one@example.test",
  subject: "Updates",
  text: "News",
};
const unsubscribeUrl =
  "https://sendock.test/v1/marketing/public/0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH1234";

it("isolates marketing relay, job data, limiter, concurrency and handoff", async () => {
  const { marketingQueue, bullQueue } = await import("@sendock/queue");
  const url = "redis://127.0.0.1:1";
  expect(() => bullQueue(url, undefined, { ratePerSecond: -1 })).toThrow(RangeError);
  expect(() => marketingQueue(url, undefined, { ratePerSecond: 0 })).toThrow(RangeError);
  const queue = marketingQueue(url, undefined, { prefix: "fixture", ratePerSecond: 7 });
  const reserveBatch = vi.fn().mockResolvedValue([delivery.recipientId]);
  const claim = vi.fn().mockResolvedValue(delivery);
  const send = vi.fn().mockResolvedValue("submitted");
  const transactional = vi.fn();
  const sendock = createSendock({
    database: { reserveBatch, claim, finish: vi.fn() } as unknown as Database,
    queue: { publish: transactional, consume: transactional },
    provider: { send: transactional },
    marketing: { queue, provider: { send } },
  });
  const worker = createMarketingWorker(sendock, { concurrency: 3, pollMs: 60000 });
  try {
    await vi.waitFor(() => expect(worker.healthy()).toBe(true));
    expect(reserveBatch).toHaveBeenCalledWith("marketing");
    expect(bull.publish).toHaveBeenCalledWith([
      {
        name: "marketing",
        data: { recipientId: delivery.recipientId },
        opts: { jobId: delivery.recipientId },
      },
    ]);
    expect(bull.consumer).toHaveBeenCalledWith(
      "sendock-marketing",
      expect.any(Function),
      expect.objectContaining({
        prefix: "fixture",
        concurrency: 3,
        limiter: { max: 7, duration: 1000 },
      }),
    );
    const processJob = bull.consumer.mock.calls[0]?.[1];
    await processJob({ data: { recipientId: delivery.recipientId } });
    expect(claim).toHaveBeenCalledWith(delivery.recipientId, undefined, "marketing");
    expect(send).toHaveBeenCalledWith(delivery);
    expect(transactional).not.toHaveBeenCalled();
  } finally {
    await worker.close();
    await queue.close();
  }
  expect(worker.healthy()).toBe(false);
  expect(bull.close).toHaveBeenCalledTimes(2);
});

it("sends both one-click headers on the tagged SES message", async () => {
  const region = "us-west-2";
  const client = new SESv2Client({ region, maxAttempts: 1 });
  const send = vi.fn().mockResolvedValue({ MessageId: "ses-1" });
  client.send = send;
  try {
    const provider = sesProvider({ region, configurationSet: "news", client });
    await provider.send({ ...delivery, unsubscribeUrl });
    expect(send.mock.calls[0]?.[0].input).toMatchObject({
      ConfigurationSetName: "news",
      EmailTags: [{ Name: "sendock_attempt", Value: delivery.correlationId }],
      Content: {
        Simple: {
          Headers: [
            { Name: "List-Unsubscribe", Value: `<${unsubscribeUrl}>` },
            { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
          ],
        },
      },
    });
  } finally {
    client.destroy();
  }
});

it("adds both one-click headers only to marketing SMTP deliveries", async () => {
  const messages: string[] = [];
  const server = createServer((socket) => {
    socket.write("220 localhost\r\n");
    let data = false;
    const lines: string[] = [];
    createInterface({ input: socket }).on("line", (line) => {
      if (data) {
        if (line !== ".") {
          lines.push(line);
          return;
        }
        messages.push(lines.join("\r\n").replace(/\r\n[ \t]+/g, " "));
        socket.end("250 accepted\r\n");
      } else if (line === "DATA") {
        data = true;
        socket.write("354 send data\r\n");
      } else socket.write("250 OK\r\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing TCP port");
    const provider = smtpProvider({ host: "127.0.0.1", port: address.port });
    expect(await provider.send({ ...delivery, unsubscribeUrl })).toBe("submitted");
    expect(await provider.send(delivery)).toBe("submitted");
    expect(messages[0]).toContain(`List-Unsubscribe: <${unsubscribeUrl}>`);
    expect(messages[0]).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(messages[1]).not.toContain("List-Unsubscribe");
  } finally {
    server.close();
  }
});
