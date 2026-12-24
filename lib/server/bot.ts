import { createHash } from "node:crypto";
import { after } from "next/server";
import { CATEGORIES, categoryIds, findCategory } from "@/lib/categories";
import { formatMoney, shortDay } from "@/lib/format";
import { parseQuickEntry, type QuickEntryError } from "@/lib/quickEntry";
import type { Currency, Transaction, TxType } from "@/lib/types";
import { checkBudgetAlert } from "./budgetAlerts";
import { db } from "./db";
import { missedDays, missedDaysMessage, userTime } from "./reminders";
import { isSpendingPeriod, spendingMessage, type SpendingPeriod } from "./spending";
import {
  answerCallbackQuery,
  editMessage,
  sendMessage,
  type InlineKeyboard,
  type TelegramUser,
} from "./telegram";
import { toTransaction, TRANSACTION_COLUMNS } from "./transactions";

/** The parts of a Telegram Update the bot uses. */
export type TelegramUpdate = {
  message?: {
    message_id: number;
    /** Unix seconds. */
    date: number;
    chat: { id: number; type: string };
    from?: TelegramUser;
    text?: string;
  };
  callback_query?: {
    id: string;
    from: TelegramUser;
    data?: string;
    /** `date` is 0 when the message is too old for Telegram to return. */
    message?: { message_id: number; date: number; chat: { id: number; type: string } };
  };
};

type Message = NonNullable<TelegramUpdate["message"]>;
type CallbackQuery = NonNullable<TelegramUpdate["callback_query"]>;

const UNIQUE_VIOLATION = "23505";

const HELP = [
  "Send me an amount and what it was for, and I'll save it:",
  "",
  "5 coffee",
  "lunch 12000r",
  "$3.50 grab to work",
  "+500 salary",
  "5 coffee yesterday",
  "5 coffee 21/12",
  "",
  "• Start the amount with + for income.",
  "• Add $ or r (៛) to choose the currency. Otherwise I use the one selected in the app.",
  "• 20k means 20,000.",
  "• Add yesterday or a date (day/month) for another day.",
  "",
  "Send /spending to see what you've spent, or /app to open the app.",
].join("\n");

const PARSE_ERRORS: Record<QuickEntryError, string> = {
  "no-amount": "I couldn't find an amount in that. Try “5 coffee” or “lunch 12000r”, or send /help.",
  "many-amounts":
    "I see more than one number, so I didn't save anything. Mark the amount with $ or r, like “2 coffees $5”, and send one entry per message.",
  "bad-amount": "That amount doesn't look right, so I didn't save it.",
  "long-note": "That note is too long, so I didn't save it. Please keep it under 200 characters.",
  "bad-date":
    "I couldn't use that date, so I didn't save it. Write one date as day/month, like 21/12, that isn't in the future. If it's more than a month ago, add the year, like 21/12/2025.",
};

/**
 * Handles one webhook update. Only private chats are supported; the rest is
 * ignored. `appUrl` is the Mini App's HTTPS address.
 */
export async function handleUpdate(update: TelegramUpdate, appUrl: string): Promise<void> {
  const { message, callback_query: query } = update;
  if (message?.from && message.chat.type === "private") {
    await handleMessage(message, message.from, appUrl);
  } else if (query?.message?.chat.type === "private") {
    try {
      await handleButton(query, query.message);
    } catch (err) {
      console.error("Bot button failed:", err);
      await sendMessage(query.message.chat.id, "Something went wrong. Please try that again.");
    }
  }
}

