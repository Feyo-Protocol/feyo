import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/lib/i18n/messages.ts', import.meta.url), 'utf8');
const block = (name) => {
  const match = source.match(new RegExp(`export const ${name}(?:[^=]*)=\\s*\\{([\\s\\S]*?)\\n\\};`));
  if (!match) throw new Error(`Missing message bundle: ${name}`);
  return new Set([...match[1].matchAll(/^\s*([A-Za-z]\w*):/gm)].map((entry) => entry[1]));
};

const en = block('en');
const fr = block('fr');
const ar = block('ar');
const missingFr = [...en].filter((key) => !fr.has(key));
const missingAr = [...en].filter((key) => !ar.has(key));
if (missingFr.length || missingAr.length) {
  console.error(JSON.stringify({ missingFrench: missingFr, missingArabic: missingAr }, null, 2));
  process.exit(1);
}
console.log(`i18n bundles complete: ${en.size} English keys, ${fr.size} French keys, ${ar.size} Arabic keys`);
