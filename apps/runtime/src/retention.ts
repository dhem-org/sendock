import { retentionBatch, schemaCheck } from "@sendock/database";
import { z } from "zod";
import { databaseTask } from "./index.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--apply"))
  throw new Error("Usage: retention [--apply]");
function setting(name: string, max: number) {
  const value = process.env[name];
  if (value === undefined || value === "" || value === "off") return undefined;
  const parsed = z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(max))
    .safeParse(value);
  if (!parsed.success) throw new Error(`Invalid configuration: ${name}`);
  return parsed.data;
}

const apply = args[0] === "--apply";
const batch = setting("SENDOCK_RETENTION_BATCH", 1000) ?? 500;
const days = {
  contentDays: setting("SENDOCK_CONTENT_DAYS", 36500),
  historyDays: setting("SENDOCK_HISTORY_DAYS", 36500),
  webhookDays: setting("SENDOCK_WEBHOOK_DAYS", 36500),
};
await databaseTask(async (pool) => {
  await schemaCheck()(pool);
  const counts = await retentionBatch(pool, { ...days, batch, apply });
  console.log(JSON.stringify({ event: "retention", apply, batch, ...days, ...counts }));
});