async function handleMessage(message: Message, user: TelegramUser, appUrl: string): Promise<void> {
  const text = message.text?.trim();
  if (!text || text.startsWith("/")) {
    // Commands can carry the bot's name ("/app@my_bot") or arguments.
    const command = text?.split(/[\s@]/)[0].toLowerCase();
    if (command === "/spending") {
      await sendSpending(message.chat.id, user);
      return;
    }
    await sendMessage(message.chat.id, command === "/app" ? "Tap the button to open your tracker." : HELP, [
      [{ text: "📱 Open app", web_app: { url: appUrl } }],
    ]);
    return;
  }

  let entry: ReturnType<typeof parseQuickEntry>;
  let tx: Transaction | null;
  try {
    const profile = await ensureProfile(user);
    entry = parseQuickEntry(text, userTime(profile.timezone, new Date(message.date * 1000)).date);
    if ("error" in entry) {
      await sendMessage(message.chat.id, PARSE_ERRORS[entry.error]);
      return;
    }

    const { data, error } = await db()
      .from("transactions")
      .insert({
        id: transactionId(message),
        telegram_id: user.id,
        type: entry.type,
        amount: entry.amount,
        currency: entry.currency ?? profile.currency,
        category: entry.category ?? "other",
        note: entry.note,
        occurred_on: entry.occurred_on,
      })
      .select(TRANSACTION_COLUMNS)
      .single();
    if (error && error.code !== UNIQUE_VIOLATION) throw error;
    tx = error ? null : toTransaction(data);
  } catch (err) {
    console.error("Bot entry failed:", err);
    await sendMessage(message.chat.id, "Something went wrong and I couldn't save that. Please try again.");
    return;
  }
  // Telegram delivered the same message twice; it's already saved and answered.
  if (!tx) return;

  scheduleBudgetAlert(user.id, tx);
  await sendMessage(
    message.chat.id,
    entry.category ? describe(tx) : `${describe(tx)}\n\nWhich category is it?`,
    entry.category ? entryButtons(tx) : categoryButtons(tx),
  );
}

async function sendSpending(chatId: number, user: TelegramUser): Promise<void> {
  let reply: Awaited<ReturnType<typeof spendingFor>>;
  try {
    reply = await spendingFor(user, "today");
  } catch (err) {
    console.error("Bot spending list failed:", err);
    await sendMessage(chatId, "Something went wrong and I couldn't load your spending. Please try again.");
    return;
  }
  await sendMessage(chatId, reply.text, reply.buttons);
}

async function spendingFor(user: TelegramUser, period: SpendingPeriod) {
  const profile = await ensureProfile(user);
  const today = userTime(profile.timezone, new Date()).date;
  return spendingMessage(user.id, profile.currency, period, today);
}

/**
 * Button data is "<action>:<transaction id>[:<category>]", "none:<from>:<to>"
 * on a reminder, or "spend:<period>" on a spending list. Telegram allows 64 bytes.
 */
async function handleButton(
  query: CallbackQuery,
  message: NonNullable<CallbackQuery["message"]>,
): Promise<void> {
  // Stops the button's loading spinner. Not worth failing the action over.
  await answerCallbackQuery(query.id).catch((err) => console.error(err));

  const [action, id, category] = (query.data ?? "").split(":");
  const edit = (text: string, buttons?: InlineKeyboard) =>
    // The change itself is already saved by now, and Telegram rejects edits that
    // change nothing (a double tap), so a failed edit is only logged.
    editMessage(message.chat.id, message.message_id, text, buttons).catch((err) => console.error(err));

  if (action === "none") {
    const sentAt = message.date ? new Date(message.date * 1000) : new Date();
    const reply = await markNoSpending(query.from.id, sentAt, id, category);
    await edit(reply.text, reply.buttons);
    return;
  }
  if (action === "spend") {
    if (!isSpendingPeriod(id)) return;
    const reply = await spendingFor(query.from, id);
    await edit(reply.text, reply.buttons);
    return;
  }

  const { data, error } = await db()
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("id", id)
    .eq("telegram_id", query.from.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    await edit("This entry was already deleted.");
    return;
  }
  const tx = toTransaction(data);

  if (action === "pick") {
    await edit(`${describe(tx)}\n\nWhich category is it?`, categoryButtons(tx));
  } else if (action === "undo") {
    const { error: deleteError } = await db()
      .from("transactions")
      .delete()
      .eq("id", tx.id)
      .eq("telegram_id", query.from.id);
    if (deleteError) throw deleteError;
    await edit(`↩️ Removed: ${summary(tx)}`);
  } else if (action === "cat" && categoryIds(tx.type).includes(category)) {
    const { error: updateError } = await db()
      .from("transactions")
      .update({ category })
      .eq("id", tx.id)
      .eq("telegram_id", query.from.id);
    if (updateError) throw updateError;
    const updated = { ...tx, category };
    // The new category may count toward the budget when the old one didn't.
    scheduleBudgetAlert(query.from.id, updated);
    await edit(describe(updated), entryButtons(updated));
  }
}

