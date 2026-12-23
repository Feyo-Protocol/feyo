import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("every workspace page is included in the shared menu", () => {
  const root = join(process.cwd(), "src/app/app");
  const menu = readFileSync(join(root, "WorkspaceMenu.tsx"), "utf8");
  function walk(directory: string, segments: string[]): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(directory, entry.name), [...segments, entry.name]);
      else if (entry.name === "page.tsx") {
        const path = "/app" + (segments.length ? "/" + segments.join("/") : "");
        assert.ok(menu.includes('path: "' + path + '"'), "Missing workspace route: " + path);
      }
    }
  }
  walk(root, []);
});
