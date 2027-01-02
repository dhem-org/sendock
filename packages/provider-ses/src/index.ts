import { SESv2Client, SESv2ServiceException, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { Delivery, ProviderDomains, Submission } from "@sendock/core";
import { z } from "zod";
import { inspectIdentity } from "./identity.js";

const settings = z.object({
  region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d+$/),
  configurationSet: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  mailFromLabel: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
    .optional(),
});
const content = (Data: string) => ({ Data, Charset: "UTF-8" });
const ambiguous: Submission = { status: "unknown", reason: "ambiguous" };
const misconfigured: Submission = { status: "failed", reason: "provider_configuration" };

function classify(error: unknown): Submission {
  // Only an explicit service refusal proves non-acceptance. A 5xx or a lost
  // response can follow a successful handoff; SendEmail has no idempotency token.
  if (!(error instanceof SESv2ServiceException)) return ambiguous;
  const { httpStatusCode, attempts } = error.$metadata;
  if (!httpStatusCode || httpStatusCode < 400 || httpStatusCode >= 500 || (attempts ?? 1) > 1)
    return ambiguous;
  switch (error.name) {
    case "TooManyRequestsException":
    case "ThrottlingException":
      return { status: "deferred", reason: "throttled" };
    case "MessageRejected":
      return { status: "rejected", reason: "provider_rejected" };
    case "BadRequestException":
      return { status: "failed", reason: "permanent_failure" };
    case "AccountSuspendedException":
    case "SendingPausedException":
    case "NotFoundException":
    case "LimitExceededException":
    case "MailFromDomainNotVerifiedException":
    case "AccessDeniedException":
      return misconfigured;
    default:
      return ambiguous;
  }
}

export function sesProvider(options: z.input<typeof settings> & { client?: SESv2Client }) {
  const parsed = settings.safeParse(options);
  if (!parsed.success) throw new Error("Invalid SES region, configuration set or MAIL FROM label");
  const { region, configurationSet, mailFromLabel } = parsed.data;
  const client = options.client ?? new SESv2Client({ region, maxAttempts: 1 });
  const policy = `ses:${region}:${configurationSet}:${mailFromLabel ?? ""}`;
  async function configured() {
    try {
      return (await client.config.region()) === region && (await client.config.maxAttempts()) === 1;
    } catch {
      // Injected configuration providers may reject with private details.
      return false;
    }
  }
  const domains: ProviderDomains = {
    policy,
    conflict({ type, actual }) {
      if (
        (type === "MX" && actual.length !== 1) ||
        (type === "TXT" && actual.filter((value) => /^v=spf1\b/i.test(value)).length > 1)
      )
        return "Use a dedicated MAIL FROM name with one MX and one SPF policy. Do not replace existing mail records.";
    },
    async inspect(name, provision) {
      if (!(await configured()))
        return {
          ready: false,
          records: [],
          message: "Check SES client region and maxAttempts: 1.",
        };
      return inspectIdentity(client, region, name, mailFromLabel, provision);
    },
  };
  return {
    policy,
    domains,
    async send({
      from,
      to,
      subject,
      text,
      html,
      correlationId,
      unsubscribeUrl,
    }: Delivery): Promise<Submission> {
      if (!correlationId || !z.uuid().safeParse(correlationId).success || !(await configured()))
        return misconfigured;
      const command = new SendEmailCommand({
        FromEmailAddress: from,
        Destination: { ToAddresses: [to] },
        ConfigurationSetName: configurationSet,
        EmailTags: [{ Name: "sendock_attempt", Value: correlationId }],
        Content: {
          Simple: {
            Subject: content(subject),
            ...(unsubscribeUrl && {
              Headers: [
                { Name: "List-Unsubscribe", Value: `<${unsubscribeUrl}>` },
                { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
              ],
            }),
            Body: {
              ...(text !== undefined && { Text: content(text) }),
              ...(html !== undefined && { Html: content(html) }),
            },
          },
        },
      });
      // An injected custom retry strategy can ignore maxAttempts. Guard the
      // transport inside the SDK retry loop, scoped to this one command.
      let attempted = false;
      command.middlewareStack.add(
        (next) => async (args) => {
          if (attempted) throw new Error("Prevented duplicate SES submission");
          attempted = true;
          return next(args);
        },
        { name: "sendockSingleAttempt", step: "deserialize", priority: "high" },
      );
      try {
        const { MessageId } = await client.send(command, {
          abortSignal: AbortSignal.timeout(30000),
        });
        return MessageId && /^[\w.-]{1,256}$/.test(MessageId)
          ? { status: "submitted", messageId: MessageId }
          : ambiguous;
      } catch (error) {
        return classify(error);
      }
    },
    close() {
      if (!options.client) client.destroy();
    },
  };
}
