import assert from "node:assert/strict";
import { test } from "node:test";
import { THEME_STORAGE_KEY, parseThemeChoice, readThemeChoice, resolveTheme, saveThemeChoice, themeInitScript } from "../src/lib/theme";

test("each choice resolves to a theme and System follows the system setting", () => {
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
});

test("the choice survives a reload and damaged storage means System", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(saveThemeChoice(storage, "dark"), true);
  assert.equal(store.get(THEME_STORAGE_KEY), "dark");
  assert.equal(readThemeChoice(storage), "dark");
  store.set(THEME_STORAGE_KEY, "purple");
  assert.equal(readThemeChoice(storage), "system");
  assert.equal(parseThemeChoice(42), "system");
  assert.equal(readThemeChoice(null), "system");
  assert.equal(readThemeChoice({ getItem: () => { throw new Error("blocked"); } }), "system");
  assert.equal(saveThemeChoice({ setItem: () => { throw new Error("full"); } }, "light"), false);
  assert.equal(saveThemeChoice(null, "light"), false);
});

test("the init script reads only the theme key and sets data-theme", () => {
  const script = themeInitScript();
  assert.ok(script.includes(JSON.stringify(THEME_STORAGE_KEY)));
  assert.ok(script.includes("documentElement.dataset.theme"));
  assert.doesNotThrow(() => new Function(script));
});
