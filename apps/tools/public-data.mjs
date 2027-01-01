// This literal is the documented, disposable Compose fixture, not an operator DSN.
export function assertPublic(text) {
  const content = text.replaceAll("postgres://sendock:local-only@127.0.0.1:55432/", "");
  const privatePatterns = [
    /dashboard\.openapi|\/api\/dashboard|repo-only:/i,
    /-----BEGIN [\w ]*PRIVATE KEY-----|\bsd_[\w-]{43}|\bwhsec_[\w+/]{43}|\bAKIA[A-Z0-9]{16}|Bearer\s+[\w.-]{32,}/i,
    /(?:postgres(?:ql)?|redis|https?):\/\/[^\s/]+:[^\s/]+@/i,
    /SENDOCK_(?:API_KEY|DEV_KEY|WEBHOOK_KEY|WEBHOOK_SECRET)\s*=\s*["']?[\w+/-]{16,}/i,
  ];
  if (privatePatterns.some((pattern) => pattern.test(content)))
    throw new Error("Private data in public documentation snapshot");
}
