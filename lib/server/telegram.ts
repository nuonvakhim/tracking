import { createHmac, timingSafeEqual } from "node:crypto";

export type TelegramUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
};

const MAX_AGE_SECONDS = 24 * 60 * 60;
const SEND_TIMEOUT_MS = 5_000;

/** Rows of buttons shown under a message; each sends data back or opens a Mini App. */
export type InlineKeyboard = (
  | { text: string; callback_data: string }
  | { text: string; web_app: { url: string } }
)[][];

/**
 * Sends a bot message to a user's private chat. One attempt, no retries. Fails
 * if the user has never started the bot or has blocked it.
 */
export function sendMessage(chatId: number, text: string, buttons?: InlineKeyboard): Promise<void> {
  return callBot("sendMessage", { chat_id: chatId, text, ...replyMarkup(buttons) });
}

/** Replaces a bot message's text and buttons; leaving out `buttons` removes them. */
export function editMessage(
  chatId: number,
  messageId: number,
  text: string,
  buttons?: InlineKeyboard,
): Promise<void> {
  return callBot("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...replyMarkup(buttons),
  });
}

/** Acknowledges a button tap so Telegram stops showing it as loading. */
export function answerCallbackQuery(id: string): Promise<void> {
  return callBot("answerCallbackQuery", { callback_query_id: id });
}

const replyMarkup = (buttons?: InlineKeyboard) =>
  buttons && { reply_markup: { inline_keyboard: buttons } };

/** One Bot API request with a timeout and no retries. */
async function callBot(method: string, payload: Record<string, unknown>): Promise<void> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN must be set");

  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  // Don't include the URL in errors: it contains the bot token.
  if (!res.ok) throw new Error(`Telegram ${method} failed (${res.status})`);
}

/**
 * Validates Telegram Mini App `initData` as described in
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * Returns the signed-in Telegram user, or null if the data is invalid or expired.
 */
export function validateInitData(initData: string, botToken: string): TelegramUser | null {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;

  const authDate = Number(params.get("auth_date"));
  if (!authDate || Date.now() / 1000 - authDate > MAX_AGE_SECONDS) return null;

  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = Buffer.from(hash, "hex");

  const matches = (excluded: string[]) => {
    const dataCheckString = [...params.entries()]
      .filter(([key]) => !excluded.includes(key))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    const actual = createHmac("sha256", secret).update(dataCheckString).digest();
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };

  // Newer clients also send an Ed25519 `signature` field; depending on client
  // version it may or may not be part of the HMAC payload. Both are HMAC-signed
  // with the bot token, so accepting either is equally safe.
  if (!matches(["hash"]) && !matches(["hash", "signature"])) return null;

  try {
    const user = JSON.parse(params.get("user") ?? "") as TelegramUser;
    return typeof user?.id === "number" ? user : null;
  } catch {
    return null;
  }
}
