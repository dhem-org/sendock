import { createSendock } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { embeddedApp } from "./app.js";
import { Pool } from "pg";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on("error", () => console.error("database_error"));
const encryptionKey = process.env.SENDOCK_WEBHOOK_KEY;
const sendock = createSendock({
  database: postgresDatabase(pool),
  ...(encryptionKey ? { webhooks: { encryptionKey } } : {}),
});
const app = embeddedApp(sendock);
const server = app.listen(Number(process.env.PORT ?? 3001), "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address === "object") console.log(`Listening on ${address.port}`);
});
function stop() {
  server.close(() => void pool.end());
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
