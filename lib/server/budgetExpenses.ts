import { convert, monthRange } from "@/lib/format";
import type { Currency } from "@/lib/types";
import { db } from "./db";
import { getRate } from "./rates";

/** The month's expenses that count toward the budget, in the budget's currency. */
export async function budgetExpenses(
  telegramId: number,
  budget: { budget_currency: Currency; budget_excluded: string[] },
  month: string,
): Promise<{ amount: number; occurred_on: string }[]> {
  const { from, to } = monthRange(month);
  const [{ data, error }, rate] = await Promise.all([
    db()
      .from("transactions")
      .select("amount, currency, category, occurred_on")
      .eq("telegram_id", telegramId)
      .eq("type", "expense")
      .gte("occurred_on", from)
      .lte("occurred_on", to),
    getRate(),
  ]);
  if (error) throw error;

  const excluded = new Set(budget.budget_excluded);
  return (data ?? [])
    .filter((r) => !excluded.has(r.category))
    .map((r) => ({
      amount: convert(Number(r.amount), r.currency, budget.budget_currency, rate.khrPerUsd),
      occurred_on: r.occurred_on as string,
    }));
}
