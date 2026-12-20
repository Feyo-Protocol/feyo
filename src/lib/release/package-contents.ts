/**
 * Release checks for the developer packages (`packages/verifier`, `packages/checkout`).
 * Pure functions, so a release script can pass in `npm pack --json` output and the changelog text.
 * Nothing here publishes anything.
 */

export interface PackageCheckResult {
  ok: boolean;
  problems: string[];
}

/** Files every package may contain. Anything else, including tests and secrets, fails the check. */
const ALLOWED = [/^package\.json$/, /^README\.md$/, /^LICENSE$/, /^CHANGELOG\.md$/, /^dist\/.+\.(?:js|d\.ts|js\.map|d\.ts\.map)$/];
const FORBIDDEN = [/(^|\/)tests?\//, /\.test\./, /(^|\/)\.env/, /\.(?:pem|key)$/, /(^|\/)id_rsa/, /(^|\/)node_modules\//];

export function checkPackedFiles(files: readonly string[], allowed: readonly RegExp[] = ALLOWED): PackageCheckResult {
  const problems: string[] = [];
  for (const file of files) {
    if (FORBIDDEN.some((pattern) => pattern.test(file))) problems.push(`Forbidden file in package: ${file}`);
    else if (!allowed.some((pattern) => pattern.test(file))) problems.push(`Unexpected file in package: ${file}`);
  }
  if (!files.includes("package.json")) problems.push("package.json is missing from the package.");
  if (!files.some((file) => file.startsWith("dist/") && file.endsWith(".d.ts"))) problems.push("No type declarations (dist/*.d.ts) in the package.");
  return { ok: problems.length === 0, problems };
}

/** A version change needs a matching `## <version>` heading in the changelog. */
export function checkChangelog(version: string, changelog: string): PackageCheckResult {
  const problems: string[] = [];
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) problems.push(`Invalid version: ${version}`);
  else {
    const escaped = version.replace(/[.+*?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`^##\\s+\\[?${escaped}\\]?(?:\\s|$)`, "m").test(changelog)) problems.push(`CHANGELOG.md has no entry for version ${version}.`);
  }
  return { ok: problems.length === 0, problems };
}

/** SHA-256 lines in `sha256sum` format, so a maintainer can compare packed files. */
export function checksumLine(hexDigest: string, fileName: string): string {
  if (!/^[0-9a-f]{64}$/.test(hexDigest)) throw new Error("Not a SHA-256 digest.");
  return `${hexDigest}  ${fileName}`;
}
