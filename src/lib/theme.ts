/**
 * Theme choice: System, Light or Dark. The choice is the only thing stored in the browser.
 * Damaged or unknown stored values fall back to System.
 */

export type ThemeChoice = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "feyo.theme.v1";
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

export function parseThemeChoice(raw: unknown): ThemeChoice {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

/** "System" follows the operating system setting, which can change while the page is open. */
export function resolveTheme(choice: ThemeChoice, systemPrefersDark: boolean): ResolvedTheme {
  if (choice === "system") return systemPrefersDark ? "dark" : "light";
  return choice;
}

export function readThemeChoice(storage: Pick<Storage, "getItem"> | null): ThemeChoice {
  try {
    return parseThemeChoice(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

/** Returns false when the browser refuses to store the choice (private mode, full storage). */
export function saveThemeChoice(storage: Pick<Storage, "setItem"> | null, choice: ThemeChoice): boolean {
  try {
    storage?.setItem(THEME_STORAGE_KEY, choice);
    return storage !== null;
  } catch {
    return false;
  }
}

/**
 * Inline script text that sets `data-theme` before first paint. The caller adds the Content
 * Security Policy nonce to the script element; the text itself contains no user data.
 */
export function themeInitScript(): string {
  return `try{var c=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});var d=c==="dark"||(c!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light"}catch(e){}`;
}
