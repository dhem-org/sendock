import { databaseTask, developmentKey } from "./index.js";
const hash = developmentKey();
await databaseTask(async (pool) => {
  const client = await pool.connect();
  const org = "00000000-0000-4000-8000-000000000001";
  try {
    await client.query("BEGIN");
    const local = await client.query("SELECT 1 WHERE current_database()='sendock_dev'");
    if (!local.rowCount) throw new Error("Development database required");
    await client.query(
      "INSERT INTO sendock.organizations (id,name) VALUES ($1,'Local') ON CONFLICT DO NOTHING",
      [org],
    );
    await client.query(
      "INSERT INTO sendock.domains (organization_id,name,verified_at) VALUES ($1,'sendock.test',now()) ON CONFLICT DO NOTHING",
      [org],
    );
    await client.query(
      "INSERT INTO sendock.api_keys (organization_id,digest,permissions) VALUES ($1,$2,ARRAY['emails:send','emails:read']) ON CONFLICT DO NOTHING",
      [org, hash],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});
