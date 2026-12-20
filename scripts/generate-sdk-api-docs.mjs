#!/usr/bin/env node
/**
 * Generates deterministic MDX API reference pages under `src/app/docs/api/` directly from the
 * TypeScript AST and JSDoc comments of `packages/verifier` and `packages/checkout`.
 *
 * Uses the repository's installed `typescript` compiler API (no extra dependencies).
 * Fails if any public export lacks a JSDoc description, or in `--check` mode when generated
 * output differs from committed MDX pages.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const scriptPath = fileURLToPath(import.meta.url);
function findRepoRoot(startDir) {
  let dir = startDir;
  while (!fs.existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return startDir;
    dir = parent;
  }
  return dir;
}
const repoRoot = findRepoRoot(path.resolve(path.dirname(scriptPath), ".."));

const VERIFIER_STATUS_TABLE = [
  ["`verified`", "Horizon independently returned a succeeded Stellar Testnet transaction matching the exact hash, source, destination, asset/issuer, and exact stroop amount.", "Does not prove Mainnet settlement, off-chain invoice fulfillment, or compliance outside Stellar Testnet."],
  ["`not_found`", "Testnet Horizon returned HTTP 404 for the requested transaction hash at the time of the check.", "Does not prove the payment failed or will never appear; the transaction may still be pending or the hash may be wrong."],
  ["`failed`", "The transaction hash exists on Testnet Horizon with `successful: false`, so no payment settled under that transaction.", "Does not prove the sender did not pay via a different transaction hash."],
  ["`mismatched`", "The transaction succeeded on Testnet, but one or more fields (`source`, `destination`, `amount`, `asset`, or `operation_type`) differed from the expected payment.", "Does not prove the expected payment was made; an unrelated successful transaction is never proof."],
  ["`invalid_request`", "Input validation rejected malformed addresses, hash, amount, or asset fields before making any network request.", "Does not prove anything about the Stellar ledger because Horizon was never queried."],
  ["`unavailable`", "Horizon could not be reached, timed out, returned 5xx/429, or the lookup was cancelled.", "Does not prove either paid or unpaid; retry later before making any state decision."],
  ["`malformed`", "Horizon returned an unreadable, truncated, or schema-invalid response body.", "Does not prove either paid or unpaid; malformed evidence is never treated as verified."],
];

const CHECKOUT_STATUS_TABLE = [
  ["`waiting`", "The read-only watcher is polling Testnet Horizon within its bounded duration and has not yet seen an incoming payment matching the requested amount and asset.", "Does not prove a payer did not submit a transaction that is still propagating or sent a different amount."],
  ["`possible_match_found`", "Horizon listed an incoming Testnet payment operation whose amount and exact asset/issuer matched the request link after watching began.", "Does NOT prove an order or invoice is paid. Because request links carry no unique order reference, confirm the exact transaction hash on your server with `@feyo/testnet-payment-verifier`."],
  ["`expired`", "The watcher reached its configured `maxDurationMs` time limit and stopped polling.", "Does not prove the payer never paid; a late payment can still arrive on-chain after the watcher stops."],
];

function formatSignature(symbol, resolved, checker) {
  const decl = resolved.valueDeclaration ?? resolved.declarations?.[0];
  if (!decl) return symbol.getName();

  if (ts.isFunctionDeclaration(decl)) {
    const sig = checker.getSignatureFromDeclaration(decl);
    if (sig) {
      return `function ${symbol.getName()}${checker.signatureToString(sig, decl, ts.TypeFormatFlags.NoTruncation)}`;
    }
  }
  if (ts.isVariableDeclaration(decl)) {
    const type = checker.getTypeOfSymbolAtLocation(resolved, decl);
    return `const ${symbol.getName()}: ${checker.typeToString(type, decl, ts.TypeFormatFlags.NoTruncation)}`;
  }
  if (ts.isInterfaceDeclaration(decl)) {
    const props = decl.members
      .map((member) => {
        const text = member.getText(decl.getSourceFile()).replace(/\s+/g, " ").trim();
        return `  ${text}`;
      })
      .join("\n");
    return `interface ${symbol.getName()} {\n${props}\n}`;
  }
  if (ts.isTypeAliasDeclaration(decl)) {
    const body = decl.type.getText(decl.getSourceFile()).trim();
    return `type ${symbol.getName()} = ${body}`;
  }
  const fallbackType = checker.getTypeOfSymbolAtLocation(resolved, decl);
  return `${symbol.getName()}: ${checker.typeToString(fallbackType, decl, ts.TypeFormatFlags.NoTruncation)}`;
}

function classifyExport(resolved) {
  const decl = resolved.valueDeclaration ?? resolved.declarations?.[0];
  if (!decl) return "type";
  if (ts.isFunctionDeclaration(decl)) return "function";
  if (ts.isVariableDeclaration(decl)) return "constant";
  if (ts.isInterfaceDeclaration(decl)) return "interface";
  return "type";
}

function escapeMdxText(text) {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

/** Extracts sorted public exports, kinds, signatures, and JSDoc comments from an entry file. */
export function extractPackageApi(entryRelativePath) {
  const absEntry = path.resolve(repoRoot, entryRelativePath);
  const program = ts.createProgram([absEntry], {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true,
    skipLibCheck: true,
    esModuleInterop: true,
  });
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(absEntry);
  if (!sourceFile) {
    throw new Error(`Could not load TypeScript source file: ${entryRelativePath}`);
  }
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) {
    throw new Error(`No module exports found in ${entryRelativePath}`);
  }

  const exportsList = checker.getExportsOfModule(moduleSymbol);
  const missingDescriptions = [];
  const items = [];

  for (const exp of exportsList) {
    const resolved = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
    const rawDoc = ts.displayPartsToString(resolved.getDocumentationComment(checker)).trim();
    const description = rawDoc.replace(/\s+/g, " ").trim();
    if (!description) {
      missingDescriptions.push(exp.getName());
    }
    items.push({
      name: exp.getName(),
      kind: classifyExport(resolved),
      description,
      signature: formatSignature(exp, resolved, checker),
    });
  }

  if (missingDescriptions.length > 0) {
    throw new Error(
      `Public exports in ${entryRelativePath} are missing JSDoc descriptions: ${missingDescriptions.join(", ")}`,
    );
  }

  const order = { function: 0, constant: 1, interface: 2, type: 3 };
  items.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
  return items;
}

