import type { Result } from "../result";
import { validLabel } from "./contacts";

export type ReminderCadence = "weekly" | "monthly";
export interface PaymentReminder {
  id: string;
  templateName: string;
  cadence: ReminderCadence;
  nextDue: string;
}

export const reminderKey = "feyo.testnet.payment-reminders.v1";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = 50;

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return date.toISOString().slice(0, 10) === value;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** Calendar arithmetic used by the UI and tests. Monthly dates clamp to the last day. */
export function nextReminderDate(date: string, cadence: ReminderCadence): string {
  if (!validDate(date)) throw Error("Invalid reminder date");
  const current = new Date(`${date}T00:00:00Z`);
  if (cadence === "weekly") current.setUTCDate(current.getUTCDate() + 7);
  else {
    const day = current.getUTCDate();
    const nextMonth = current.getUTCMonth() + 1;
    const year = current.getUTCFullYear() + Math.floor(nextMonth / 12);
    const month = nextMonth % 12;
    current.setUTCFullYear(year, month, Math.min(day, daysInMonth(year, month)));
  }
  return current.toISOString().slice(0, 10);
}

function validReminder(value: unknown): value is PaymentReminder {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 4 && typeof item.id === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(item.id) &&
    validLabel(item.templateName) && (item.cadence === "weekly" || item.cadence === "monthly") && validDate(item.nextDue);
}

export function parseReminders(raw: string | null): PaymentReminder[] {
  if (!raw || raw.length > 20_000) return [];
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !Array.isArray(value.reminders) || value.reminders.length > LIMIT || !value.reminders.every(validReminder)) return [];
    const ids = new Set<string>();
    return value.reminders.filter((item: PaymentReminder) => !ids.has(item.id) && ids.add(item.id));
  } catch { return []; }
}

export function serializeReminders(reminders: readonly PaymentReminder[]): string {
  return JSON.stringify({ version: 1, reminders });
}

export function createReminder(templateName: string, cadence: ReminderCadence, nextDue: string, id = globalThis.crypto?.randomUUID?.() ?? `reminder-${Date.now()}`): Result<PaymentReminder, { message: string }> {
  if (!validLabel(templateName) || !validDate(nextDue) || (cadence !== "weekly" && cadence !== "monthly")) return { ok: false, error: { message: "Choose a template, cadence and real calendar date." } };
  return { ok: true, value: { id, templateName, cadence, nextDue } };
}

export function advanceReminder(reminder: PaymentReminder): PaymentReminder {
  return { ...reminder, nextDue: nextReminderDate(reminder.nextDue, reminder.cadence) };
}

export function dueReminders(reminders: readonly PaymentReminder[], today: string): PaymentReminder[] {
  if (!validDate(today)) return [];
  return reminders.filter((reminder) => reminder.nextDue <= today).sort((a, b) => a.nextDue.localeCompare(b.nextDue));
}

export const removeReminder = (reminders: readonly PaymentReminder[], id: string): PaymentReminder[] => reminders.filter((reminder) => reminder.id !== id);
