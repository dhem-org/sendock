import {
  CreateEmailIdentityCommand,
  GetEmailIdentityCommand,
  type GetEmailIdentityResponse,
  NotFoundException,
  PutEmailIdentityMailFromAttributesCommand,
  type SESv2Client,
} from "@aws-sdk/client-sesv2";
import type { RecordRequirement } from "@sendock/core";

const blocked = (message: string, records: RecordRequirement[] = []) => ({
  ready: false,
  records,
  message,
});

function status(value: string | undefined) {
  return value &&
    ["SUCCESS", "PENDING", "FAILED", "TEMPORARY_FAILURE", "NOT_STARTED"].includes(value)
    ? value
    : "UNKNOWN";
}

export async function inspectIdentity(
  client: SESv2Client,
  region: string,
  name: string,
  mailFromLabel: string | undefined,
  provision: boolean,
) {
  const identity = { EmailIdentity: name };
  const mailFrom = mailFromLabel && `${mailFromLabel}.${name}`;
  if (mailFrom && mailFrom.length > 253) return blocked("Use a shorter MAIL FROM subdomain.");
  const options = { abortSignal: AbortSignal.timeout(15000) };
  let result: GetEmailIdentityResponse;
  let created = false;
  try {
    result = await client.send(new GetEmailIdentityCommand(identity), options);
  } catch (error) {
    if (!(error instanceof NotFoundException))
      return blocked(
        "Could not inspect SES identity. Check region and ses:GetEmailIdentity; retry later.",
      );
    if (!provision)
      return blocked(
        "Identity not found in this region. Provision it or ask the SES administrator.",
      );
    try {
      result = await client.send(
        new CreateEmailIdentityCommand({
          ...identity,
          DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
        }),
        options,
      );
      created = true;
      // A successful create is the only authority for writes. In particular,
      // never retry this change on an existing identity after a race or timeout.
      if (mailFrom)
        await client.send(
          new PutEmailIdentityMailFromAttributesCommand({
            ...identity,
            MailFromDomain: mailFrom,
            BehaviorOnMxFailure: "REJECT_MESSAGE",
          }),
          options,
        );
    } catch {
      return blocked(
        "Provisioning incomplete. Check SES identity, MAIL FROM and IAM before rechecking. Existing identities will not be changed.",
      );
    }
  }

  const dkim = result.DkimAttributes;
  if (
    result.IdentityType !== "DOMAIN" ||
    (dkim?.SigningAttributesOrigin && dkim.SigningAttributesOrigin !== "AWS_SES")
  )
    return blocked(
      "This integration requires a domain with Easy DKIM. Ask the SES administrator; the identity was not changed.",
    );
  const zone = dkim?.SigningHostedZone?.toLowerCase().replace(/\.$/, "");
  if (!zone || dkim?.Tokens?.length !== 3 || new Set(dkim.Tokens).size !== 3)
    return blocked(
      "SES has not returned all three Easy DKIM tokens and signing zone. Recheck the identity later.",
    );
  const records: RecordRequirement[] = dkim.Tokens.map((token) => ({
    type: "CNAME",
    name: `${token}._domainkey.${name}`,
    expected: `${token}.${zone}`,
  }));
  if (records.some((r) => r.name.length > 253))
    return blocked("The domain is too long for Easy DKIM selectors. Use a shorter sender domain.");

  const attributes = result.MailFromAttributes;
  if (mailFrom) {
    if (
      !created &&
      (attributes?.MailFromDomain !== mailFrom ||
        attributes.BehaviorOnMxFailure !== "REJECT_MESSAGE")
    )
      return blocked(
        `Ask the SES administrator to configure ${mailFrom} with REJECT_MESSAGE. Existing settings were not changed.`,
        records,
      );
    records.push(
      { type: "MX", name: mailFrom, expected: `10 feedback-smtp.${region}.amazonses.com` },
      { type: "TXT", name: mailFrom, expected: "v=spf1 include:amazonses.com ~all" },
    );
  }
  if (!created && !dkim.SigningEnabled)
    return blocked("Ask the SES administrator to enable DKIM signing.", records);
  if (
    created ||
    !result.VerifiedForSendingStatus ||
    (result.VerificationStatus && result.VerificationStatus !== "SUCCESS") ||
    dkim.Status !== "SUCCESS"
  )
    return blocked(
      `SES identity not ready. Easy DKIM: ${status(dkim.Status)}. Check the CNAME records, allow propagation and recheck.`,
      records,
    );
  if (
    (mailFrom || attributes?.BehaviorOnMxFailure === "REJECT_MESSAGE") &&
    attributes?.MailFromDomainStatus !== "SUCCESS"
  )
    return blocked(
      `SES MAIL FROM: ${status(attributes?.MailFromDomainStatus)}. Check the subdomain's single regional MX and recheck.`,
      records,
    );
  return {
    ready: true,
    records,
    message: "SES identity and DKIM are ready. Check all required DNS results too.",
  };
}
