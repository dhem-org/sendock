import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { smtpProvider } from "@sendock/provider-smtp";
import { expect, it } from "vitest";

const delivery = {
  recipientId: crypto.randomUUID(),
  attempt: 1,
  from: "hello@sendock.test",
  to: "one@example.test",
  subject: "Local",
  text: "Mail",
};

// Disconnecting after DATA is not equivalent to an explicit negative reply.
it.each([
  ["450 retry", "deferred"],
  ["550 rejected", "failed"],
  ["disconnect", "unknown"],
  ["250 accepted", "submitted"],
])("classifies SMTP DATA reply %s", async (reply, outcome) => {
  const server = createServer((socket) => {
    socket.write("220 localhost\r\n");
    let data = false;
    createInterface({ input: socket }).on("line", (line) => {
      if (data) {
        if (line !== ".") return;
        if (reply === "disconnect") socket.destroy();
        else socket.end(`${reply}\r\n`);
      } else if (line === "DATA") {
        data = true;
        socket.write("354 send data\r\n");
      } else socket.write("250 OK\r\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing TCP port");
    const provider = smtpProvider({ host: "127.0.0.1", port: address.port });
    expect(await provider.send(delivery)).toBe(outcome);
  } finally {
    server.close();
  }
});
