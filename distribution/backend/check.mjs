import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const read = (path) => readFileSync(path, "utf8");
const root = resolve(import.meta.dirname, "../..");
const { devDependencies } = JSON.parse(read(join(root, "package.json")));
const { version } = JSON.parse(read(join(import.meta.dirname, "package.json")));
const archive = `sendock-backend-${version}.tgz`;
for (const manager of ["npm", "bun"]) {
  const cwd = mkdtempSync(join(tmpdir(), "sendock-backend-"));
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, stdio: "inherit", timeout: 120000 });
  try {
    copyFileSync(join(import.meta.dirname, "dist", archive), join(cwd, archive));
    const dependencies = {
      "@sendock/backend": `file:./${archive}`,
      express: devDependencies.express,
      pg: devDependencies.pg,
    };
    if (manager === "npm")
      for (const client of ["@aws-sdk/client-sesv2", "@aws-sdk/client-sqs"])
        dependencies[client] = devDependencies[client];
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ private: true, type: "module", dependencies }),
    );
    if (manager === "npm") {
      run("npm", "install", "--package-lock-only", "--no-audit", "--no-fund", "--ignore-scripts");
      run("npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund");
    } else {
      run("bun", "install", "--lockfile-only", "--ignore-scripts");
      run("bun", "install", "--frozen-lockfile", "--ignore-scripts");
    }
    const installed = join(cwd, "node_modules/@sendock/backend");
    const manifest = read(join(installed, "package.json"));
    assert(!manifest.includes("workspace:"));
    assert.equal(read(join(installed, "LICENSE")), read(join(root, "LICENSE")));
    const journal = "database/migrations/meta/_journal.json";
    const entries = JSON.parse(read(join(root, "packages", journal))).entries;
    for (const file of [journal, ...entries.map(({ tag }) => `database/migrations/${tag}.sql`)])
      assert.equal(read(join(installed, file)), read(join(root, "packages", file)));
    const { exports } = JSON.parse(manifest);
    for (const { types } of Object.values(exports)) assert(read(join(installed, types)).length > 0);
    const imports = Object.keys(exports)
      .filter((key) => manager === "npm" || !key.includes("provider-ses"))
      .map((key) => `import '@sendock/backend${key.slice(1)}';`)
      .join("\n");
    writeFileSync(
      join(cwd, "host.ts"),
      `${imports}
import express from 'express';
import {Pool} from 'pg';
import {createSendock} from '@sendock/backend';
import {postgresDatabase, migrateDatabase, schemaCheck} from '@sendock/backend/database';
import {expressAdapter} from '@sendock/backend/express';
import {once} from 'node:events';
import assert from 'node:assert/strict';
assert.equal(typeof migrateDatabase,'function');
assert.equal(typeof schemaCheck(),'function');
const pool=new Pool();
const app=express();
app.use('/v1',expressAdapter(createSendock({database:postgresDatabase(pool)})));
const server=app.listen(0,'127.0.0.1');
try {
 await once(server,'listening');
 const addr=server.address();
 assert(addr && typeof addr!=='string');
 const response=await fetch('http://127.0.0.1:'+addr.port+'/v1/domains');
 assert.equal(response.status,401);
} finally {server.close();await pool.end()}
`,
    );
    run(
      join(root, "node_modules/.bin/tsc"),
      "--ignoreConfig",
      "--module",
      "NodeNext",
      "--target",
      "ES2024",
      "--strict",
      "--skipLibCheck",
      "host.ts",
    );
    run(manager === "npm" ? process.execPath : "bun", "host.js");
    console.log(
      `Verified isolated ${manager} install, migrations, declarations and Express mount.`,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
