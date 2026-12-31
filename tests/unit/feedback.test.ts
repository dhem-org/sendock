import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { SQSClient } from "@aws-sdk/client-sqs";
import { parseFeedback, startFeedback } from "@sendock/provider-ses/feedback";
import { expect, it, vi } from "vitest";

const source = {
  region: "us-east-1",
  configurationSet: "receipts",
  topicArn: "arn:aws:sns:us-east-1:123456789012:sendock",
  queueUrl: "https://sqs.us-east-1.amazonaws.com/123456789012/sendock",
};
const correlationId = crypto.randomUUID();
const address = "reader@example.test";
const mail = {
  timestamp: "2026-08-01T20:11:55.234Z",
  messageId: "01000157c44f053b-61b59c11-9236-11e6-8f96-7be8aexample-000000",
  sendingAccountId: "123456789012",
  destination: [address],
  headers: [{ name: "Subject", value: "private" }],
  tags: { "ses:configuration-set": [source.configurationSet], sendock_attempt: [correlationId] },
};
const timestamp = "2026-08-01T20:13:09.892Z";
const recipients = [{ emailAddress: address, diagnosticCode: "smtp; 550 private" }];
const bounce = {
  timestamp,
  feedbackId: "bounce-1",
  bouncedRecipients: recipients,
  bounceType: "Permanent",
  bounceSubType: "NoEmail",
};
const complaint = { timestamp, feedbackId: "complaint-1", complainedRecipients: recipients };
const delivery = { timestamp, recipients: [address], smtpResponse: "250 2.6.0 Message received" };
function body(record: object, overrides?: object) {
  return JSON.stringify({
    Type: "Notification",
    TopicArn: source.topicArn,
    MessageId: crypto.randomUUID(),
    Message: JSON.stringify({ mail, ...record }),
    ...overrides,
  });
}

it("keys feedback by SES evidence, not transport ID, and projects no raw diagnostics or tenant claims", () => {
  const record = { eventType: "Bounce", bounce, organizationId: crypto.randomUUID() };
  const event = parseFeedback(body(record), source);
  expect(event).toEqual({
    correlationId,
    address,
    messageId: mail.messageId,
    eventId: expect.stringMatching(/^[a-f0-9]{64}$/),
    occurredAt: new Date(timestamp),
    status: "bounced",
    reason: "hard_bounce",
  });
  expect(parseFeedback(body(record), source)).toEqual(event);
  expect(
    parseFeedback(body({ ...record, bounce: { ...bounce, feedbackId: "bounce-2" } }), source)
      .eventId,
  ).not.toBe(event.eventId);
});

it.each([
  [{ eventType: "Send", send: {} }, "submitted", undefined],
  [{ eventType: "Reject", reject: { reason: "Bad content" } }, "rejected", "provider_rejected"],
  [
    { eventType: "Rendering Failure", failure: { errorMessage: "private" } },
    "failed",
    "rendering_failure",
  ],
  [{ eventType: "Delivery", delivery }, "delivered", undefined],
  [
    { eventType: "DeliveryDelay", deliveryDelay: { timestamp, delayedRecipients: recipients } },
    "deferred",
    "provider_delay",
  ],
  [{ eventType: "Complaint", complaint }, "complained", "complaint"],
  [
    { eventType: "Complaint", complaint: { ...complaint, complaintFeedbackType: "not-spam" } },
    "submitted",
    "not_spam",
  ],
  [
    {
      eventType: "Complaint",
      complaint: { ...complaint, complaintSubType: "OnAccountSuppressionList" },
    },
    "suppressed",
    "provider_suppressed",
  ],
  [
    {
      eventType: "Bounce",
      bounce: { ...bounce, bounceType: "Transient", bounceSubType: "MailboxFull" },
    },
    "bounced",
    "soft_bounce",
  ],
  [
    {
      eventType: "Bounce",
      bounce: { ...bounce, bounceType: "Undetermined", bounceSubType: "Undetermined" },
    },
    "bounced",
    "undetermined_bounce",
  ],
] as const)("normalizes SES evidence %#", (record, status, reason) => {
  const result = parseFeedback(body(record), source);
  expect([result.status, result.reason]).toEqual([status, reason]);
});

it.each([
  "Suppressed",
  "OnAccountSuppressionList",
  "OnTenantSuppressionList",
  "EmailValidationSuppressed",
])("does not convert SES %s into a local hard bounce", (bounceSubType) => {
  expect(
    parseFeedback(body({ eventType: "Bounce", bounce: { ...bounce, bounceSubType } }), source),
  ).toMatchObject({ status: "suppressed", reason: "provider_suppressed" });
});

