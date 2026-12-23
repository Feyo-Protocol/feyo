import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "feyo-reference-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));

async function render(source: string) {
  const { renderReference } = await import("../scripts/generate-api-reference.mjs");
  fs.writeFileSync(path.join(work, "index.ts"), source);
  return renderReference({ entry: "index.ts", title: "Fixture", packageName: "fixture", intro: "Fixture." }, work);
}

test("the committed pages match the code and every export is described", async () => {
  const { REFERENCES, renderReference } = await import("../scripts/generate-api-reference.mjs");
  for (const reference of REFERENCES) {
    const { text, problems } = renderReference(reference);
    assert.deepEqual(problems, []);
    assert.equal(fs.readFileSync(reference.page, "utf8"), text, `${reference.page} is out of date`);
  }
});

test("changing an export changes the page", async () => {
  const before = await render("/** Adds. */\nexport function add(a: number): number { return a; }\n");
  const changed = await render("/** Adds. */\nexport function add(a: number, b: number): number { return a + b; }\n");
  assert.deepEqual(before.problems, []);
  assert.match(before.text, /function add\(a: number\): number;/);
  assert.notEqual(before.text, changed.text);
});

test("a missing description or status explanation is a problem", async () => {
  assert.match((await render("export const limit = 1;\n")).problems.join(), /limit has no description/);
  const type = 'export type Result = { status: "yes" } | { status: "no" };\n';
  assert.match((await render(`/**\n * A result.\n * @status yes Proves: one thing. Does not prove: another.\n */\n${type}`)).problems.join(), /status "no" of Result/);
  assert.match((await render(`/**\n * A result.\n * @status yes Proves: a. Does not prove: b.\n * @status no Proves: a. Does not prove: b.\n * @status old Proves: a. Does not prove: b.\n */\n${type}`)).problems.join(), /does not exist: old/);
});

test("text that MDX would run as code is escaped", async () => {
  const { text } = await render("/** Takes {x} and <b>, but keeps `{code}`. */\nexport const value = 1;\n");
  assert.ok(text.includes("Takes \\{x\\} and \\<b\\>, but keeps `{code}`."));
});
