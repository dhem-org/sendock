import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { dependencies } from "./package.json";

process.chdir(import.meta.dirname);
const destination = resolve("dist");
for (const tool of ["cli", "mcp"]) {
  const dir = `${destination}/${tool}`;
  mkdirSync(dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(`${tool}/package.json`, "utf8"));
  const entry = `${dir}/${tool}.js`;
  copyFileSync("LICENSE", `${dir}/LICENSE`);
  if (tool === "cli") {
    execFileSync("bun", ["build", "dist/cli.js", "--target=node", "--outfile", entry]);
    copyFileSync("../../sdk/node/LICENSE", `${dir}/SDK-LICENSE`);
  } else {
    for (const name of ["mcp.js", "guides.json", "openapi.json"])
      copyFileSync(`dist/${name}`, `${dir}/${name}`);
    copyFileSync("../../docs/LICENSE", `${dir}/DOCS-LICENSE`);
    manifest.dependencies = {
      "@modelcontextprotocol/sdk": dependencies["@modelcontextprotocol/sdk"],
      zod: dependencies.zod,
    };
  }
  writeFileSync(entry, `#!/usr/bin/env node\n${readFileSync(entry, "utf8")}`);
  chmodSync(entry, 0o755);
  writeFileSync(`${dir}/package.json`, JSON.stringify(manifest, null, 2));
  copyFileSync(`${tool}/README.md`, `${dir}/README.md`);
  const archive = execFileSync("npm", ["pack", "--silent", "--pack-destination", destination], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
  console.log(`apps/tools/dist/${archive}`);
}