const sent = { eventType: "Send", send: {} };
it.each([
  "private",
  JSON.stringify({ mail, ...sent }),
  body(sent, { TopicArn: `${source.topicArn}-other` }),
  body(sent, { Type: "SubscriptionConfirmation" }),
  body({ ...sent, mail: { ...mail, sendingAccountId: "000000000000" } }),
  body({ ...sent, mail: { ...mail, tags: { ...mail.tags, "ses:configuration-set": ["other"] } } }),
  body({ ...sent, mail: { ...mail, tags: { ...mail.tags, sendock_attempt: ["private"] } } }),
  body({ ...sent, mail: { ...mail, destination: [address, "other@example.test"] } }),
  body({ eventType: "Delivery", delivery: { ...delivery, timestamp: "invalid" } }),
  body({
    eventType: "Bounce",
    bounce: { ...bounce, bouncedRecipients: [{ emailAddress: "other@example.test" }] },
  }),
  body({ eventType: "Complaint", complaint: { ...complaint, complainedRecipients: [] } }),
  body({ eventType: "Open", open: {} }),
])("rejects untrusted or malformed notifications without leaking input %#", (invalid) => {
  expect(() => parseFeedback(invalid, source)).toThrow(/^Invalid SES notification$/);
});

it("rejects misrouted queues before calling AWS", () => {
  for (const queueUrl of [
    "https://other.example.test/123456789012/sendock",
    source.queueUrl.replace("123456789012", "000000000000"),
  ]) {
    expect(() => startFeedback({ ...source, queueUrl }, vi.fn(), vi.fn())).toThrow(
      "standard SQS queue",
    );
  }
});

it("redacts receive failures, backs off and allows shutdown during backoff", async () => {
  const client = new SQSClient({ region: source.region, endpoint: "http://127.0.0.1" });
  const send = vi.spyOn(client, "send").mockRejectedValue(new Error("private"));
  const report = vi.fn();
  const poller = startFeedback({ ...source, client }, vi.fn(), report);
  try {
    await vi.waitFor(() => expect(report.mock.calls).toEqual([["feedback_error"]]));
    await poller.close();
    expect(send).toHaveBeenCalledOnce();
  } finally {
    await poller.close();
    client.destroy();
  }
});

it("drains on close and deletes only committed messages over the SDK's SQS protocol", async () => {
  const messages = [
    body(sent, { TopicArn: "wrong" }),
    body(sent),
    body({ eventType: "Delivery", delivery }),
  ].map((Body, i) => ({
    Body,
    ReceiptHandle: `handle-${i}`,
    MessageId: crypto.randomUUID(),
    MD5OfBody: createHash("md5").update(Body).digest("hex"),
  }));
  const requests: object[] = [];
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      requests.push(JSON.parse(data));
      res.setHeader("content-type", "application/x-amz-json-1.0");
      res.end(JSON.stringify(requests.length === 1 ? { Messages: messages } : {}));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = server.address();
  if (!endpoint || typeof endpoint === "string") throw new Error("Missing fixture port");
  const client = new SQSClient({
    region: source.region,
    endpoint: `http://127.0.0.1:${endpoint.port}`,
    useQueueUrlAsEndpoint: false,
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
    maxAttempts: 1,
  });
  const destroy = vi.spyOn(client, "destroy");
  const committed = Promise.withResolvers<void>();
  const report = vi.fn();
  const ingest = vi.fn(async () => committed.promise).mockRejectedValueOnce(new Error("private"));
  const poller = startFeedback({ ...source, client }, ingest, report);
  try {
    await vi.waitFor(() => expect(ingest).toHaveBeenCalledTimes(2));
    expect(requests).toEqual([
      { QueueUrl: source.queueUrl, WaitTimeSeconds: 20, MaxNumberOfMessages: 10 },
    ]);
    const closing = poller.close();
    expect(poller.close()).toBe(closing);
    committed.resolve();
    await closing;
    expect(requests.slice(1)).toEqual([{ QueueUrl: source.queueUrl, ReceiptHandle: "handle-2" }]);
    expect(report.mock.calls).toEqual([["feedback_error"], ["feedback_error"]]);
    expect(destroy).not.toHaveBeenCalled();
  } finally {
    committed.resolve();
    await poller.close();
    client.destroy();
    server.close();
  }
});