/**
 * Marks the still-missed days from `from` to `to` as "no spending" and returns
 * the reminder's new content. Only days that reminder could have asked about can
 * be marked, whatever the button data says.
 */
async function markNoSpending(
  telegramId: number,
  sentAt: Date,
  from: string,
  to: string,
): Promise<{ text: string; buttons?: InlineKeyboard }> {
  const { data: profile, error } = await db()
    .from("profiles")
    .select("telegram_id, timezone, created_at")
    .eq("telegram_id", telegramId)
    .single<{ telegram_id: number; timezone: string | null; created_at: string }>();
  if (error) throw error;

  const today = userTime(profile.timezone, sentAt).date;
  const missed = await missedDays(profile, today);
  const marked = missed.filter((day) => day >= from && day <= to);
  if (marked.length) {
    const { error: insertError } = await db()
      .from("no_spend_days")
      .upsert(
        marked.map((day) => ({ telegram_id: telegramId, day })),
        { onConflict: "telegram_id,day", ignoreDuplicates: true },
      );
    if (insertError) throw insertError;
  }

  const left = missed.filter((day) => !marked.includes(day));
  if (!left.length) return { text: "✅ All caught up. I won't ask about those days again." };
  // "Today" would be wrong if this reminder is from an earlier day.
  const isCurrent = userTime(profile.timezone, new Date()).date === today;
  return missedDaysMessage(left, isCurrent ? today : "");
}

/** Creates the profile if the user has never opened the app. */
async function ensureProfile(
  user: TelegramUser,
): Promise<{ currency: Currency; timezone: string | null }> {
  const { data, error } = await db()
    .from("profiles")
    .upsert(
      {
        telegram_id: user.id,
        first_name: user.first_name ?? null,
        username: user.username ?? null,
      },
      { onConflict: "telegram_id" },
    )
    .select("currency, timezone")
    .single<{ currency: Currency; timezone: string | null }>();
  if (error) throw error;
  return data;
}

/**
 * A UUID derived from the chat message, so if Telegram redelivers an update the
 * second insert hits the primary key instead of saving the entry twice.
 */
function transactionId(message: Message): string {
  const hex = createHash("sha256")
    .update(`telegram:${message.chat.id}:${message.message_id}`)
    .digest("hex");
  // Version 8 (custom) and the standard variant bits.
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `a${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function scheduleBudgetAlert(telegramId: number, tx: Transaction): void {
  after(() =>
    checkBudgetAlert(telegramId, tx).catch((err) => console.error("Budget alert failed:", err)),
  );
}

function summary(tx: Transaction): string {
  const { emoji, label } = findCategory(tx.type, tx.category);
  const money = formatMoney(tx.type === "income" ? tx.amount : -tx.amount, tx.currency, { sign: true });
  return `${money} · ${emoji} ${label}${tx.note ? ` · ${tx.note}` : ""}`;
}

const describe = (tx: Transaction) =>
  `✅ Saved ${tx.type}\n${summary(tx)}\n📅 ${shortDay(tx.occurred_on)}`;

function entryButtons(tx: Transaction): InlineKeyboard {
  return [
    [
      { text: "🏷 Change category", callback_data: `pick:${tx.id}` },
      { text: "↩️ Undo", callback_data: `undo:${tx.id}` },
    ],
  ];
}

function categoryButtons(tx: { id: string; type: TxType }): InlineKeyboard {
  const buttons = CATEGORIES[tx.type].map((c) => ({
    text: `${c.emoji} ${c.label}`,
    callback_data: `cat:${tx.id}:${c.id}`,
  }));
  const rows: InlineKeyboard = [];
  for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
  rows.push([{ text: "↩️ Undo", callback_data: `undo:${tx.id}` }]);
  return rows;
}
