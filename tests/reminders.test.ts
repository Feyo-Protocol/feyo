import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceReminder, createReminder, dueReminders, nextReminderDate, parseReminders, serializeReminders } from "../src/lib/payments/reminders";

test("weekly and monthly reminders advance by calendar rules", () => {
  assert.equal(nextReminderDate("2028-01-31", "monthly"), "2028-02-29");
  assert.equal(nextReminderDate("2028-02-29", "monthly"), "2028-03-29");
  assert.equal(nextReminderDate("2026-12-31", "weekly"), "2027-01-07");
});

test("reminders persist, show late items, and advance without creating a payment", () => {
  const made = createReminder("Rent", "monthly", "2026-02-28", "rent-1234");
  assert.ok(made.ok);
  const reloaded = parseReminders(serializeReminders([made.value]));
  assert.deepEqual(dueReminders(reloaded, "2026-03-01"), reloaded);
  assert.equal(advanceReminder(reloaded[0]).nextDue, "2026-03-28");
  assert.deepEqual(parseReminders("{broken"), []);
  assert.equal(createReminder("bad name", "weekly", "2026-02-30", "rent-1234").ok, false);
});
