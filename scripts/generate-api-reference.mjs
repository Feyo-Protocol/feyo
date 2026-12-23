#!/usr/bin/env node
/**
 * Writes the API reference pages from the packages' TypeScript types and comments, using the
 * TypeScript compiler the project already has. `--check` fails when a page is out of date.
 * Every export needs a description, and every result status must say what it does and does not prove.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// npm runs scripts from the repository root. Tests run a compiled copy of this file, so its own path cannot be used.
const root = process.cwd();

export const REFERENCES = [
  {
    entry: "packages/verifier/index.ts", page: "src/app/docs/reference/verifier/page.mdx", title: "Verifier API reference", packageName: "@feyo/testnet-payment-verifier",
    intro: "Read-only functions and types for checking one exact classic payment on Stellar Testnet. Nothing here builds, signs or submits a transaction.",
  },
  {
    entry: "packages/checkout/index.ts", page: "src/app/docs/reference/checkout/page.mdx", title: "Checkout API reference", packageName: "@feyo/testnet-checkout-kit",
    intro: "Functions and types for Testnet payment request links and for watching possible matches. Nothing here holds keys, signs or submits a transaction.",
  },
  {
    entry: "packages/checkout/react.ts", page: "src/app/docs/reference/checkout-react/page.mdx", title: "React checkout API reference", packageName: "@feyo/testnet-checkout-kit/react",
    intro: "An optional typed React wrapper around the framework-free Feyo Testnet pay button. It does not sign, submit or verify payments.",
  },
];

/** MDX reads `{` and `<` as code, so escape them outside inline code. */
const prose = (text) => text.replace(/\s+/g, " ").trim().split(/(`[^`]*`)/).map((part, index) => (index % 2 ? part : part.replace(/[{}<>]/g, "\\$&"))).join("");

function commentText(symbol, checker) {
  return ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
}

/** Source text of a declaration without its body, so the page shows exactly what the code says. */
function signature(declaration, checker) {
  const source = declaration.getSourceFile();
  if (ts.isFunctionDeclaration(declaration)) return source.text.slice(declaration.getStart(source), declaration.body?.getStart(source)).trim().replace(/^export\s+(async\s+)?/, "") + ";";
  if (ts.isVariableDeclaration(declaration)) return `const ${declaration.name.getText(source)}: ${checker.typeToString(checker.getTypeAtLocation(declaration))};`;
  return declaration.getText(source).replace(/^export\s+/, "");
}

const literal = (type) => (type.isStringLiteral() ? [type.value] : type.isUnion() ? type.types.flatMap(literal) : []);

/** Status names of a result union (`{ status: "..." } | ...`) or of a type named `...Status`. */
function statusNames(name, declaration, checker) {
  if (!ts.isTypeAliasDeclaration(declaration)) return [];
  const type = checker.getTypeAtLocation(declaration);
  if (!type.isUnion()) return [];
  if (name.endsWith("Status")) return literal(type);
  const properties = type.types.map((member) => member.getProperty("status"));
  return properties.every(Boolean) ? properties.flatMap((property) => literal(checker.getTypeOfSymbolAtLocation(property, declaration))) : [];
}

function statusNotes(declaration) {
  return new Map(ts.getJSDocTags(declaration).filter((tag) => tag.tagName.text === "status").map((tag) => {
    const [name, ...words] = (ts.getTextOfJSDocComment(tag.comment) ?? "").trim().split(/\s+/);
    return [name, words.join(" ")];
  }));
}

/** Returns the page text and every missing description. */
export function renderReference({ entry, title, packageName, intro }, base = root) {
  const file = path.resolve(base, entry);
  const program = ts.createProgram([file], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10, lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], strict: true, skipLibCheck: true, esModuleInterop: true, types: [], noEmit: true });
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(file);
  const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) throw new Error(`No exports found in ${entry}.`);
  const problems = [];
  const sections = { Functions: [], Constants: [], Types: [] };

  for (const exported of checker.getExportsOfModule(moduleSymbol).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const declaration = symbol.declarations?.[0];
    if (!declaration) { problems.push(`${entry}: ${exported.name} could not be resolved.`); continue; }
    const description = commentText(symbol, checker);
    if (!description) problems.push(`${entry}: ${exported.name} has no description.`);
    const lines = [`### \`${exported.name}\``, "", prose(description), "", "```ts", signature(declaration, checker), "```", ""];

    const names = statusNames(exported.name, declaration, checker);
    const notes = statusNotes(declaration);
    for (const name of notes.keys()) if (!names.includes(name)) problems.push(`${entry}: ${exported.name} describes a status that does not exist: ${name}.`);
    if (names.length > 0) {
      lines.push("What each status means:", "");
      for (const name of names) {
        const note = notes.get(name) ?? "";
        if (!/Proves: \S.*Does not prove: \S/.test(note)) problems.push(`${entry}: status "${name}" of ${exported.name} must say "Proves: ... Does not prove: ...".`);
        lines.push(`- \`${name}\` — ${prose(note)}`);
      }
      lines.push("");
    }
    const group = ts.isFunctionDeclaration(declaration) ? "Functions" : ts.isVariableDeclaration(declaration) ? "Constants" : "Types";
    sections[group].push(lines.join("\n"));
  }

  const text = [
    `export const metadata = { title: "${title}" }`, "",
    "{/* Generated from the package types and comments. Run `npm run docs:api:generate`; do not edit. */}", "",
    `# ${title}`, "", prose(intro), "",
    `Package: \`${packageName}\`. Stellar Testnet only, and not published to npm.`, "",
    ...Object.entries(sections).filter(([, items]) => items.length > 0).flatMap(([name, items]) => [`## ${name}`, "", ...items]),
  ].join("\n").trimEnd() + "\n";
  return { text, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const problems = [];
  for (const reference of REFERENCES) {
    const result = renderReference(reference);
    const page = path.join(root, reference.page);
    problems.push(...result.problems);
    if (check) {
      if (!fs.existsSync(page) || fs.readFileSync(page, "utf8") !== result.text) problems.push(`${reference.page} is out of date. Run npm run docs:api:generate.`);
    } else if (result.problems.length === 0) {
      fs.mkdirSync(path.dirname(page), { recursive: true });
      fs.writeFileSync(page, result.text);
    }
  }
  if (problems.length > 0) { console.error(problems.join("\n")); process.exitCode = 1; }
  else console.log(check ? "API reference matches the package types and comments." : "Generated the API reference. Now run npm run docs:search:generate.");
}