function renderStatusTable(rows) {
  const lines = [
    "| Status | What it proves | What it does not prove |",
    "| --- | --- | --- |",
  ];
  for (const [status, proves, doesNotProve] of rows) {
    lines.push(`| ${status} | ${proves} | ${doesNotProve} |`);
  }
  return lines.join("\n");
}

function renderPackageMdx({ title, packageName, intro, entryPath, exportsList, statusRows }) {
  const sections = [
    `export const metadata = { title: "${title}" }`,
    "",
    `{/* Auto-generated from ${entryPath} by scripts/generate-sdk-api-docs.mjs. Do not edit by hand. */}`,
    "",
    `# ${title}`,
    "",
    `Generated directly from \`${entryPath}\` for \`${packageName}\`. ${intro}`,
    "",
    "> **Stellar Testnet only.** Read-only package documentation — nothing in this package holds keys, signs envelopes, submits transactions, or supports Mainnet.",
    "",
    "## Result status guarantees",
    "",
    renderStatusTable(statusRows),
    "",
    "## Public exports",
    "",
  ];

  for (const item of exportsList) {
    sections.push(`### \`${item.name}\``);
    sections.push("");
    sections.push(`**Kind:** \`${item.kind}\``);
    sections.push("");
    sections.push(escapeMdxText(item.description));
    sections.push("");
    sections.push("```ts");
    sections.push(item.signature);
    sections.push("```");
    sections.push("");
  }

  return sections.join("\n").trimEnd() + "\n";
}

export const API_DOC_TARGETS = [
  {
    packageName: "@feyo/testnet-payment-verifier",
    title: "Verifier SDK API Reference",
    intro: "Verifies one exact Stellar Testnet classic payment against independent Horizon transaction and operation records.",
    entryPath: "packages/verifier/index.ts",
    outputPath: "src/app/docs/api/verifier/page.mdx",
    statusRows: VERIFIER_STATUS_TABLE,
  },
  {
    packageName: "@feyo/testnet-checkout-kit",
    title: "Checkout Kit SDK API Reference",
    intro: "Creates reusable Stellar Testnet payment request links and provides read-only possible-match watching.",
    entryPath: "packages/checkout/index.ts",
    outputPath: "src/app/docs/api/checkout/page.mdx",
    statusRows: CHECKOUT_STATUS_TABLE,
  },
];

export function generateAllApiDocs({ check = false } = {}) {
  const stale = [];
  const generated = [];

  for (const target of API_DOC_TARGETS) {
    const exportsList = extractPackageApi(target.entryPath);
    const content = renderPackageMdx({ ...target, exportsList });
    const absOutput = path.resolve(repoRoot, target.outputPath);
    generated.push({ outputPath: target.outputPath, exportCount: exportsList.length, content });

    if (check) {
      const current = fs.existsSync(absOutput) ? fs.readFileSync(absOutput, "utf8") : null;
      if (current !== content) stale.push(target.outputPath);
    } else {
      fs.mkdirSync(path.dirname(absOutput), { recursive: true });
      fs.writeFileSync(absOutput, content, "utf8");
    }
  }

  return { stale, generated };
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const check = process.argv.includes("--check");
  try {
    const { stale, generated } = generateAllApiDocs({ check });
    if (check) {
      if (stale.length > 0) {
        console.error(
          `SDK API reference docs are out of date (${stale.join(", ")}). Run: npm run docs:api:generate && npm run docs:search:generate`,
        );
        process.exit(1);
      }
      console.log(`SDK API reference docs match current TypeScript exports (${generated.map((g) => `${g.outputPath}: ${g.exportCount} exports`).join(", ")}).`);
    } else {
      for (const item of generated) {
        console.log(`Generated ${item.outputPath} (${item.exportCount} documented exports).`);
      }
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
