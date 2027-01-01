import { Sendock } from "sendock";
const { SENDOCK_API_KEY, SENDOCK_BASE_URL, SENDOCK_SEND_ID } = process.env;
if (!SENDOCK_API_KEY || !SENDOCK_BASE_URL || !SENDOCK_SEND_ID)
  throw new Error("Set SENDOCK_API_KEY, SENDOCK_BASE_URL and SENDOCK_SEND_ID");
const client = new Sendock({ apiKey: SENDOCK_API_KEY, baseUrl: SENDOCK_BASE_URL });
const { id } = await client.sendEmail(
  {
    from: "hello@sendock.test",
    to: "reader@example.test",
    subject: "Receipt",
    text: "Captured locally.",
  },
  { idempotencyKey: SENDOCK_SEND_ID },
);
console.log(id);
