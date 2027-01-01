import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

process.chdir(import.meta.dirname);
const destination = resolve("dist");
const stage = resolve("dist/package");
const packages = resolve("../../packages");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = json("package.json");
const modules = [
  "core",
  "contracts",
  "database",
  "express",
  "dashboard-api",
  "worker",
  "queue",
  "provider-smtp",
  "provider-ses",
];
execFileSync(
  resolve("../../node_modules/.bin/tsc"),
  ["-b", ...modules.map((name) => resolve(packages, name))],
  { stdio: "inherit" },
);
const { devDependencies } = json("../../package.json");
manifest.dependencies = {
  "@types/express": devDependencies["@types/express"],
  "@types/pg": devDependencies["@types/pg"],
};
manifest.exports = {};
rmSync(stage, { recursive: true, force: true });
for (const name of modules) {
  const dir = `${packages}/${name}`;
  const pkg = json(`${dir}/package.json`);
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    if (dep.startsWith("@sendock/") && modules.includes(dep.slice("@sendock/".length))) continue;
    if (version.startsWith("workspace:")) throw new Error(`Missing internal dependency: ${dep}`);
    if (dep.startsWith("@aws-sdk/")) {
      manifest.peerDependencies[dep] = version;
      manifest.peerDependenciesMeta[dep] = { optional: true };
      continue;
    }
    if (manifest.dependencies[dep] && manifest.dependencies[dep] !== version)
      throw new Error(`Conflicting dependency: ${dep}`);
    manifest.dependencies[dep] = version;
  }
  for (const [subpath, entry] of Object.entries(pkg.exports)) {
    const key = name === "core" ? "." : `./${name}${subpath.slice(1)}`;
    manifest.exports[key] = {
      types: `./${name}/${entry.types.slice(2)}`,
      import: `./${name}/${entry.import.slice(2)}`,
    };
  }
  // Preserve dist/ relative to database/migrations. Only ship outputs for current sources.
  mkdirSync(`${stage}/${name}/dist`, { recursive: true });
  for (const source of readdirSync(`${dir}/src`)) {
    if (
      !source.endsWith(".ts") ||
      (name === "contracts" && ["generate.ts", "dashboard-spec.ts"].includes(source))
    )
      continue;
    for (const suffix of [".js", ".d.ts"]) {
      const file = source.slice(0, -3) + suffix;
      const output = readFileSync(`${dir}/dist/${file}`, "utf8").replace(
        /(?<=from |import\()"@sendock\/([\w-]+)"/g,
        '"../../$1/dist/index.js"',
      );
      if (output.includes("@sendock/")) throw new Error(`Unresolved workspace reference: ${file}`);
      writeFileSync(`${stage}/${name}/dist/${file}`, output);
    }
  }
}
const migrations = "database/migrations";
mkdirSync(`${stage}/${migrations}/meta`, { recursive: true });
const journal = `${migrations}/meta/_journal.json`;
copyFileSync(`${packages}/${journal}`, `${stage}/${journal}`);
for (const { tag } of json(`${packages}/${journal}`).entries)
  copyFileSync(`${packages}/${migrations}/${tag}.sql`, `${stage}/${migrations}/${tag}.sql`);
copyFileSync("../../LICENSE", `${stage}/LICENSE`);
copyFileSync("README.md", `${stage}/README.md`);
writeFileSync(`${stage}/package.json`, JSON.stringify(manifest, null, 2));
console.log(
  execFileSync("npm", ["pack", "--silent", "--pack-destination", destination], {
    cwd: stage,
    encoding: "utf8",
  }).trim(),
);
