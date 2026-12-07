// Packs the plugin for NocoBase's Plugin Manager ("Add plugin" → upload):
//   release/mhd-plugin-inventory-<version>.tgz  and  <same>.tgz.sha256
// Builds first, then checks that the archive holds what NocoBase loads (and no
// source maps, which would publish the source code).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

execFileSync("npm", ["run", "build"], { stdio: "inherit" });

const outDir = "release";
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir);
const [packed] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", outDir]));
const tgz = join(outDir, packed.filename);

const entries = run("tar", ["-tzf", tgz]).split("\n").filter(Boolean);
const required = [
  "package/package.json",
  "package/server.js",
  "package/client.js",
  "package/client-v2.js",
  "package/dist/server/index.js",
  // Without this file the whole NocoBase application fails to load.
  "package/dist/client/index.js",
  "package/dist/client-v2/index.js",
  // Read by the Plugin Manager's dependency check: without it the plugin shows as incompatible.
  "package/dist/externalVersion.js",
];
const missing = required.filter((f) => !entries.includes(f));
const maps = entries.filter((f) => f.endsWith(".map"));
if (missing.length || maps.length) {
  console.error({ missing, maps });
  process.exit(1);
}

const sha256 = createHash("sha256").update(readFileSync(tgz)).digest("hex");
writeFileSync(`${tgz}.sha256`, `${sha256}  ${packed.filename}\n`);
console.log(
  `${tgz}\n${(packed.size / 1024).toFixed(0)} kB, ${entries.length} files\nsha256 ${sha256}`,
);
