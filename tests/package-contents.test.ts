import assert from "node:assert/strict";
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
