import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

// The host key never enters PostgreSQL. Bind ciphertext to both tenant and
// endpoint so swapping rows cannot redirect a valid signing credential.
export function webhookSigner(masterKey: string) {
  const key = Buffer.from(masterKey, "base64");
  if (key.length !== 32 || key.toString("base64") !== masterKey)
    throw new Error("Expected a base64-encoded 32-byte webhook encryption key");
  function open(value: string, binding: string) {
    const bytes = Buffer.from(value, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(binding));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  }
  return {
    issue(org: string, id: string) {
      const secret = randomBytes(32);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(`${org.toLowerCase()}:${id}`));
      const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
      return {
        secret: `whsec_${secret.toString("base64")}`,
        sealed: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64"),
      };
    },
    headers(org: string, id: string, secrets: string[], eventId: string, payload: string) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signatures = secrets.map((value) => {
        const signature = createHmac("sha256", open(value, `${org.toLowerCase()}:${id}`))
          .update(`${eventId}.${timestamp}.${payload}`)
          .digest("base64");
        return `v1,${signature}`;
      });
      return {
        "content-type": "application/json",
        "webhook-id": eventId,
        "webhook-timestamp": timestamp,
        "webhook-signature": signatures.join(" "),
      };
    },
  };
}
