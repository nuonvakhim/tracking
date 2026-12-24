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
import type { Currency, Transaction, TxType } from "@/lib/types";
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
export type ListPeriod = (typeof PERIODS)[number]["id"];

/** `action` starts the period buttons' data. */
const LISTS: Record<TxType, { action: string; icon: string; empty: string; one: string; many: string }> = {
  expense: { action: "spend", icon: "💸", empty: "No expenses recorded.", one: "expense", many: "expenses" },
  income: { action: "income", icon: "💵", empty: "No income recorded.", one: "entry", many: "entries" },
};

/** Telegram allows 4096 characters; this leaves room for the "and more" line. */
const MAX_LENGTH = 4000;

/** Reads "<action>:<period>" button data, or null if it isn't from a list. */
export function parseListButton(data: string): { type: TxType; period: ListPeriod } | null {
  const [action, id] = data.split(":");
  const type = (["expense", "income"] as const).find((t) => LISTS[t].action === action);
  const period = PERIODS.find((p) => p.id === id)?.id;
  return type && period ? { type, period } : null;
}

/**
 * Lists the user's expenses or income in `period`, newest first, with totals in
 * their display currency. `today` is their local date.
 */
export async function transactionListMessage(
  telegramId: number,
  currency: Currency,
  type: TxType,
  period: ListPeriod,
  today: string,
): Promise<{ text: string; buttons: InlineKeyboard }> {
  const list = LISTS[type];
  const { from, to, title } = periodRange(period, today);
  const { data, error } = await db()
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("telegram_id", telegramId)
    .eq("type", type)
    .gte("occurred_on", from)
    .lte("occurred_on", to)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;

  const entries = (data ?? []).map(toTransaction);
  const buttons = periodButtons(list.action, period);
  if (!entries.length) return { text: `${list.icon} ${title}\n\n${list.empty}`, buttons };

  // The rate is only needed when an entry is in the other currency.
  const khrPerUsd = entries.some((tx) => tx.currency !== currency) ? (await getRate()).khrPerUsd : 1;
  const total = (txs: Transaction[]) => {
    const sum = txs.reduce((s, tx) => s + convert(tx.amount, tx.currency, currency, khrPerUsd), 0);
    const isConverted = txs.some((tx) => tx.currency !== currency);
    return { sum, text: `${isConverted ? "≈ " : ""}${formatMoney(sum, currency)}` };
  };

  const count = `${entries.length} ${entries.length === 1 ? list.one : list.many}`;
  let text = `${list.icon} ${title}\nTotal: ${total(entries).text} (${count})`;

  if (from !== to) {
    const categories = [...groupBy(entries, (tx) => tx.category)]
      .map(([id, txs]) => ({ ...findCategory(type, id), total: total(txs) }))
      .sort((a, b) => b.total.sum - a.total.sum);
    text += `\n\n${categories.map((c) => `${c.emoji} ${c.label}: ${c.total.text}`).join("\n")}`;
  }

  let listed = 0;
  days: for (const [day, txs] of groupBy(entries, (tx) => tx.occurred_on)) {
    let heading = from === to ? "\n" : `\n\n📅 ${shortDay(day)}: ${total(txs).text}`;
    for (const tx of txs) {
      const line = `${heading}\n• ${describe(tx)}`;
      if (text.length + line.length > MAX_LENGTH) break days;
      text += line;
      heading = "";
      listed++;
    }
  }
  if (listed < entries.length) {
    text += `\n\n…and ${entries.length - listed} more. Send /app to see them all.`;
  }
  return { text, buttons };
}

function periodRange(
  period: ListPeriod,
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

function periodButtons(action: string, current: ListPeriod): InlineKeyboard {
  const buttons = PERIODS.map(({ id, label }) => ({
    text: id === current ? `✓ ${label}` : label,
    callback_data: `${action}:${id}`,
  }));
  return [buttons.slice(0, 2), buttons.slice(2)];
}

function describe(tx: Transaction): string {
  const { emoji, label } = findCategory(tx.type, tx.category);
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
