import { after } from "next/server";
import { HttpError, withUser } from "@/lib/server/auth";
import { checkBudgetAlert } from "@/lib/server/budgetAlerts";
import { db } from "@/lib/server/db";
import { toTransaction, TRANSACTION_COLUMNS, transactionInput } from "@/lib/server/transactions";
import { date, readJson } from "@/lib/server/validate";

// GET /api/transactions?from=YYYY-MM-DD&to=YYYY-MM-DD  (inclusive range)
export const GET = withUser(async (request, user) => {
  const params = new URL(request.url).searchParams;
  const from = date(params.get("from"));
  const to = date(params.get("to"));
  if (from > to) throw new HttpError(400, "`from` must be before `to`");

  const { data, error } = await db()
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("telegram_id", user.id)
    .gte("occurred_on", from)
    .lte("occurred_on", to)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;

  return Response.json({ transactions: (data ?? []).map(toTransaction) });
});

export const POST = withUser(async (request, user) => {
  const input = transactionInput(await readJson(request));

  const { data, error } = await db()
    .from("transactions")
    .insert({ ...input, telegram_id: user.id })
    .select(TRANSACTION_COLUMNS)
    .single();
  if (error) throw error;

  const transaction = toTransaction(data);
  // A failed alert must never fail the save, so it runs after the response.
  after(() =>
    checkBudgetAlert(user.id, transaction).catch((err) => console.error("Budget alert failed:", err)),
  );
  return Response.json({ transaction }, { status: 201 });
});
