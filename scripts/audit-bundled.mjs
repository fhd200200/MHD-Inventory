// Audits the npm packages the build copies into dist/ (dist/bundled.json, written by
// scripts/build.mjs). They are devDependencies, so `npm audit --omit=dev` does not see them,
// yet they ship inside the plugin. Fails on a high or critical advisory, unless it is listed
// below with the reason it does not reach the plugin.
//
// Usage: npm run build && node scripts/audit-bundled.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const FAIL_AT = new Set(["high", "critical"]);

/** Advisories known not to reach the plugin, by id; remove each one once a fix ships. */
const ALLOWED = {
  // unzipper (Zip Slip, <= 0.12.4) comes with exceljs 4.4.0, the latest release, for reading
  // .xlsx files. The plugin only writes workbooks (exports); it never opens a zip or an
  // uploaded workbook, so no archive entry is ever extracted to disk.
  "GHSA-2756-j7rr-9464": "unzipper: exceljs reads zips with it; the plugin only writes .xlsx",
};

const bundled = JSON.parse(readFileSync("dist/bundled.json", "utf8"));
const folders = new Set(bundled.map((p) => p.path));

let report;
try {
  report = execFileSync("npm", ["audit", "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
} catch (error) {
  // npm audit exits non-zero when it finds anything; the report is still on stdout.
  report = error.stdout;
  if (!report) throw error;
}
const vulnerabilities = JSON.parse(report).vulnerabilities ?? {};

const failures = [];
const allowed = [];
for (const [name, vulnerability] of Object.entries(vulnerabilities)) {
  const shipped = vulnerability.nodes.filter((node) => folders.has(node));
  if (!shipped.length) continue;
  // Only the package's own advisories: one it gets from a dependency is reported for that
  // dependency, which is checked by itself when it is bundled.
  for (const advisory of vulnerability.via) {
    if (typeof advisory === "string" || !FAIL_AT.has(advisory.severity)) continue;
    const id = advisory.url.split("/").pop();
    const line = `${name} ${advisory.range} (${shipped.join(", ")}): ${advisory.severity}, ${id} ${advisory.title}`;
    (ALLOWED[id] ? allowed : failures).push(
      ALLOWED[id] ? `${line}\n    allowed: ${ALLOWED[id]}` : line,
    );
  }
}

console.log(`Audited ${folders.size} bundled packages.`);
for (const line of allowed) console.log(`Allowed  ${line}`);
for (const line of failures) console.error(`Failed   ${line}`);
if (failures.length) process.exit(1);
