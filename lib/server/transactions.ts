import { categoryIds } from "@/lib/categories";
import { CURRENCIES, type Transaction, type TxType } from "@/lib/types";
import { amount, date, oneOf, text } from "./validate";

const TYPES: readonly TxType[] = ["income", "expense"];

export const TRANSACTION_COLUMNS =
  "id, type, amount, currency, category, note, occurred_on, created_at";

export function toTransaction(row: unknown): Transaction {
  const tx = row as Transaction;
  return { ...tx, amount: Number(tx.amount) };
}

/** Validates the fields a user can set on a transaction. */
export function transactionInput(body: Record<string, unknown>) {
  const type = oneOf(body.type, TYPES);
  return {
    type,
    amount: amount(body.amount),
    currency: oneOf(body.currency, CURRENCIES),
    category: oneOf(body.category, categoryIds(type)),
    note: text(body.note, { max: 200 }),
    occurred_on: date(body.occurred_on),
  };
}
