import { sendEmail } from "@sendock/contracts";
import { expect, it } from "vitest";

const valid = { from: "test@sendock.test", to: "test@example.test", subject: "Hi" };
it("accepts plain text, HTML or both", () => {
  for (const parts of [{ text: "hi" }, { html: "<p>hi</p>" }, { text: "hi", html: "<p>hi</p>" }])
    expect(sendEmail.safeParse({ ...valid, ...parts }).success).toBe(true);
});
it("accepts IDNA ASCII addresses without permitting invalid host labels", () => {
  expect(
    sendEmail.safeParse({ ...valid, from: "a@xn--e1afmkfd.xn--p1ai", text: "text" }).success,
  ).toBe(true);
});
it.each([
  { from: "a@host-.test" },
  { text: undefined },
  { text: "" },
  { text: "\0" },
  { text: "\uD800" },
  { subject: "hi\r\nBcc: someone" },
  { to: [] },
  { to: ["a@test.test", "A@test.test"] },
  { to: Array.from({ length: 51 }, (_, i) => `a${i}@test.test`) },
  { from: "Me <test@example.test>" },
  { organizationId: crypto.randomUUID() },
])("rejects invalid or unexpected input %#", (change) => {
  expect(sendEmail.safeParse({ ...valid, text: "text", ...change }).success).toBe(false);
});
