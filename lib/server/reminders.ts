import { shiftDay, shortDay } from "@/lib/format";
import { db } from "./db";
import { sendMessage, type InlineKeyboard } from "./telegram";

/** Used until the user first opens the app, which reports their real timezone. */
const DEFAULT_TIMEZONE = "Asia/Phnom_Penh";
/** How many days a reminder looks back over, today included. */
const REMINDER_DAYS = 7;

/** Local hour (0-23) from which a reminder may be sent. */
const REMINDER_HOUR = 20;
const PAGE_SIZE = 500;
const CONCURRENCY = 10;

type ReminderRow = {
  telegram_id: number;
  first_name: string | null;
  timezone: string | null;
  reminder_last_sent: string | null;
  created_at: string;
};

/**
 * Messages every user who has reminders on, whose local time is past
 * REMINDER_HOUR, and who has a day in the last week with no expenses that they
 * haven't marked as "no spending". Meant to run from a scheduler (hourly or
 * daily); each user gets at most one message per local day.
 */
export async function sendExpenseReminders(
  now = new Date(),
): Promise<{ checked: number; sent: number; failed: number }> {
  let checked = 0;
  let sent = 0;
  let failed = 0;

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db()
      .from("profiles")
      .select("telegram_id, first_name, timezone, reminder_last_sent, created_at")
      .eq("reminders", true)
      .order("telegram_id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data ?? []) as ReminderRow[];

    for (let i = 0; i < rows.length; i += CONCURRENCY) {
      const results = await Promise.allSettled(
        rows.slice(i, i + CONCURRENCY).map((row) => remind(row, now)),
      );
      for (const result of results) {
        checked++;
        if (result.status === "rejected") {
          failed++;
          console.error("Expense reminder failed:", result.reason);
        } else if (result.value) {
          sent++;
        }
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return { checked, sent, failed };
}

/** Returns true if a reminder was sent. */
async function remind(row: ReminderRow, now: Date): Promise<boolean> {
  const local = userTime(row.timezone, now);
  if (local.hour < REMINDER_HOUR) return false;
  if (row.reminder_last_sent && row.reminder_last_sent >= local.date) return false;

  const days = await missedDays(row, local.date);
  if (!days.length) return false;

  // Record the reminder before sending it, and only if no other run got there
  // first, so overlapping runs can't both send it.
  const { data: claimed, error: claimError } = await db()
    .from("profiles")
    .update({ reminder_last_sent: local.date })
    .eq("telegram_id", row.telegram_id)
    .or(`reminder_last_sent.is.null,reminder_last_sent.lt.${local.date}`)
    .select("telegram_id");
  if (claimError) throw claimError;
  if (!claimed?.length) return false;

  const name = row.first_name ? `, ${row.first_name}` : "";
  const { text, buttons } = missedDaysMessage(days, local.date);
  await sendMessage(row.telegram_id, `📝 Hi${name}! ${text}`, buttons);
  return true;
}

/**
 * Days in the week up to `today` with no expense and not marked as "no
 * spending", oldest first. Days before the user joined don't count.
 */
export async function missedDays(
  user: { telegram_id: number; timezone: string | null; created_at: string },
  today: string,
): Promise<string[]> {
  const joined = userTime(user.timezone, new Date(user.created_at)).date;
  const weekStart = shiftDay(today, 1 - REMINDER_DAYS);
  const from = joined > weekStart ? joined : weekStart;

  const [expenses, noSpend] = await Promise.all([
    db()
      .from("transactions")
      .select("occurred_on")
      .eq("telegram_id", user.telegram_id)
      .eq("type", "expense")
      .gte("occurred_on", from)
      .lte("occurred_on", today),
    db()
      .from("no_spend_days")
      .select("day")
      .eq("telegram_id", user.telegram_id)
      .gte("day", from)
      .lte("day", today),
  ]);
  if (expenses.error) throw expenses.error;
  if (noSpend.error) throw noSpend.error;

  const done = new Set<string>([
    ...expenses.data.map((r) => r.occurred_on),
    ...noSpend.data.map((r) => r.day),
  ]);
  const days: string[] = [];
  for (let day = from; day <= today; day = shiftDay(day, 1)) if (!done.has(day)) days.push(day);
  return days;
}

/**
 * Asks about `days` (at least one). Button data is "none:<from>:<to>": mark the
 * missed days in that range as "no spending".
 */
export function missedDaysMessage(
  days: string[],
  today: string,
): { text: string; buttons: InlineKeyboard } {
  const label = (day: string) => (day === today ? "Today" : shortDay(day));
  const button = (text: string, from: string, to: string) => ({
    text,
    callback_data: `none:${from}:${to}`,
  });

  if (days.length === 1) {
    const [day] = days;
    const isToday = day === today;
    return {
      text: isToday
        ? "You haven't added any expenses today. Reply with one, like “5 coffee”, so your budget stays accurate."
        : `You have no expenses for ${label(day)}. Reply with one, like “5 coffee ${typedDay(day)}”, so your budget stays accurate.`,
      buttons: [[button(`🚫 No spending ${isToday ? "today" : `on ${label(day)}`}`, day, day)]],
    };
  }

  const buttons: InlineKeyboard = [];
  for (let i = 0; i < days.length; i += 2) {
    buttons.push(days.slice(i, i + 2).map((day) => button(`🚫 ${label(day)}`, day, day)));
  }
  buttons.push([button("🚫 No spending on all of these", days[0], days[days.length - 1])]);
  return {
    text: [
      "You have no expenses for:",
      ...days.map((day) => `• ${label(day)}`),
      "",
      `To add one, reply with the day, like “5 coffee ${typedDay(days[0])}”.`,
      "If you spent nothing on a day, tap it below.",
    ].join("\n"),
    buttons,
  };
}

/** "21/12", the way a day is typed to the bot. */
const typedDay = (isoDate: string) => `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;

/** The user's wall-clock date and hour, in Cambodia time if their timezone isn't known. */
export function userTime(timeZone: string | null, at: Date): { date: string; hour: number } {
  return (timeZone && localTime(timeZone, at)) || localTime(DEFAULT_TIMEZONE, at)!;
}

/** The wall-clock date and hour in `timeZone`, or null if the zone is unknown. */
export function localTime(timeZone: string, now: Date): { date: string; hour: number } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
  } catch {
    return null;
  }
}
