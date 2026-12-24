import { balanceOf } from "@/lib/balance";
import { budgetStatus } from "@/lib/budget";
import { findCategory } from "@/lib/categories";
import { formatMoney, monthKeyOf, monthLabel } from "@/lib/format";
import { CURRENCIES, type Currency } from "@/lib/types";
import { budgetExpenses } from "./budgetExpenses";
import { getRate } from "./rates";
import { getSummary } from "./summary";

/** The bot's /balance reply, in the user's display currency. */
export async function balanceText(telegramId: number, currency: Currency): Promise<string> {
  const summary = await getSummary(telegramId);
  // The rate is only needed when there is money in the other currency.
  const isConverted = CURRENCIES.some(
    (c) => c !== currency && Object.values(summary[c]).some((total) => total !== 0),
  );
  const khrPerUsd = isConverted ? (await getRate()).khrPerUsd : 1;
  const { available, saved } = balanceOf(summary, currency, khrPerUsd);
  const fmt = (v: number) => `${isConverted ? "≈ " : ""}${formatMoney(v, currency)}`;
  return `💰 Available balance: ${fmt(available)}\n🐷 In savings: ${fmt(saved)}`;
}

export type BudgetColumns = {
  budget_amount: number | string | null;
  budget_currency: Currency;
  budget_excluded: string[];
};

/**
 * The bot's /budget reply, in the budget's currency, or null if the user has no
 * budget. `today` is their local date.
 */
export async function budgetText(
  telegramId: number,
  profile: BudgetColumns,
  today: string,
): Promise<string | null> {
  if (profile.budget_amount == null) return null;
  const budget = Number(profile.budget_amount);
  const month = monthKeyOf(today);
  const s = budgetStatus(budget, await budgetExpenses(telegramId, profile, month), today);
  const fmt = (v: number) => formatMoney(v, profile.budget_currency);

  const lines = [
    s.leftToday < 0
      ? `⚠️ Over today's budget by ${fmt(-s.leftToday)}`
      : `🎯 Left to spend today: ${fmt(s.leftToday)}`,
    `Spent ${fmt(s.spentToday)} of ${fmt(s.allowance)} today`,
    "",
    `📅 ${monthLabel(month)}: ${
      s.leftMonth < 0
        ? `${fmt(-s.leftMonth)} over your ${fmt(budget)} budget`
        : `${fmt(s.leftMonth)} left of ${fmt(budget)}`
    }`,
    s.daysLeft === 1 ? "Today is the last day of the month" : `${s.daysLeft} days left, including today`,
  ];
  if (profile.budget_excluded.length) {
    const labels = profile.budget_excluded.map((id) => findCategory("expense", id).label);
    lines.push("", `Not counted: ${labels.join(", ")}`);
  }
  return lines.join("\n");
}
