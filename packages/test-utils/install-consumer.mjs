import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

/** Reuse npm ci's exact SDK dependency closure and cache, without installing a
 * local SDK source directory (which can run its development prepare hook).
 * The consumer still installs the real packed public package out of tree. */
export function installConsumer({ repoRoot, dir, tarball, packageDir, npmCli, extraPackages = [] }) {
  const rootLock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  const packages = {};
  function include(location) {
    if (packages[location]) return;
    const entry = rootLock.packages[location];
    if (!entry) throw Error(`Missing locked dependency ${location}`);
    packages[location] = entry;
    for (const name of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) {
      let parent = location, resolved;
      while (parent) {
        const candidate = `${parent}/node_modules/${name}`;
        if (rootLock.packages[candidate]) { resolved = candidate; break; }
        parent = posix.dirname(parent);
        if (parent === ".") break;
      }
      resolved ??= `node_modules/${name}`;
      include(resolved);
    }
  }
  include("node_modules/@stellar/stellar-sdk");
  const dependencies = {
    [manifest.name]: `file:${tarball}`,
    "@stellar/stellar-sdk": rootLock.packages["node_modules/@stellar/stellar-sdk"].version,
  };
  for (const name of extraPackages) {
    const location = `node_modules/${name}`;
    include(location);
    dependencies[name] = rootLock.packages[location].version;
  }
  packages[`node_modules/${manifest.name}`] = { version: manifest.version, resolved: `file:${tarball}`, peerDependencies: manifest.peerDependencies };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "consumer", private: true, dependencies }));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ name: "consumer", lockfileVersion: 3, requires: true,
    packages: { "": { name: "consumer", dependencies }, ...packages } }));
  execFileSync(process.execPath, [npmCli, "ci", "--offline", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund"], { cwd: dir, stdio: "pipe" });
}
