import { findCategory } from "@/lib/categories";
import {
  convert,
  formatMoney,
  monthKeyOf,
  monthLabel,
  monthRange,
  shiftDay,
  shiftMonth,
  shortDay,
} from "@/lib/format";
import type { Currency, Transaction } from "@/lib/types";
import { db } from "./db";
import { getRate } from "./rates";
import type { InlineKeyboard } from "./telegram";
import { toTransaction, TRANSACTION_COLUMNS } from "./transactions";

const PERIODS = [
  { id: "today", label: "Today" },
  { id: "week", label: "Last 7 days" },
  { id: "month", label: "This month" },
  { id: "last-month", label: "Last month" },
] as const;
export type SpendingPeriod = (typeof PERIODS)[number]["id"];

/** Telegram allows 4096 characters; this leaves room for the "and more" line. */
const MAX_LENGTH = 4000;

export function isSpendingPeriod(value: string): value is SpendingPeriod {
  return PERIODS.some((p) => p.id === value);
}

/**
 * Lists the user's expenses in `period`, newest first, with totals in their
 * display currency. Button data is "spend:<period>". `today` is their local date.
 */
export async function spendingMessage(
  telegramId: number,
  currency: Currency,
  period: SpendingPeriod,
  today: string,
): Promise<{ text: string; buttons: InlineKeyboard }> {
  const { from, to, title } = periodRange(period, today);
  const { data, error } = await db()
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("telegram_id", telegramId)
    .eq("type", "expense")
    .gte("occurred_on", from)
    .lte("occurred_on", to)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;

  const expenses = (data ?? []).map(toTransaction);
  const buttons = periodButtons(period);
  if (!expenses.length) return { text: `💸 ${title}\n\nNo expenses recorded.`, buttons };

  // The rate is only needed when something was paid in the other currency.
  const khrPerUsd = expenses.some((tx) => tx.currency !== currency) ? (await getRate()).khrPerUsd : 1;
  const total = (txs: Transaction[]) => {
    const sum = txs.reduce((s, tx) => s + convert(tx.amount, tx.currency, currency, khrPerUsd), 0);
    const isConverted = txs.some((tx) => tx.currency !== currency);
    return { sum, text: `${isConverted ? "≈ " : ""}${formatMoney(sum, currency)}` };
  };

  const count = `${expenses.length} ${expenses.length === 1 ? "expense" : "expenses"}`;
  let text = `💸 ${title}\nTotal: ${total(expenses).text} (${count})`;

  if (from !== to) {
    const categories = [...groupBy(expenses, (tx) => tx.category)]
      .map(([id, txs]) => ({ ...findCategory("expense", id), total: total(txs) }))
      .sort((a, b) => b.total.sum - a.total.sum);
    text += `\n\n${categories.map((c) => `${c.emoji} ${c.label}: ${c.total.text}`).join("\n")}`;
  }

  let listed = 0;
  list: for (const [day, txs] of groupBy(expenses, (tx) => tx.occurred_on)) {
    let heading = from === to ? "\n" : `\n\n📅 ${shortDay(day)}: ${total(txs).text}`;
    for (const tx of txs) {
      const line = `${heading}\n• ${describe(tx)}`;
      if (text.length + line.length > MAX_LENGTH) break list;
      text += line;
      heading = "";
      listed++;
    }
  }
  if (listed < expenses.length) {
    text += `\n\n…and ${expenses.length - listed} more. Send /app to see them all.`;
  }
  return { text, buttons };
}

function periodRange(
  period: SpendingPeriod,
  today: string,
): { from: string; to: string; title: string } {
  switch (period) {
    case "today":
      return { from: today, to: today, title: `Today, ${shortDay(today)}` };
    case "week": {
      const from = shiftDay(today, -6);
      return { from, to: today, title: `${shortDay(from)} – ${shortDay(today)}` };
    }
    case "month":
    case "last-month": {
      const month = shiftMonth(monthKeyOf(today), period === "month" ? 0 : -1);
      return { ...monthRange(month), title: monthLabel(month) };
    }
  }
}

function periodButtons(current: SpendingPeriod): InlineKeyboard {
  const buttons = PERIODS.map(({ id, label }) => ({
    text: id === current ? `✓ ${label}` : label,
    callback_data: `spend:${id}`,
  }));
  return [buttons.slice(0, 2), buttons.slice(2)];
}

function describe(tx: Transaction): string {
  const { emoji, label } = findCategory("expense", tx.category);
  return `${formatMoney(tx.amount, tx.currency)} · ${emoji} ${label}${tx.note ? ` · ${tx.note}` : ""}`;
}

/** Groups in order of first appearance. */
function groupBy(txs: Transaction[], key: (tx: Transaction) => string): Map<string, Transaction[]> {
  const groups = new Map<string, Transaction[]>();
  for (const tx of txs) {
    const group = groups.get(key(tx));
    if (group) group.push(tx);
    else groups.set(key(tx), [tx]);
  }
  return groups;
}
