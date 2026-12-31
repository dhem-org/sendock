import { migrateDatabase } from "@sendock/database";
import { databaseTask } from "./index.js";
await databaseTask(migrateDatabase);
