import { migrateDatabase } from "@sendock/database";
import { databaseTask } from "./index.js";
await databaseTask(async (pool) => {
  await migrateDatabase(pool);
  console.log(JSON.stringify({ event: "schema_ready" }));
});
