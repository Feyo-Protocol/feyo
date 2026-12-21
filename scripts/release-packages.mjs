#!/usr/bin/env node
/**
 * Packs the developer packages, checks their contents and changelog, and writes SHA256SUMS.
 * It never publishes. Build the packages first.
 *
 * Usage: node scripts/release-packages.mjs --out <folder> [package folder ...]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Node 22.18 and newer load this file directly: it has types, but no other TypeScript syntax.
import { checkChangelog, checkPackedFiles, checksumLine } from "../src/lib/release/package-contents.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
if (outIndex < 0 || !args[outIndex + 1]) throw new Error("Usage: node scripts/release-packages.mjs --out <folder> [package folder ...]");
const [, outValue] = args.splice(outIndex, 2);
const out = path.resolve(outValue);
const folders = args.length > 0 ? args.map((folder) => path.resolve(folder)) : ["packages/verifier", "packages/checkout"].map((folder) => path.join(root, folder));

// An old file here could be uploaded next to the new ones.
if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`The output folder is not empty: ${out}`);
mkdirSync(out, { recursive: true });

const npm = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ["npm"];
const problems = [];
const checksums = [];
for (const folder of folders) {
  const { name, version } = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  const changelog = path.join(folder, "CHANGELOG.md");
  const [packed] = JSON.parse(execFileSync(npm[0], [...npm.slice(1), "pack", "--json", "--ignore-scripts", "--pack-destination", out], { cwd: folder, encoding: "utf8" }));
  const found = [
    ...checkPackedFiles(packed.files.map((file) => file.path)).problems,
    ...checkChangelog(version, existsSync(changelog) ? readFileSync(changelog, "utf8") : "").problems,
  ];
  problems.push(...found.map((problem) => `${name}: ${problem}`));
  checksums.push(checksumLine(createHash("sha256").update(readFileSync(path.join(out, packed.filename))).digest("hex"), packed.filename));
  console.log(`${found.length === 0 ? "ok" : "FAILED"}  ${name} ${version}  ${packed.files.length} files  ${packed.filename}`);
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  writeFileSync(path.join(out, "SHA256SUMS"), checksums.join("\n") + "\n");
}
