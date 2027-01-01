import { readFile } from "node:fs/promises";
import { createSendock } from "@sendock/core";
import { postgresDatabase } from "@sendock/database";
import { databaseTask } from "./index.js";

const [org, actor, source, ...extra] = process.argv.slice(2);
if (!org || !actor || !source || extra.length)
  throw new Error("Usage: policy <organization UUID> <actor ID> <policy.json|suspend|restore>");
await databaseTask(async (pool) => {
  const change =
    source === "suspend" || source === "restore"
      ? source
      : JSON.parse(await readFile(source, "utf8"));
  await createSendock({ database: postgresDatabase(pool) }).configurePolicy(org, change, actor);
});
