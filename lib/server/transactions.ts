import type { Transaction } from "@/lib/types";

export const TRANSACTION_COLUMNS =
  "id, type, amount, currency, category, note, occurred_on, created_at";

export function toTransaction(row: unknown): Transaction {
  const tx = row as Transaction;
  return { ...tx, amount: Number(tx.amount) };
}
