import { once } from "node:events";
import { createServer } from "node:http";
import {
  AlreadyExistsException,
  CreateEmailIdentityCommand,
  GetEmailIdentityCommand,
  NotFoundException,
  PutEmailIdentityMailFromAttributesCommand,
  SendEmailCommand,
  SESv2Client,
} from "@aws-sdk/client-sesv2";
import { sesProvider } from "@sendock/provider-ses";
import { expect, it, vi } from "vitest";

const settings = { region: "us-west-2", configurationSet: "receipts" };
const sdk = {
  region: settings.region,
  credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
  maxAttempts: 1,
  endpoint: "http://127.0.0.1:1",
};
const delivery = {
  correlationId: crypto.randomUUID(),
  recipientId: crypto.randomUUID(),
  attempt: 1,
  from: "a@sendock.test",
  to: "one@example.test",
  subject: "Réçu",
  text: "Thanks",
  html: "<p>Thanks</p>",
};
function fixture() {
  const client = new SESv2Client(sdk);
  const send = vi.fn();
  client.send = send;
  return { client, send, provider: sesProvider({ ...settings, client, mailFromLabel: "bounce" }) };
}

it("submits one tagged UTF-8 SES message without a control-plane lookup and preserves client ownership", async () => {
  const { client, send, provider } = fixture();
  const destroy = vi.spyOn(client, "destroy");
  send.mockResolvedValueOnce({ MessageId: "ses-1" });
  expect(await provider.send(delivery)).toEqual({ status: "submitted", messageId: "ses-1" });
  expect(send).toHaveBeenCalledOnce();
  const command = send.mock.calls[0]?.[0];
  expect(command).toBeInstanceOf(SendEmailCommand);
  expect(command.input).toEqual({
    FromEmailAddress: delivery.from,
    Destination: { ToAddresses: [delivery.to] },
    ConfigurationSetName: settings.configurationSet,
    EmailTags: [{ Name: "sendock_attempt", Value: delivery.correlationId }],
    Content: {
      Simple: {
        Subject: { Charset: "UTF-8", Data: delivery.subject },
        Body: {
          Text: { Charset: "UTF-8", Data: delivery.text },
          Html: { Charset: "UTF-8", Data: delivery.html },
        },
      },
    },
  });
  send.mockResolvedValueOnce({});
  expect(await provider.send(delivery)).toEqual({ status: "unknown", reason: "ambiguous" });
  provider.close();
  expect(destroy).not.toHaveBeenCalled();
  client.destroy();
});

it("refuses unsafe SDK clients and missing correlation before handoff", async () => {
  const { client, send, provider } = fixture();
  expect((await provider.send({ ...delivery, correlationId: "" })).status).toBe("failed");
  const other = sesProvider({ ...settings, client, region: "eu-west-1" });
  expect((await other.send(delivery)).status).toBe("failed");
  expect(other.policy).not.toBe(provider.policy);
  client.config.maxAttempts = async () => 3;
  expect((await provider.send(delivery)).status).toBe("failed");
  client.config.region = async () => {
    throw new Error("private details");
  };
  expect((await provider.domains.inspect("sendock.test", true)).ready).toBe(false);
  expect(send).not.toHaveBeenCalled();
  client.destroy();
});

