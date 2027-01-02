import type { Outcome, Provider } from "@sendock/core";
import { createTransport } from "nodemailer";

function classify(error: unknown): Outcome {
  if (error && typeof error === "object") {
    if ("responseCode" in error && typeof error.responseCode === "number") {
      if (error.responseCode >= 400 && error.responseCode < 500) return "deferred";
      if (error.responseCode >= 500 && error.responseCode < 600) return "failed";
    }
    // No connection was established. Generic CONN errors/timeouts can occur after DATA.
    if ("code" in error && (error.code === "EDNS" || error.code === "ECONNREFUSED"))
      return "deferred";
    if ("originalCode" in error && error.originalCode === "ECONNREFUSED") return "deferred";
  }
  return "unknown";
}

export function smtpProvider(options: {
  host: string;
  port: number;
  secure?: boolean;
  requireTLS?: boolean;
  auth?: { user: string; pass: string };
}): Provider {
  const transport = createTransport({
    ...options,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });
  return {
    async send({ recipientId, from, to, subject, text, html, unsubscribeUrl }) {
      try {
        const result = await transport.sendMail({
          from,
          to,
          subject,
          text,
          html,
          ...(unsubscribeUrl && {
            headers: {
              "List-Unsubscribe": `<${unsubscribeUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
          }),
          messageId: `<${recipientId}@${from.slice(from.lastIndexOf("@") + 1)}>`,
        });
        return result.accepted.length === 1 ? "submitted" : "unknown";
      } catch (error) {
        return classify(error);
      }
    },
  };
}
