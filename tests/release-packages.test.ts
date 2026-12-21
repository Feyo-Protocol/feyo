import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "feyo-release-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));
let count = 0;

/** Packs a small fixture package with the real script. Nothing is downloaded or published. */
function release(files: Record<string, string>) {
  const folder = path.join(work, `package-${++count}`);
  const out = path.join(work, `out-${count}`);
  const all = { "package.json": JSON.stringify({ name: "fixture", version: "1.2.3" }), "dist/index.js": "", "dist/index.d.ts": "", ...files };
  for (const [name, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
  return { out, ...spawnSync(process.execPath, ["scripts/release-packages.mjs", "--out", out, folder], { encoding: "utf8" }) };
}

test("a correct package is packed with a matching checksum", () => {
  const { out, status, stderr } = release({ "CHANGELOG.md": "# Changelog\n\n## 1.2.3\n" });
  assert.equal(status, 0, stderr);
  const digest = createHash("sha256").update(fs.readFileSync(path.join(out, "fixture-1.2.3.tgz"))).digest("hex");
  assert.equal(fs.readFileSync(path.join(out, "SHA256SUMS"), "utf8"), `${digest}  fixture-1.2.3.tgz\n`);
});

test("an unexpected file fails and writes no checksums", () => {
  const { out, status, stderr } = release({ "CHANGELOG.md": "## 1.2.3\n", "notes.txt": "x" });
  assert.equal(status, 1);
  assert.match(stderr, /Unexpected file in package: notes\.txt/);
  assert.equal(fs.existsSync(path.join(out, "SHA256SUMS")), false);
});

test("a missing changelog or changelog entry fails", () => {
  for (const files of [{}, { "CHANGELOG.md": "## 1.2.2\n" }]) {
    const { status, stderr } = release(files as Record<string, string>);
    assert.equal(status, 1);
    assert.match(stderr, /no entry for version 1\.2\.3/);
  }
});

test("the release workflow cannot publish and pins every action", () => {
  const workflow = fs.readFileSync(".github/workflows/package-release.yml", "utf8");
  assert.match(workflow, /^on: workflow_dispatch$/m);
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
  assert.doesNotMatch(workflow, /npm publish|gh release|secrets\.|: write/);
  const actions = workflow.match(/uses: .+/g) ?? [];
  assert.ok(actions.length >= 3);
  for (const action of actions) assert.match(action, /@[0-9a-f]{40} # v/);
});
