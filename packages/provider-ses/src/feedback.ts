import { setTimeout as delay } from "node:timers/promises";
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { digest, type ProviderEvent } from "@sendock/core";
import { z } from "zod";

type Source = { topicArn: string; configurationSet: string };
type Options = Source & { region: string; queueUrl: string; client?: SQSClient };
const topic = /^arn:(aws|aws-us-gov|aws-cn):sns:([a-z0-9-]+):(\d{12}):[\w-]{1,256}$/;
const envelope = z.object({
  Type: z.literal("Notification"),
  TopicArn: z.string().regex(topic),
  Message: z.string(),
});
const timestamp = z.iso.datetime({ offset: true });
const address = z
  .string()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+$/);
const recipient = z.tuple([z.object({ emailAddress: address })]);
const mailRecord = z.object({
  mail: z.object({
    timestamp,
    sendingAccountId: z.string(),
    messageId: z.string().regex(/^[\w.-]{1,256}$/),
    destination: z.tuple([address]),
    tags: z.object({
      "ses:configuration-set": z.tuple([z.string()]),
      sendock_attempt: z.tuple([z.uuid()]),
    }),
  }),
});
const feedback = z.object({ timestamp, feedbackId: z.string().min(1) });
const details = z.discriminatedUnion("eventType", [
  z.object({ eventType: z.literal("Send"), send: z.object({}) }),
  z.object({ eventType: z.literal("Reject"), reject: z.object({ reason: z.string() }) }),
  z.object({
    eventType: z.literal("Rendering Failure"),
    failure: z.object({ errorMessage: z.string() }),
  }),
  z.object({
    eventType: z.literal("Delivery"),
    delivery: z.object({ timestamp, recipients: z.tuple([address]) }),
  }),
  z.object({
    eventType: z.literal("DeliveryDelay"),
    deliveryDelay: z.object({ timestamp, delayedRecipients: recipient }),
  }),
  z.object({
    eventType: z.literal("Bounce"),
    bounce: feedback.extend({
      bouncedRecipients: recipient,
      bounceType: z.enum(["Permanent", "Transient", "Undetermined"]),
      bounceSubType: z.string().min(1),
    }),
  }),
  z.object({
    eventType: z.literal("Complaint"),
    complaint: feedback.extend({
      complainedRecipients: recipient,
      complaintSubType: z.enum(["OnAccountSuppressionList", "OnTenantSuppressionList"]).nullish(),
      complaintFeedbackType: z.string().optional(),
    }),
  }),
]);