it.each([
  [200, "success", "submitted", "ses-1"],
  [429, "TooManyRequestsException", "deferred", "throttled"],
  [400, "MessageRejected", "rejected", "provider_rejected"],
  [400, "MailFromDomainNotVerifiedException", "failed", "provider_configuration"],
  [500, "InternalFailure", "unknown", "ambiguous"],
  [0, "disconnect", "unknown", "ambiguous"],
  [0, "customRetry", "unknown", "ambiguous"],
] as const)(
  "normalizes SES %i %s and sends only once over HTTP",
  async (code, type, status, reason) => {
    let requests = 0;
    const server = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* read the full request before losing the reply */
      }
      requests++;
      if (!code) return res.destroy();
      if (code === 200) return res.end(JSON.stringify({ MessageId: "ses-1" }));
      res.writeHead(code, { "content-type": "application/json", "x-amzn-errortype": type });
      res.end(JSON.stringify({ message: "private details", __type: type }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const client = new SESv2Client({
      ...sdk,
      endpoint: `http://127.0.0.1:${address.port}`,
      ...(type === "customRetry" && {
        retryStrategy: {
          async retry(next, args) {
            try {
              return await next(args);
            } catch {
              return next(args);
            }
          },
        },
      }),
    });
    try {
      const provider = sesProvider({ ...settings, client });
      expect(await provider.send(delivery)).toEqual(
        code === 200 ? { status, messageId: reason } : { status, reason },
      );
      expect(requests).toBe(1);
    } finally {
      client.destroy();
      server.close();
    }
  },
);

const name = "sendock.test";
const missing = new NotFoundException({
  $metadata: { httpStatusCode: 404 },
  message: "private details",
});
const dkim = {
  SigningAttributesOrigin: "AWS_SES",
  SigningEnabled: true,
  SigningHostedZone: "dkim.us-west-2.amazonses.com",
  Status: "SUCCESS",
  Tokens: ["one", "two", "three"],
};
const identity = {
  IdentityType: "DOMAIN",
  VerifiedForSendingStatus: true,
  DkimAttributes: dkim,
  MailFromAttributes: {
    MailFromDomain: "bounce.sendock.test",
    MailFromDomainStatus: "SUCCESS",
    BehaviorOnMxFailure: "REJECT_MESSAGE",
  },
};
it("provisions only on explicit request and checks Easy DKIM, regional records and MAIL FROM", async () => {
  const { provider, client, send } = fixture();
  const { inspect } = provider.domains;
  send.mockRejectedValueOnce(missing);
  expect((await inspect(name, false)).ready).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  send
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({
      IdentityType: "DOMAIN",
      DkimAttributes: { ...dkim, Status: "PENDING" },
    })
    .mockResolvedValueOnce({});
  const created = await inspect(name, true);
  expect(created.ready).toBe(false);
  for (const record of created.records.filter((r) => r.type !== "CNAME")) {
    const duplicate = record.type === "TXT" ? "v=spf1 -all" : "10 other.example.test";
    expect(
      provider.domains.conflict?.({
        ...record,
        actual: [record.expected, duplicate],
        status: "match",
        message: "",
      }),
    ).toMatch(/dedicated/);
  }
  expect(created.message).toContain("PENDING");
  expect(send.mock.calls.map(([cmd]) => cmd.constructor)).toEqual([
    GetEmailIdentityCommand,
    GetEmailIdentityCommand,
    CreateEmailIdentityCommand,
    PutEmailIdentityMailFromAttributesCommand,
  ]);
  expect(send.mock.calls[3]?.[0].input).toEqual({
    EmailIdentity: name,
    MailFromDomain: "bounce.sendock.test",
    BehaviorOnMxFailure: "REJECT_MESSAGE",
  });
  expect(created.records).toEqual([
    ...dkim.Tokens.map((token) => ({
      type: "CNAME",
      name: `${token}._domainkey.${name}`,
      expected: `${token}.${dkim.SigningHostedZone}`,
    })),
    {
      type: "MX",
      name: "bounce.sendock.test",
      expected: "10 feedback-smtp.us-west-2.amazonses.com",
    },
    { type: "TXT", name: "bounce.sendock.test", expected: "v=spf1 include:amazonses.com ~all" },
  ]);
  send.mockResolvedValueOnce(identity);
  expect((await inspect(name, true)).ready).toBe(true);
  for (const update of [
    { VerifiedForSendingStatus: false },
    { VerificationStatus: "FAILED" },
    { DkimAttributes: { ...dkim, Status: "PENDING" } },
    { DkimAttributes: { ...dkim, SigningEnabled: false } },
    { DkimAttributes: { ...dkim, SigningAttributesOrigin: "EXTERNAL" } },
    { DkimAttributes: { ...dkim, SigningHostedZone: undefined } },
    { MailFromAttributes: { ...identity.MailFromAttributes, MailFromDomainStatus: "FAILED" } },
    {
      MailFromAttributes: { ...identity.MailFromAttributes, MailFromDomain: "other.sendock.test" },
    },
  ]) {
    send.mockResolvedValueOnce({ ...identity, ...update });
    expect((await inspect(name, true)).ready).toBe(false);
  }
  expect(send.mock.calls.slice(4).every(([cmd]) => cmd instanceof GetEmailIdentityCommand)).toBe(
    true,
  );
  client.destroy();
});

it("does not overwrite a concurrently created identity or expose adapter errors", async () => {
  const { provider, client, send } = fixture();
  send
    .mockRejectedValueOnce(missing)
    .mockRejectedValueOnce(
      new AlreadyExistsException({ $metadata: {}, message: "private details" }),
    );
  const result = await provider.domains.inspect(name, true);
  expect(result.ready).toBe(false);
  expect(result.message).not.toContain("private details");
  expect(send).toHaveBeenCalledTimes(2);
  send.mockRejectedValueOnce(new Error("private details"));
  const failed = await provider.domains.inspect(name, true);
  expect(failed.ready).toBe(false);
  expect(failed.message).not.toContain("private details");
  expect(send).toHaveBeenCalledTimes(3);
  client.destroy();
});
