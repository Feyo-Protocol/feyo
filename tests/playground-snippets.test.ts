import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";
import { test } from "node:test";
import { createPlaygroundSnippets, type PlaygroundSnippetInput } from "../src/app/docs/playground/snippets";

const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const source = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const issuer = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const validInput: PlaygroundSnippetInput = {
  request: { pageUrl: "https://shop.example/checkout/order-42", destination, amount: "12.50", assetType: "native", assetCode: "", issuer: "" },
  verification: { transactionHash: "ab".repeat(32), source, destination, amount: "12.5", assetType: "native", assetCode: "", issuer: "" },
};

function typecheckSnippets(sources: Record<string, string>): readonly ts.Diagnostic[] {
  const virtualFiles = new Map(Object.entries(sources).map(([filename, code]) => [
    path.resolve(process.cwd(), `.test-build/${filename}`), code,
  ]));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: [],
    baseUrl: process.cwd(),
    paths: {
      "@feyo/testnet-payment-verifier": ["packages/verifier/index.ts"],
      "@feyo/testnet-checkout-kit": ["packages/checkout/index.ts"],
    },
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  const virtualSource = (fileName: string) => virtualFiles.get(path.resolve(fileName));
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
    const code = virtualSource(fileName);
    return code === undefined
      ? getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile)
      : ts.createSourceFile(fileName, code, languageVersion, true, ts.ScriptKind.TS);
  };
  host.fileExists = (fileName) => virtualSource(fileName) !== undefined || fileExists(fileName);
  host.readFile = (fileName) => virtualSource(fileName) ?? readFile(fileName);
  const program = ts.createProgram([...virtualFiles.keys()], options, host);
  return ts.getPreEmitDiagnostics(program);
}

test("generated verifier and checkout examples type-check against the real package APIs", () => {
  const snippets = createPlaygroundSnippets(validInput);
  const issued = createPlaygroundSnippets({
    request: { ...validInput.request, assetType: "issued", assetCode: "USDTEST", issuer },
    verification: { ...validInput.verification, assetType: "issued", assetCode: "USDTEST", issuer },
  });
  const hostile = "quote' double\" backtick` ${literal} $(touch SHOULD_NOT_EXIST)\nnext line";
  const escaped = createPlaygroundSnippets({
    request: { ...validInput.request, pageUrl: `https://shop.example/${hostile}`, amount: hostile },
    verification: { ...validInput.verification, transactionHash: hostile, source: hostile, amount: hostile },
  });
  assert.deepEqual(typecheckSnippets({
    "generated-verifier.mts": snippets.verifier,
    "generated-checkout.mts": snippets.checkout,
    "generated-issued-verifier.mts": issued.verifier,
    "generated-issued-checkout.mts": issued.checkout,
    "escaped-verifier.mts": escaped.verifier,
    "escaped-checkout.mts": escaped.checkout,
  }), []);
  for (const code of [snippets.curl, issued.curl, escaped.curl]) {
    const shell = spawnSync("sh", ["-n"], { input: code, encoding: "utf8" });
    assert.equal(shell.status, 0, shell.stderr);
  }
});

test("issued-asset examples preserve the exact code and issuer in all generated interfaces", () => {
  const input: PlaygroundSnippetInput = {
    request: { ...validInput.request, assetType: "issued", assetCode: "USDTEST", issuer },
    verification: { ...validInput.verification, assetType: "issued", assetCode: "USDTEST", issuer },
  };
  const snippets = createPlaygroundSnippets(input);
  assert.match(snippets.checkout, /code: "USDTEST", issuer:/);
  assert.match(snippets.verifier, /assetCode: "USDTEST"/);
  assert.match(snippets.curl, /"asset":\{"type":"issued","code":"USDTEST","issuer":"GCXT/);
});

test("quotes, backticks, newlines and shell substitutions stay inert in generated text", () => {
  const hostile = "quote' double\" backtick` ${literal} $(touch SHOULD_NOT_EXIST)\nnext line";
  const input: PlaygroundSnippetInput = {
    request: { ...validInput.request, pageUrl: `https://shop.example/${hostile}`, amount: hostile },
    verification: { ...validInput.verification, transactionHash: hostile, source: hostile, amount: hostile },
  };
  const snippets = createPlaygroundSnippets(input);
  assert.match(snippets.verifier, /\\nnext line/);
  assert.match(snippets.curl, /'"'"'/);
  assert.ok(snippets.curl.includes("$(touch SHOULD_NOT_EXIST)"));
});
