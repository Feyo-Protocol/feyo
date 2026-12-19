import { test } from "node:test";
import assert from "node:assert/strict";
import { withDeadline, limitedJson } from "../src/lib/async/bounded";
test("complete-operation bounds settle cancellation even when a transport ignores abort",async()=>{
  await assert.rejects(withDeadline(()=>new Promise(()=>{}),{timeoutMs:10}));
  const controller=new AbortController();let started=0;controller.abort();
  await assert.rejects(withDeadline(async()=>{started++;return true;},{signal:controller.signal}));assert.equal(started,0);
  const next=new AbortController(),work=withDeadline(()=>new Promise(()=>{}),{signal:next.signal});next.abort();await assert.rejects(work);
});
test("streamed JSON limits apply before parsing and cancellation stops a stalled body",async()=>{
  await assert.rejects(withDeadline(signal=>limitedJson(new Response('"'+"x".repeat(1000)+'"'),signal,100)));
  await assert.rejects(withDeadline(signal=>limitedJson(new Response(new ReadableStream({start(){}})),signal),{timeoutMs:10}));
  assert.deepEqual(await withDeadline(signal=>limitedJson(Response.json({valid:true}),signal)),{valid:true});
});