// Only for AWS-authenticated SQS reads. The SNS envelope is not proof of origin:
// queue/topic policies must deny other writers, including same-account principals.
export function parseFeedback(body: string, source: Source): ProviderEvent {
  try {
    const sns = envelope.parse(JSON.parse(body));
    const payload: unknown = JSON.parse(sns.Message);
    const { mail } = mailRecord.parse(payload);
    if (
      sns.TopicArn !== source.topicArn ||
      mail.sendingAccountId !== source.topicArn.split(":")[4] ||
      mail.tags["ses:configuration-set"][0] !== source.configurationSet
    )
      throw new Error();
    const event = details.parse(payload);
    const [address] = mail.destination;
    function checkRecipient(actual: string) {
      if (actual.toLowerCase() !== address.toLowerCase()) throw new Error();
    }
    // SNS retries and republishing may have different envelope IDs. Key by SES evidence.
    function result(
      status: ProviderEvent["status"],
      reason?: ProviderEvent["reason"],
      { timestamp, feedbackId }: { timestamp: string; feedbackId?: string } = mail,
    ): ProviderEvent {
      const occurredAt = new Date(timestamp);
      return {
        address,
        correlationId: mail.tags.sendock_attempt[0],
        messageId: mail.messageId,
        eventId: digest(
          JSON.stringify([mail.messageId, event.eventType, feedbackId ?? occurredAt.toISOString()]),
        ),
        occurredAt,
        status,
        ...(reason ? { reason } : {}),
      };
    }
    switch (event.eventType) {
      case "Send":
        return result("submitted");
      case "Reject":
        return result("rejected", "provider_rejected");
      case "Rendering Failure":
        return result("failed", "rendering_failure");
      case "Delivery":
        checkRecipient(event.delivery.recipients[0]);
        return result("delivered", undefined, event.delivery);
      case "DeliveryDelay":
        checkRecipient(event.deliveryDelay.delayedRecipients[0].emailAddress);
        return result("deferred", "provider_delay", event.deliveryDelay);
      case "Complaint": {
        const { complaint } = event;
        checkRecipient(complaint.complainedRecipients[0].emailAddress);
        if (complaint.complaintSubType)
          return result("suppressed", "provider_suppressed", complaint);
        if (complaint.complaintFeedbackType === "not-spam")
          return result("submitted", "not_spam", complaint);
        return result("complained", "complaint", complaint);
      }
      case "Bounce": {
        const { bounce } = event;
        checkRecipient(bounce.bouncedRecipients[0].emailAddress);
        // SES has stopped retrying even a Transient bounce. Only a permanent
        // failure for this message warrants a new local suppression.
        if (bounce.bounceType === "Transient") return result("bounced", "soft_bounce", bounce);
        if (bounce.bounceType === "Undetermined")
          return result("bounced", "undetermined_bounce", bounce);
        if (
          [
            "Suppressed",
            "OnAccountSuppressionList",
            "OnTenantSuppressionList",
            "EmailValidationSuppressed",
          ].includes(bounce.bounceSubType)
        )
          return result("suppressed", "provider_suppressed", bounce);
        if (!["General", "NoEmail"].includes(bounce.bounceSubType)) throw new Error();
        return result("bounced", "hard_bounce", bounce);
      }
    }
  } catch {
    // Never expose JSON fragments, headers, addresses or provider diagnostics.
    throw new Error("Invalid SES notification");
  }
}

export function startFeedback(
  options: Options,
  ingest: (event: ProviderEvent) => Promise<void>,
  report: (event: "feedback_error") => void,
) {
  const { region, queueUrl } = options;
  const arn = topic.exec(options.topicArn);
  const suffix = arn?.[1] === "aws-cn" ? "amazonaws.com.cn" : "amazonaws.com";
  const prefix = `https://sqs.${region}.${suffix}/${arn?.[3]}/`;
  if (
    !arn ||
    region !== arn[2] ||
    !queueUrl.startsWith(prefix) ||
    !/^[\w-]{1,80}$/.test(queueUrl.slice(prefix.length)) ||
    !/^[\w-]{1,64}$/.test(options.configurationSet)
  )
    throw new Error(
      "Expected a dedicated SNS topic and standard SQS queue in the same account and region",
    );
  const client = options.client ?? new SQSClient({ region, useQueueUrlAsEndpoint: false });
  const stop = new AbortController();
  function failed() {
    try {
      report("feedback_error");
    } catch {
      /* Telemetry is optional. */
    }
  }
  async function poll() {
    let backoff = 1000;
    while (!stop.signal.aborted) {
      try {
        const { Messages } = await client.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            WaitTimeSeconds: 20,
            MaxNumberOfMessages: 10,
          }),
          { abortSignal: AbortSignal.any([stop.signal, AbortSignal.timeout(35000)]) },
        );
        backoff = 1000;
        for (const message of Messages ?? []) {
          try {
            if (!message.ReceiptHandle || !message.Body) throw new Error();
            await ingest(parseFeedback(message.Body, options));
            await client.send(
              new DeleteMessageCommand({
                QueueUrl: queueUrl,
                ReceiptHandle: message.ReceiptHandle,
              }),
              { abortSignal: AbortSignal.timeout(10000) },
            );
          } catch {
            // Invalid, uncommitted or unacknowledged: leave for retry and SQS redrive.
            failed();
          }
        }
      } catch {
        if (stop.signal.aborted) break;
        failed();
        await delay(backoff, undefined, { signal: stop.signal }).catch(() => {});
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  }
  const done = poll().finally(() => {
    if (!options.client) client.destroy();
  });
  return {
    close() {
      // Interrupt idle reads/backoff, but let the current batch commit and acknowledge.
      stop.abort();
      return done;
    },
  };
}
