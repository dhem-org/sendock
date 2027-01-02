import { open } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { generateCredential, type Permission } from "@sendock/core";
import { z } from "zod";
import { databaseTask } from "./index.js";

const [, , output, existing, ...extra] = process.argv;
if (!output || extra.length || (existing !== undefined && !z.uuid().safeParse(existing).success))
  throw new Error("Usage: bootstrap <new private file> [existing organization UUID]");

const permissions: Permission[] = [
  "emails:send",
  "marketing:send",
  "contacts:read",
  "contacts:write",
  "marketing:manage",
  "emails:read",
  "domains:manage",
  "domains:suspend",
  "keys:manage",
  "suppressions:manage",
  "domains:provision",
  "usage:read",
  "webhooks:manage",
];

await databaseTask(async (pool) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize even on an empty database, including against other organization/key inserts.
    await client.query(
      "LOCK TABLE sendock.organizations, sendock.api_keys IN SHARE ROW EXCLUSIVE MODE",
    );
    const org = existing ?? randomUUID();
    if (existing) {
      const allowed = await client.query(
        `SELECT 1 FROM sendock.organizations WHERE id=$1 AND NOT EXISTS (
        SELECT 1 FROM sendock.api_keys WHERE organization_id=$1 AND 'keys:manage'=ANY(permissions)
      )`,
        [org],
      );
      if (!allowed.rowCount) throw new Error("Not eligible for bootstrap");
    } else {
      const any = await client.query("SELECT 1 FROM sendock.organizations LIMIT 1");
      if (any.rowCount) throw new Error("Database not empty");
      await client.query("INSERT INTO sendock.organizations(id,name) VALUES ($1,'Default')", [org]);
    }
    const { stored, token } = generateCredential();
    await client.query(
      "INSERT INTO sendock.api_keys(organization_id,digest,prefix,name,permissions) VALUES ($1,$2,$3,'Bootstrap',$4)",
      [org, stored.digest, stored.prefix, permissions],
    );
    // Never use stdout or overwrite an existing path. Persist before committing:
    // a crash may leave an unusable credential file, never an undisclosed active key.
    const file = await open(output, "wx", 0o600);
    try {
      await file.writeFile(`${token}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await client.query("COMMIT");
  } catch {
    await client.query("ROLLBACK");
    console.error(
      "Bootstrap failed. Check database access, eligibility and an unused private output path.",
    );
    process.exitCode = 1;
  } finally {
    client.release();
  }
});
