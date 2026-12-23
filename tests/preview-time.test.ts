import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRemainingPreviewTime, remainingPreviewSeconds } from "../src/lib/stellar/preview-time";

test("preview countdown formats normal, under-a-minute, and expired values", () => {
  assert.equal(formatRemainingPreviewTime(65), "1:05");
  assert.equal(formatRemainingPreviewTime(5), "0:05");
  assert.equal(formatRemainingPreviewTime(0), "0:00");
  assert.equal(formatRemainingPreviewTime(-3), "0:00");
  assert.equal(remainingPreviewSeconds("160", 95_000), 65);
  assert.equal(remainingPreviewSeconds("160", 155_000), 5);
  assert.equal(remainingPreviewSeconds("160", 160_000), 0);
  assert.equal(remainingPreviewSeconds("not-a-time", 0), 0);
});
