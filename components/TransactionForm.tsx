"use client";

import { useState, type FormEvent } from "react";
import { CATEGORIES } from "@/lib/categories";
import { api } from "@/lib/client/api";
import { useMoney } from "@/lib/client/money";
import { haptic } from "@/lib/client/telegram";
import { today } from "@/lib/format";
import type { Currency, Transaction, TxType } from "@/lib/types";
import { AmountInput, ErrorText, Field, PrimaryButton, Segmented, inputClass, parseAmount } from "./ui";

/** Adds a transaction, or edits `tx` when given. */
export function TransactionForm({
  tx,
  onSaved,
  onDelete,
}: {
  tx?: Transaction;
  onSaved: (tx: Transaction) => void;
  /** Asks for confirmation and deletes `tx`; settles when that is done or cancelled. */
  onDelete?: () => Promise<void>;
}) {
  const money = useMoney();
  const [type, setType] = useState<TxType>(tx?.type ?? "expense");
  const [amount, setAmount] = useState(tx ? String(tx.amount) : "");
  const [currency, setCurrency] = useState<Currency>(tx?.currency ?? money.currency);
  const [category, setCategory] = useState(tx?.category ?? CATEGORIES[type][0].id);
  const [note, setNote] = useState(tx?.note ?? "");
  const [date, setDate] = useState(() => tx?.occurred_on ?? today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const value = parseAmount(amount);
  const valid = Number.isFinite(value) && value > 0;

  function switchType(next: TxType) {
    if (next === type) return;
    setType(next);
    setCategory(next === tx?.type ? tx.category : CATEGORIES[next][0].id);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      const input = { type, amount: value, currency, category, note, occurred_on: date };
      const { transaction } = await (tx ? api.updateTransaction(tx.id, input) : api.addTransaction(input));
      haptic.success();
      onSaved(transaction);
    } catch (err) {
      haptic.error();
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function remove() {
    if (!onDelete || busy) return;
    setBusy(true);
    await onDelete();
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="space-y-4 pb-2">
      <Segmented
        value={type}
        onChange={switchType}
        options={[
          { value: "expense", label: "Expense" },
          { value: "income", label: "Income" },
        ]}
      />

      <AmountInput
        value={amount}
        onChange={setAmount}
        currency={currency}
        onCurrencyChange={setCurrency}
        autoFocus={!tx}
      />

      <div>
        <span className="mb-1.5 block text-[13px] text-hint">Category</span>
        <div className="grid grid-cols-4 gap-2">
          {CATEGORIES[type].map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={category === c.id}
              onClick={() => {
                haptic.tap();
                setCategory(c.id);
              }}
              className={`flex flex-col items-center gap-1 rounded-xl px-1 py-2 text-[12px] transition-colors ${
                category === c.id ? "bg-button text-button-fg" : "bg-secondary text-fg"
              }`}
            >
              <span className="text-xl" aria-hidden>
                {c.emoji}
              </span>
              <span className="w-full truncate text-center">{c.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-[1fr_auto] gap-3">
        <Field label="Note (optional)">
          <input
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder={type === "expense" ? "e.g. Lunch with team" : "e.g. October salary"}
            className={inputClass}
          />
        </Field>
        <Field label="Date">
          <input
            type="date"
            value={date}
            max={today()}
            onChange={(e) => setDate(e.target.value || today())}
            className={`${inputClass} w-[9.5rem]`}
          />
        </Field>
      </div>

      <ErrorText>{error}</ErrorText>
      <PrimaryButton type="submit" disabled={!valid || busy}>
        {busy ? "Saving…" : tx ? "Save changes" : `Save ${type}`}
      </PrimaryButton>
      {onDelete && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void remove()}
          className="w-full py-2 text-[15px] text-danger disabled:opacity-50"
        >
          Delete transaction
        </button>
      )}
    </form>
  );
}
