import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseFederationAddress,
  readFederationServer,
  resolveFederationAddress,
  type ResolveFederationOptions,
} from "../src/lib/stellar/federation";

const account = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const toml = `FEDERATION_SERVER = "https://example.com/federation"\n`;
const tomlUrl = "https://example.com/.well-known/stellar.toml";
const federationUrl = "https://example.com/federation?type=name&q=alice*example.com";

function fetcher(options: {
  tomlStatus?: number;
  tomlBody?: string;
  recordStatus?: number;
  record?: unknown;
  recordHeaders?: Record<string, string>;
  redirectToHttp?: boolean;
  stall?: boolean;
  seen?: string[];
} = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    options.seen?.push(url);
    if (options.stall) return new Promise<Response>(() => undefined);
    if (url === tomlUrl) {
      const response = new Response(options.tomlBody ?? toml, { status: options.tomlStatus ?? 200 });
      if (options.redirectToHttp) Object.defineProperty(response, "url", { value: "http://example.com/.well-known/stellar.toml" });
      return response;
    }
    if (url.startsWith("https://example.com/federation")) {
      const body = options.record === undefined ? JSON.stringify({ stellar_address: "alice*example.com", account_id: account }) : JSON.stringify(options.record);
      return new Response(body, { status: options.recordStatus ?? 200, headers: options.recordHeaders ?? {} });
    }
    throw Error(`Unexpected URL ${url}`);
  }) as typeof fetch;
}

function options(fetchImpl: typeof fetch, extra: Partial<ResolveFederationOptions> = {}): ResolveFederationOptions {
  return { fetchImpl, timeoutMs: 60, ...extra };
}

test("federation addresses parse only as name*domain", () => {
  assert.deepEqual(parseFederationAddress("  Alice*Example.COM "), { name: "Alice", domain: "example.com", address: "Alice*example.com" });
  assert.equal(parseFederationAddress("alice"), null);
  assert.equal(parseFederationAddress("a*b*c"), null);
  assert.equal(parseFederationAddress(account), null);
  assert.equal(parseFederationAddress("a*not_a_domain"), null);
});

test("a single quoted FEDERATION_SERVER is read strictly", () => {
  assert.equal(readFederationServer(toml), "https://example.com/federation");
  assert.equal(readFederationServer("FEDERATION_SERVER='https://example.com/federation'"), null);
  assert.equal(readFederationServer(`${toml}FEDERATION_SERVER = "https://other.example/federation"\n`), null);
});

test("a valid name resolves to an exact G account only after explicit resolution", async () => {
  const seen: string[] = [];
  const result = await resolveFederationAddress("alice*example.com", options(fetcher({ seen })));
  assert.deepEqual(result, { kind: "resolved", address: account, name: "alice", domain: "example.com" });
  assert.deepEqual(seen, [tomlUrl, federationUrl]);
  let checked = 0;
  await resolveFederationAddress("alice*example.com", options((async (input, init) => {
    assert.equal(init?.redirect, "error"); assert.equal(init?.credentials, "omit"); assert.equal(init?.cache, "no-store");
    checked += 1; return fetcher()(input, init);
  }) as typeof fetch));
  assert.equal(checked, 2);
});

test("all refusal result kinds are typed and explained", async () => {
  assert.equal((await resolveFederationAddress("bad", options(fetcher()))).kind, "invalid");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ tomlStatus: 404 })))).kind, "no_server");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ tomlBody: "ORG = \"Example\"\n" })))).kind, "no_server");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ tomlBody: "FEDERATION_SERVER = \"http://example.com/federation\"\n" })))).kind, "no_server");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ recordStatus: 404 })))).kind, "not_found");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ record: { stellar_address: "alice*example.com", account_id: "MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } })))).kind, "malformed");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ record: { stellar_address: "alice*example.com", account_id: account, memo: "123", memo_type: "id" } })))).kind, "memo_required");
});

test("HTTP errors, redirects to plain HTTP, size limits and timeouts stay safe", async () => {
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ tomlStatus: 503 })))).kind, "unavailable");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ recordStatus: 429 })))).kind, "unavailable");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ redirectToHttp: true })))).kind, "unavailable");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ record: {} , recordHeaders: { "content-length": "9000000" } })))).kind, "malformed");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ stall: true })))).kind, "unavailable");
});

test("cancellation stops a lookup and discards a late answer", async () => {
  const controller = new AbortController();
  const pending = resolveFederationAddress("alice*example.com", options(fetcher({ stall: true }), { signal: controller.signal }));
  controller.abort();
  const result = await pending;
  assert.equal(result.kind, "cancelled");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher(), { signal: controller.signal }))).kind, "cancelled");
});


test("federation refuses a record for another name and any nonempty malformed memo", async () => {
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ record: { stellar_address: "bob*example.com", account_id: account } })))).kind, "malformed");
  assert.equal((await resolveFederationAddress("alice*example.com", options(fetcher({ record: { stellar_address: "alice*example.com", account_id: account, memo: 123 } })))).kind, "memo_required");
  assert.equal(readFederationServer('[other]\nFEDERATION_SERVER = "https://example.com/federation"'), null);
});
