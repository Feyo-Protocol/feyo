import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestnetPaymentRequest } from "../src/lib/payments/request";
import {
  addSentRequest,
  closeSentRequest,
  createSentRequestRecord,
  findPossibleRequestMatches,
  parseSentRequests,
  readSentRequests,
  removeSentRequest,
  SENT_REQUESTS_STORAGE_KEY,
  sentRequestStatus,
  serializeSentRequests,
  writeSentRequests,
} from "../src/lib/payments/sent-requests";
import type { IncomingPayment } from "../src/lib/stellar/incoming-payments";

const destination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const sender = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const otherIssuer = "GCQ7SWUVPHZ3URQDBRKURQMZKVMYR6B43MMLC6VK7U3DE2TKN552ZZT3";

test("sent requests track open, expired and closed states", () => {
  const createdMs = Date.parse("2026-12-21T12:00:00.000Z");
  const expiresAt = "2026-12-21T13:00:00.000Z";
  const req = createTestnetPaymentRequest(destination, "12.5", "XLM", { expiresAt });
  assert.ok(req.ok);
  const record = createSentRequestRecord(req.request, createdMs, "req-open-1");

  assert.equal(sentRequestStatus(record, createdMs + 1000), "open");
  assert.equal(sentRequestStatus(record, Date.parse(expiresAt)), "expired");

  const closedList = closeSentRequest([record], "req-open-1", createdMs + 5000);
  assert.equal(sentRequestStatus(closedList[0], createdMs + 5000), "closed");
  assert.equal(sentRequestStatus(closedList[0], Date.parse(expiresAt) + 1000), "closed");
});

test("damaged saved sent-request data never throws or blocks new requests", () => {
  for (const corrupt of ["not-json", "null", "[]", JSON.stringify({ version: 2, requests: [] }), JSON.stringify({ version: 1, requests: "bad" })]) {
    const parsed = parseSentRequests(corrupt);
    assert.deepEqual(parsed, { requests: [], damaged: true });
  }

  const validReq = createTestnetPaymentRequest(destination, "5", "XLM");
  assert.ok(validReq.ok);
  const validRecord = createSentRequestRecord(validReq.request, Date.parse("2026-12-21T12:00:00.000Z"), "req-valid-1");
  const mixedRaw = JSON.stringify({
    version: 1,
    requests: [
      validRecord,
      { id: "bad", request: { destination: "INVALID" } },
      null,
      { id: "req-valid-1", request: validReq.request, createdAt: "2026-12-21T12:00:00.000Z" },
    ],
  });
  const mixed = parseSentRequests(mixedRaw);
  assert.equal(mixed.damaged, true);
  assert.equal(mixed.requests.length, 1);
  assert.equal(mixed.requests[0].id, "req-valid-1");

  const throwingStorage = {
    getItem: () => { throw new Error("Storage blocked"); },
    setItem: () => { throw new Error("Quota exceeded"); },
  };
  assert.deepEqual(readSentRequests(throwingStorage), { requests: [], damaged: true });
  assert.equal(writeSentRequests(throwingStorage, [validRecord]), false);

  const store = new Map<string, string>([[SENT_REQUESTS_STORAGE_KEY, "{broken"]]);
  const memoryStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  const initial = readSentRequests(memoryStorage);
  assert.equal(initial.damaged, true);
  const next = addSentRequest(initial.requests, validRecord);
  assert.equal(writeSentRequests(memoryStorage, next), true);
  assert.deepEqual(readSentRequests(memoryStorage), { requests: [validRecord], damaged: false });

  const emptied = removeSentRequest(next, validRecord.id);
  assert.deepEqual(emptied, []);
  assert.equal(parseSentRequests(serializeSentRequests(emptied)).requests.length, 0);
});

test("possible matching payments keep showing late payments after expiry and enforce exact issuer", () => {
  const createdMs = Date.parse("2026-12-21T12:00:00.000Z");
  const expiresAt = "2026-12-21T12:15:00.000Z";
  const req = createTestnetPaymentRequest(destination, "25.5", { code: "USDC", issuer }, { expiresAt });
  assert.ok(req.ok);
  const record = createSentRequestRecord(req.request, createdMs, "req-issued-1");

  const payments: IncomingPayment[] = [
    {
      operationId: "10",
      pagingToken: "10",
      transactionHash: "aa".repeat(32),
      from: sender,
      to: destination,
      amount: "25.5000000",
      asset: { type: "issued", code: "USDC", issuer },
      createdAt: "2026-12-21T12:30:00.000Z", // After expiry!
    },
    {
      operationId: "11",
      pagingToken: "11",
      transactionHash: "bb".repeat(32),
      from: sender,
      to: destination,
      amount: "25.5000000",
      asset: { type: "issued", code: "USDC", issuer: otherIssuer }, // Wrong issuer!
      createdAt: "2026-12-21T12:05:00.000Z",
    },
    {
      operationId: "12",
      pagingToken: "12",
      transactionHash: "cc".repeat(32),
      from: sender,
      to: destination,
      amount: "25.5000000",
      asset: { type: "issued", code: "USDC", issuer },
      createdAt: "2026-12-21T11:55:00.000Z", // Before local creation (clock skew / earlier payment)
    },
  ];

  const matches = findPossibleRequestMatches(record, payments);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].payment.operationId, "10");
  assert.equal(matches[0].lateAfterExpiry, true);
  assert.equal(matches[0].beforeLocalCreation, false);
  assert.equal(matches[1].payment.operationId, "12");
  assert.equal(matches[1].lateAfterExpiry, false);
  assert.equal(matches[1].beforeLocalCreation, true);
});
