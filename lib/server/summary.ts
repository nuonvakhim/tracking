import type { Summary } from "@/lib/types";
import { db } from "./db";

type SummaryRow = {
  currency: string;
  total_income: number | string;
  total_expense: number | string;
  total_saved: number | string;
};

export async function getSummary(telegramId: number): Promise<Summary> {
  const { data, error } = await db().rpc("user_summary", { p_telegram_id: telegramId });
  if (error) throw error;

  const summary: Summary = {
    USD: { income: 0, expense: 0, saved: 0 },
    KHR: { income: 0, expense: 0, saved: 0 },
  };
  for (const row of (data ?? []) as SummaryRow[]) {
    const currency = row.currency as keyof Summary;
    if (!summary[currency]) continue;
    summary[currency] = {
      income: Number(row.total_income),
      expense: Number(row.total_expense),
      saved: Number(row.total_saved),
    };
  }
  return summary;
}
