import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "@sendock/core";
import { migrateDatabase, postgresDatabase } from "@sendock/database";
import { Pool } from "pg";
import { expect } from "vitest";

async function run(connectionString: string, script: string, args: string[]) {
  const proc = spawn(process.execPath, [`apps/runtime/dist/${script}.js`, ...args], {
    env: {
      ...process.env,
      DATABASE_URL: connectionString,
      NODE_ENV: "production",
      SENDOCK_DEV_KEY: randomBytes(32).toString("hex"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [proc.stdout, proc.stderr])
    stream.on("data", (data) => {
      output += data;
    });
  const [code] = await once(proc, "close");
  expect(/sd_[a-zA-Z0-9_-]{43}/.test(output)).toBe(false);
  return code;
}

export async function bootstrap(connectionString: string, org?: string) {
  const dir = await mkdtemp(join(tmpdir(), "sendock-bootstrap-"));
  try {
    const file = join(dir, "secret");
    const args = org ? [org] : [];
    await writeFile(file, "keep");
    expect(await run(connectionString, "bootstrap", [file, ...args])).toBe(1);
    expect(await readFile(file, "utf8")).toBe("keep");
    const paths = [join(dir, "one"), join(dir, "two")];
    const results = await Promise.all(
      paths.map((path) => run(connectionString, "bootstrap", [path, ...args])),
    );
    expect([...results].sort()).toEqual([0, 1]);
    const path = paths[results.indexOf(0)];
    if (!path) throw new Error("Missing credential file");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const token = (await readFile(path, "utf8")).trim();
    expect(/^sd_[a-zA-Z0-9_-]{43}$/.test(token)).toBe(true);
    return { token };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function checkBootstrap(admin: Pool, connectionString: string) {
  const name = `test_${randomBytes(8).toString("hex")}`;
  const url = new URL(connectionString);
  url.pathname = `/${name}`;
  const pool = new Pool({ connectionString: url.href });
  await admin.query(`CREATE DATABASE ${name}`);
  try {
    // Exercise the additive SQL against a populated M2 schema, then roll it back.
    const client = await pool.connect();
    try {
      await client.query("BEGIN; CREATE SCHEMA sendock");
      await client.query(await readFile("packages/database/migrations/0000_sendock.sql", "utf8"));
      const org = crypto.randomUUID();
      const hash = digest(crypto.randomUUID());
      await client.query("INSERT INTO sendock.organizations VALUES ($1,'Old')", [org]);
      await client.query("INSERT INTO sendock.api_keys VALUES ($1,$2,ARRAY['emails:send'],NULL)", [
        hash,
        org,
      ]);
      await client.query("INSERT INTO sendock.domains VALUES ('old.test',$1,now())", [org]);
      await client.query(
        "INSERT INTO sendock.emails(organization_id,sender,subject,body_text) VALUES ($1,'a@OLD.test','legacy','test')",
        [org],
      );
      await client.query(
        await readFile("packages/database/migrations/0001_management.sql", "utf8"),
      );
      await client.query(`
        INSERT INTO sendock.recipients(email_id,position,address)
          SELECT id,0,'recipient@example.test' FROM sendock.emails;
        INSERT INTO sendock.events(recipient_id,status,attempt)
          SELECT id,status,0 FROM sendock.recipients;
        INSERT INTO sendock.outbox(recipient_id) SELECT id FROM sendock.recipients;`);
      await client.query(await readFile("packages/database/migrations/0002_feedback.sql", "utf8"));
      await client.query(await readFile("packages/database/migrations/0003_usage.sql", "utf8"));
      await client.query(await readFile("packages/database/migrations/0004_webhooks.sql", "utf8"));
      await client.query(await readFile("packages/database/migrations/0005_teams.sql", "utf8"));
      await client.query(await readFile("packages/database/migrations/0006_auth.sql", "utf8"));
      await client.query(
        await readFile("packages/database/migrations/0007_suppression_filters.sql", "utf8"),
      );
      await client.query(
        await readFile("packages/database/migrations/0008_recent_emails.sql", "utf8"),
      );
      await client.query(await readFile("packages/database/migrations/0009_retention.sql", "utf8"));
      await client.query(await readFile("packages/database/migrations/0010_contacts.sql", "utf8"));
      await client.query(await readFile("packages/database/migrations/0011_marketing.sql", "utf8"));
      expect(
        (await client.query("SELECT category,amount::int FROM sendock.usage_daily")).rows,
      ).toEqual([{ category: "accepted", amount: 1 }]);
      expect(
        (
          await client.query(
            `SELECT 1 FROM sendock.emails e
        JOIN sendock.domains d ON e.domain_id=d.id AND e.organization_id=d.organization_id
        JOIN sendock.api_keys k ON k.organization_id=e.organization_id
        JOIN sendock.recipients r ON r.email_id=e.id
        JOIN sendock.events h ON h.recipient_id=r.id
        JOIN sendock.outbox o ON o.recipient_id=r.id
        WHERE d.verified_at IS NOT NULL AND k.digest=$1 AND k.prefix IS NULL
          AND k.permissions=ARRAY['emails:send'] AND h.public_id IS NOT NULL AND h.status='accepted'`,
            [hash],
          )
        ).rowCount,
      ).toBe(1);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    await Promise.all([migrateDatabase(pool), migrateDatabase(pool)]);
    const first = await bootstrap(url.href);
    const identity = await postgresDatabase(pool).findKey(digest(first.token));
    expect(identity?.permissions).toEqual(
      expect.arrayContaining([
        "keys:manage",
        "suppressions:manage",
        "domains:provision",
        "usage:read",
        "webhooks:manage",
      ]),
    );
    if (!identity) throw new Error("missing admin");
    const org = identity.organizationId;
    for (const action of ["suspend", "restore"]) {
      expect(await run(url.href, "policy", [org, "test-operator", action])).toBe(0);
      expect(
        (await pool.query("SELECT suspended FROM sendock.organizations WHERE id=$1", [org])).rows[0]
          .suspended,
      ).toBe(action === "suspend");
    }
    expect((await pool.query("SELECT id FROM sendock.organizations")).rowCount).toBe(1);
    expect((await pool.query("SELECT id FROM sendock.api_keys")).rowCount).toBe(1);
    expect(await run(connectionString, "seed", [])).not.toBe(0);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
  }
}
