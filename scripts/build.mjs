// Builds the plugin:
//   dist/server/index.js     CommonJS, NocoBase packages external, other dependencies bundled.
//   dist/client/index.js     Plugin for the main application (`@nocobase/client`), which in
//                            NocoBase 2.x hosts the flow-engine pages and loads every plugin.
//   dist/client-v2/index.js  Plugin for the standalone client-v2 application.
//   dist/bundled.json        The npm packages copied into these files, for the audit
//                            (scripts/audit-bundled.mjs).
// Both are AMD modules for NocoBase's RequireJS loader; the libraries the host shares
// (React, antd, flow-engine…) are external.
import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";

const minify = !process.argv.includes("--dev");

/** Modules the NocoBase client provides to plugins (client-v2 `utils/globalDeps`). */
const HOST_MODULES = [
  "react",
  "react-dom",
  "react/jsx-runtime",
  "react-router",
  "react-router-dom",
  "antd",
  "@ant-design/icons",
  "@ant-design/cssinjs",
  "antd-style",
  "i18next",
  "react-i18next",
  "@formily/antd-v5",
  "@formily/core",
  "@formily/react",
  "@formily/reactive",
  "@formily/shared",
  "@nocobase/utils",
  "@nocobase/utils/client",
  "@nocobase/client-v2",
  "@nocobase/flow-engine",
  "@nocobase/evaluators",
  "@nocobase/evaluators/client",
  "@dnd-kit/core",
  "@dnd-kit/sortable",
  "@ctrl/tinycolor",
  "ahooks",
  "axios",
  "dayjs",
  "lodash",
  "@emotion/css",
  "file-saver",
];

const banner = `/* MHD Inventory — built ${new Date().toISOString().slice(0, 10)} */`;

/** Bare package name of an import: "react/jsx-runtime" → "react", "@a/b/c" → "@a/b". */
const packageOf = (path) =>
  path
    .split("/")
    .slice(0, path.startsWith("@") ? 2 : 1)
    .join("/");

/**
 * Folders of the npm packages a bundle copies in, from esbuild's metafile:
 * "node_modules/exceljs/node_modules/uuid/dist/index.js" → "node_modules/exceljs/node_modules/uuid".
 */
function bundledOf(metafile) {
  const folders = new Set();
  for (const path of Object.keys(metafile.inputs)) {
    const at = path.lastIndexOf("node_modules/");
    if (at < 0) continue;
    const rest = path.slice(at + "node_modules/".length);
    folders.add(path.slice(0, at) + "node_modules/" + packageOf(rest));
  }
  return folders;
}

/** dist/bundled.json: name, version and folder of every package the bundles copy in. */
async function writeBundled(folders) {
  const packages = [];
  for (const folder of [...new Set(folders)].sort()) {
    const pkg = JSON.parse(await readFile(`${folder}/package.json`, "utf8"));
    packages.push({ name: pkg.name, version: pkg.version, path: folder });
  }
  await writeFile("dist/bundled.json", `${JSON.stringify(packages, null, 2)}\n`);
}

/** External packages the bundle imports, from esbuild's metafile. */
function externalsOf(metafile) {
  const used = new Set();
  for (const input of Object.values(metafile.inputs)) {
    for (const imported of input.imports) {
      if (
        imported.external &&
        !imported.path.startsWith("<") &&
        !imported.path.startsWith("node:") &&
        !builtinModules.includes(imported.path)
      ) {
        used.add(imported.path);
      }
    }
  }
  return used;
}

async function buildServer() {
  const result = await build({
    entryPoints: ["src/server/index.ts"],
    outfile: "dist/server/index.js",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    sourcemap: true,
    metafile: true,
    external: ["@nocobase/*", "sequelize"],
    banner: { js: banner },
    logLevel: "info",
  });
  return { imports: externalsOf(result.metafile), bundled: bundledOf(result.metafile) };
}

/**
 * esbuild has no AMD output: bundle as CommonJS, then wrap it in an anonymous
 * `define(deps, factory)` whose `require` returns the host's shared modules.
 */
async function buildClient(entry, outfile, host) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "browser",
    format: "cjs",
    target: "es2020",
    jsx: "automatic",
    minify,
    metafile: true,
    external: host,
    logLevel: "info",
  });
  const used = externalsOf(result.metafile);
  const unknown = [...used].filter((name) => !host.includes(name));
  if (unknown.length) throw new Error(`Not provided by the host: ${unknown.join(", ")}`);
  const deps = [...used].sort();
  const code = result.outputFiles[0].text;
  const wrapped = `${banner}
define(${JSON.stringify(deps)}, function () {
  var __deps = {};
  var __args = arguments;
  ${JSON.stringify(deps)}.forEach(function (name, i) { __deps[name] = __args[i]; });
  var require = function (name) {
    if (!(name in __deps)) throw new Error("MHD Inventory: missing module " + name);
    return __deps[name];
  };
  var module = { exports: {} };
  var exports = module.exports;
${code}
  return module.exports;
});
`;
  await mkdir(outfile.slice(0, outfile.lastIndexOf("/")), { recursive: true });
  await writeFile(outfile, wrapped);
  return { imports: used, bundled: bundledOf(result.metafile) };
}

/**
 * dist/externalVersion.js: the version of every host package the plugin was built
 * against. The Plugin Manager's dependency check reads it, and without it reports the
 * plugin as incompatible (with an empty table).
 */
async function writeExternalVersion(imports) {
  const versions = {};
  for (const name of [...new Set([...imports].map(packageOf))].sort()) {
    const pkg = JSON.parse(await readFile(`node_modules/${name}/package.json`, "utf8"));
    versions[name] = pkg.version;
  }
  await writeFile(
    "dist/externalVersion.js",
    `module.exports = ${JSON.stringify(versions, null, 2)};\n`,
  );
}

await rm("dist", { recursive: true, force: true });
const built = await Promise.all([
  buildServer(),
  // The main application (NocoBase 2.x "/admin"), which hosts flow-engine pages.
  buildClient("src/client/index.tsx", "dist/client/index.js", [
    ...HOST_MODULES,
    "@nocobase/client",
  ]),
  // The standalone client-v2 application.
  buildClient("src/client-v2/index.tsx", "dist/client-v2/index.js", HOST_MODULES),
]);
await writeExternalVersion(built.flatMap((b) => [...b.imports]));
await writeBundled(built.flatMap((b) => [...b.bundled]));
