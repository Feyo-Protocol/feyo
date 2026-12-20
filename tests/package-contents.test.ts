import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkChangelog, checkPackedFiles, checksumLine } from "../src/lib/release/package-contents";

const good = ["package.json", "README.md", "dist/index.js", "dist/index.d.ts"];

test("a package with only expected files passes", () => {
  assert.deepEqual(checkPackedFiles(good), { ok: true, problems: [] });
});

test("an unexpected file, a test file or a secret fails with its name", () => {
  const extra = checkPackedFiles([...good, "notes.txt"]);
  assert.equal(extra.ok, false);
  assert.match(extra.problems[0], /Unexpected file in package: notes\.txt/);
  assert.match(checkPackedFiles([...good, "test/package.test.mjs"]).problems[0], /Forbidden/);
  assert.match(checkPackedFiles([...good, ".env"]).problems[0], /Forbidden/);
  assert.match(checkPackedFiles([...good, "dist/private.key"]).problems[0], /Forbidden/);
});

test("missing types or package.json fail", () => {
  assert.match(checkPackedFiles(["package.json", "dist/index.js"]).problems.join(), /type declarations/);
  assert.match(checkPackedFiles(["dist/index.d.ts"]).problems.join(), /package\.json is missing/);
});

test("a version without a changelog entry fails and one with an entry passes", () => {
  const changelog = "# Changelog\n\n## 0.2.0\n\n- Added things.\n\n## [0.1.0] - 2026-01-01\n";
  assert.equal(checkChangelog("0.2.0", changelog).ok, true);
  assert.equal(checkChangelog("0.1.0", changelog).ok, true);
  assert.match(checkChangelog("0.3.0", changelog).problems[0], /no entry for version 0\.3\.0/);
  assert.match(checkChangelog("0.2", changelog).problems[0], /Invalid version/);
  assert.equal(checkChangelog("0.2.0", "## 0.2.01\n").ok, false);
});

test("checksum lines use the sha256sum format", () => {
  assert.equal(checksumLine("a".repeat(64), "pkg.tgz"), `${"a".repeat(64)}  pkg.tgz`);
  assert.throws(() => checksumLine("xyz", "pkg.tgz"));
});

test("SDK API reference docs match TypeScript exports and document every status guarantee", async () => {
  const { generateAllApiDocs } = await import("../scripts/generate-sdk-api-docs.mjs");
  const { stale, generated } = generateAllApiDocs({ check: true });
  assert.deepEqual(stale, [], "generated SDK API reference docs must match committed MDX pages");
  assert.equal(generated.length, 2);

  const verifierMdx = await readFile("src/app/docs/api/verifier/page.mdx", "utf8");
  for (const status of ["verified", "not_found", "failed", "mismatched", "invalid_request", "unavailable", "malformed"]) {
    assert.ok(verifierMdx.includes(`\`${status}\``), `verifier docs must document status ${status}`);
  }
  assert.match(verifierMdx, /What it proves \| What it does not prove/);

  const checkoutMdx = await readFile("src/app/docs/api/checkout/page.mdx", "utf8");
  for (const status of ["waiting", "possible_match_found", "expired"]) {
    assert.ok(checkoutMdx.includes(`\`${status}\``), `checkout docs must document status ${status}`);
  }
  assert.match(checkoutMdx, /Does NOT prove an order or invoice is paid/);
});

test("release workflow uses pinned SHAs, read-only permissions, no secrets, and never publishes", async () => {
  const workflow = await readFile(".github/workflows/package-release-artifacts.yml", "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /contents:\s*read/);
  assert.doesNotMatch(workflow, /npm\s+publish/i);
  assert.doesNotMatch(workflow, /secrets\./);
  const usesLines = workflow.match(/uses:\s*\S+/g) ?? [];
  assert.ok(usesLines.length >= 3);
  for (const line of usesLines) {
    assert.match(line, /@[0-9a-f]{40}$/, `action must be pinned to a full commit SHA: ${line}`);
  }
});

test("release packer fails on missing changelog entry or unexpected packed file", async () => {
  const { verifyAndPackPackage } = await import("../scripts/build-package-releases.mjs");
  const base = await mkdtemp(join(tmpdir(), "feyo-release-check-"));
  const outDir = join(base, "out");
  try {
    // Missing changelog entry for version 1.2.3
    const pkgMissingChangelog = join(base, "pkg-missing-changelog");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(pkgMissingChangelog, "dist"), { recursive: true });
    await writeFile(
      join(pkgMissingChangelog, "package.json"),
      JSON.stringify({ name: "@feyo/test-pkg", version: "1.2.3", files: ["dist/**", "README.md", "CHANGELOG.md"] }),
    );
    await writeFile(join(pkgMissingChangelog, "README.md"), "# Test\n");
    await writeFile(join(pkgMissingChangelog, "CHANGELOG.md"), "# Changelog\n\n## 1.0.0\n\n- Old.\n");
    await writeFile(join(pkgMissingChangelog, "dist/index.js"), "export {};\n");
    await writeFile(join(pkgMissingChangelog, "dist/index.d.ts"), "export {};\n");

    await assert.rejects(
      () => verifyAndPackPackage({ packageDir: pkgMissingChangelog, outDir, skipBuild: true }),
      /CHANGELOG\.md has no entry for version 1\.2\.3/,
    );

    // Unexpected file included in package
    const pkgUnexpectedFile = join(base, "pkg-unexpected-file");
    mkdirSync(join(pkgUnexpectedFile, "dist"), { recursive: true });
    await writeFile(
      join(pkgUnexpectedFile, "package.json"),
      JSON.stringify({ name: "@feyo/test-pkg", version: "1.2.3", files: ["dist/**", "README.md", "CHANGELOG.md", "notes.txt"] }),
    );
    await writeFile(join(pkgUnexpectedFile, "README.md"), "# Test\n");
    await writeFile(join(pkgUnexpectedFile, "CHANGELOG.md"), "# Changelog\n\n## 1.2.3\n\n- Entry.\n");
    await writeFile(join(pkgUnexpectedFile, "notes.txt"), "unexpected\n");
    await writeFile(join(pkgUnexpectedFile, "dist/index.js"), "export {};\n");
    await writeFile(join(pkgUnexpectedFile, "dist/index.d.ts"), "export {};\n");

    await assert.rejects(
      () => verifyAndPackPackage({ packageDir: pkgUnexpectedFile, outDir, skipBuild: true }),
      /Unexpected file in package: notes\.txt/,
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
