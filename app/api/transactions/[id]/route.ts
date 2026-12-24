import { after } from "next/server";
import { HttpError, withUser } from "@/lib/server/auth";
import { checkBudgetAlert } from "@/lib/server/budgetAlerts";
import { db } from "@/lib/server/db";
import { toTransaction, TRANSACTION_COLUMNS, transactionInput } from "@/lib/server/transactions";
import { id as uuid, readJson } from "@/lib/server/validate";

// Replaces every editable field, so the body is the same as for POST /api/transactions.
export const PUT = withUser(async (request, user, ctx: RouteContext<"/api/transactions/[id]">) => {
  const id = uuid((await ctx.params).id);
  const input = transactionInput(await readJson(request));

  const { data, error } = await db()
    .from("transactions")
    .update(input)
    .eq("id", id)
    .eq("telegram_id", user.id)
    .select(TRANSACTION_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "This transaction was already deleted.");

  const transaction = toTransaction(data);
  // The edit may have raised this month's spending. A failed alert must never
  // fail the save, so it runs after the response.
  after(() =>
    checkBudgetAlert(user.id, transaction).catch((err) => console.error("Budget alert failed:", err)),
  );
  return Response.json({ transaction });
});

export const DELETE = withUser(async (_request, user, ctx: RouteContext<"/api/transactions/[id]">) => {
  const id = uuid((await ctx.params).id);

  const { data, error } = await db()
    .from("transactions")
    .delete()
    .eq("id", id)
    .eq("telegram_id", user.id)
    .select("id");
  if (error) throw error;
  if (!data?.length) throw new HttpError(404, "Not found");

  return new Response(null, { status: 204 });
});
