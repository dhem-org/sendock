import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { digest } from "@sendock/core";
import { z } from "zod";
import { databaseTask } from "./index.js";

const [, , output, inputEmail, existing, ...extra] = process.argv;
const email = z.string().trim().toLowerCase().pipe(z.email().max(254)).safeParse(inputEmail);
if (
  !output ||
  !email.success ||
  extra.length ||
  (existing !== undefined && !z.uuid().safeParse(existing).success)
)
  throw new Error("Usage: owner <new private file> <email> [existing organization UUID]");

await databaseTask(async (pool) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize the empty-install decision with other organization creation paths.
    // For an existing organization, also take the normal team mutation lock.
    await client.query("LOCK TABLE sendock.organizations IN SHARE ROW EXCLUSIVE MODE");
    let org = existing;
    if (org) {
      const result = await client.query(
        "SELECT 1 FROM sendock.organizations WHERE id=$1 FOR NO KEY UPDATE",
        [org],
      );
      if (!result.rowCount) throw new Error("Organization not found");
      const owner = await client.query(
        "SELECT 1 FROM sendock.memberships WHERE organization_id=$1 AND role='owner'",
        [org],
      );
      if (owner.rowCount) throw new Error("Organization already has an owner");
    } else {
      const any = await client.query("SELECT 1 FROM sendock.organizations LIMIT 1");
      if (any.rowCount) throw new Error("Specify an existing ownerless organization UUID");
      const result = await client.query<{ id: string }>(
        "INSERT INTO sendock.organizations(name) VALUES ('Default') RETURNING id",
      );
      org = result.rows[0]?.id;
      if (!org) throw new Error("Organization creation failed");
    }
    const token = randomBytes(32).toString("base64url");
    await client.query(
      `UPDATE sendock.invitations SET closed_at=clock_timestamp()
       WHERE organization_id=$1 AND role='owner' AND closed_at IS NULL`,
      [org],
    );
    await client.query(
      `INSERT INTO sendock.invitations(organization_id,email,role,token_digest,expires_at)
       VALUES ($1,$2,'owner',$3,clock_timestamp() + interval '24 hours')`,
      [org, email.data, digest(token)],
    );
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
      "Owner setup failed. Check database access, organization eligibility and an unused private output path.",
    );
    process.exitCode = 1;
  } finally {
    client.release();
  }
});
