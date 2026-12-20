#!/usr/bin/env node
/**
 * Builds, tests, packs, and verifies release tarballs + SHA-256 checksums for
 * `packages/verifier` and `packages/checkout`.
 *
 * Uses `src/lib/release/package-contents.ts` as the single source of truth for
 * packed-file and changelog checks. Never publishes to npm or creates a public release.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
function findRepoRoot(startDir) {
  let dir = startDir;
  while (!fs.existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return startDir;
    dir = parent;
  }
  return dir;
}
const repoRoot = findRepoRoot(path.resolve(path.dirname(scriptPath), ".."));

async function loadReleaseChecks() {
  const compiled = path.join(repoRoot, ".test-build/src/lib/release/package-contents.js");
  if (!fs.existsSync(compiled)) {
    execFileSync("npx", ["tsc", "-p", "tsconfig.test.json"], { cwd: repoRoot, stdio: "inherit" });
  }
  const mod = await import(pathToFileURL(compiled).href);
  return mod.default ?? mod;
}

export async function verifyAndPackPackage({
  packageDir,
  outDir,
  skipBuild = false,
}) {
  const checks = await loadReleaseChecks();
  const absDir = path.resolve(packageDir);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const pkgJsonPath = path.join(absDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  const changelogPath = path.join(absDir, "CHANGELOG.md");
  if (!fs.existsSync(changelogPath)) {
    throw new Error(`${pkg.name}: CHANGELOG.md is missing in ${absDir}.`);
  }
  const changelogCheck = checks.checkChangelog(pkg.version, fs.readFileSync(changelogPath, "utf8"));
  if (!changelogCheck.ok) {
    throw new Error(`${pkg.name} changelog check failed:\n- ${changelogCheck.problems.join("\n- ")}`);
  }

  if (!skipBuild) {
    execFileSync("npm", ["run", "build"], { cwd: absDir, stdio: "inherit" });
  }

  const packStdout = execFileSync("npm", ["pack", "--json", "--pack-destination", absOut], {
    cwd: absDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const packed = JSON.parse(packStdout);
  const entry = Array.isArray(packed) ? packed[0] : packed;
  if (!entry || typeof entry.filename !== "string" || !Array.isArray(entry.files)) {
    throw new Error(`${pkg.name}: unexpected npm pack --json output.`);
  }

  const filePaths = entry.files.map((item) => item.path);
  const filesCheck = checks.checkPackedFiles(filePaths);
  const tarballPath = path.join(absOut, entry.filename);

  if (!filesCheck.ok) {
    if (fs.existsSync(tarballPath)) fs.unlinkSync(tarballPath);
    throw new Error(`${pkg.name} packed-file check failed:\n- ${filesCheck.problems.join("\n- ")}`);
  }

  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(tarballPath)).digest("hex");
  const checksum = checks.checksumLine(sha256, entry.filename);

  return {
    name: pkg.name,
    version: pkg.version,
    filename: entry.filename,
    tarballPath,
    files: filePaths,
    sha256,
    checksum,
  };
}

export async function buildAllPackageReleases({ outDir = path.join(repoRoot, "release-artifacts") } = {}) {
  const absOut = path.resolve(outDir);
  fs.rmSync(absOut, { recursive: true, force: true });
  fs.mkdirSync(absOut, { recursive: true });

  const packages = [
    path.join(repoRoot, "packages/verifier"),
    path.join(repoRoot, "packages/checkout"),
  ];

  const results = [];
  for (const packageDir of packages) {
    results.push(await verifyAndPackPackage({ packageDir, outDir: absOut }));
  }

  const checksumsPath = path.join(absOut, "SHA256SUMS.txt");
  fs.writeFileSync(checksumsPath, results.map((r) => r.checksum).join("\n") + "\n", "utf8");
  return { outDir: absOut, checksumsPath, results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const outArgIndex = process.argv.indexOf("--out-dir");
  const outDir = outArgIndex !== -1 && process.argv[outArgIndex + 1]
    ? process.argv[outArgIndex + 1]
    : path.join(repoRoot, "release-artifacts");

  buildAllPackageReleases({ outDir })
    .then(({ outDir: finalDir, results }) => {
      console.log(`Built and verified ${results.length} package release artifact(s) in ${finalDir}:`);
      for (const item of results) {
        console.log(`  ${item.checksum}`);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
