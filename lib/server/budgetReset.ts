import { formatMoney, monthLabel } from "@/lib/format";
import type { Currency } from "@/lib/types";
import { db } from "./db";
import { localTime } from "./reminders";
import { sendMessage } from "./telegram";

const PAGE_SIZE = 500;
const CONCURRENCY = 10;

type ResetRow = {
  telegram_id: number;
  timezone: string;
  budget_amount: number | string;
  budget_currency: Currency;
  budget_alerts: boolean;
  budget_reset_month: string | null;
};

/**
 * Starts a new budget month for every user with a budget whose local month has
 * changed since the last run: re-arms the 80% / 100% alerts and, if alerts are
 * on, sends a Telegram message. Spending itself needs no reset — the budget is
 * always measured against the current month's transactions.
 *
 * Meant to run from a daily scheduler; each user is reset at most once a month,
 * and a missed run is made up for on the next one.
 */
export async function resetMonthlyBudgets(
  now = new Date(),
): Promise<{ checked: number; reset: number; failed: number }> {
  let checked = 0;
  let reset = 0;
  let failed = 0;

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db()
      .from("profiles")
      .select("telegram_id, timezone, budget_amount, budget_currency, budget_alerts, budget_reset_month")
      .not("budget_amount", "is", null)
      .not("timezone", "is", null)
      .order("telegram_id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data ?? []) as ResetRow[];

    for (let i = 0; i < rows.length; i += CONCURRENCY) {
      const results = await Promise.allSettled(
        rows.slice(i, i + CONCURRENCY).map((row) => resetOne(row, now)),
      );
      for (const result of results) {
        checked++;
        if (result.status === "rejected") {
          failed++;
          console.error("Budget reset failed:", result.reason);
        } else if (result.value) {
          reset++;
        }
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return { checked, reset, failed };
}

/** Returns true if the user's budget month was reset. */
async function resetOne(row: ResetRow, now: Date): Promise<boolean> {
  const local = localTime(row.timezone, now);
  if (!local) return false;
  const month = local.date.slice(0, 7);
  if (row.budget_reset_month && row.budget_reset_month >= month) return false;

  // Claim the reset before messaging, and only if no other run got there first,
  // so overlapping runs can't both send it.
  const { data: claimed, error } = await db()
    .from("profiles")
    .update({ budget_reset_month: month, budget_alert_month: null, budget_alert_level: 0 })
    .eq("telegram_id", row.telegram_id)
    .or(`budget_reset_month.is.null,budget_reset_month.lt.${month}`)
    .select("telegram_id");
  if (error) throw error;
  if (!claimed?.length) return false;

  // First run for this user: just record the month, it isn't a new one to them.
  if (!row.budget_reset_month || !row.budget_alerts) return false;

  const budget = Number(row.budget_amount);
  const monthName = monthLabel(month).split(" ")[0];
  const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const fmt = (v: number) => formatMoney(v, row.budget_currency);
  await sendMessage(
    row.telegram_id,
    `🗓 New month, fresh budget! Your ${monthName} budget is ${fmt(budget)} ` +
      `— about ${fmt(budget / days)} a day.`,
  );
  return true;
}
