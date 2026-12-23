import { timingSafeEqual } from "node:crypto";
import { handleUpdate, type TelegramUpdate } from "@/lib/server/bot";

// Telegram posts chat messages and button taps here. scripts/set-webhook.mjs
// registers this URL along with the secret Telegram sends back in each request;
// checking it is what makes the user ids in the body trustworthy.
export async function POST(request: Request) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) {
    console.error("TELEGRAM_WEBHOOK_SECRET must be set");
    return Response.json({ error: "Something went wrong" }, { status: 500 });
  }

  const expected = Buffer.from(secret);
  const actual = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") ?? "");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Always answer 200 from here on: Telegram redelivers failed updates, and one
  // that can't be handled would hold up the user's later messages.
  try {
    await handleUpdate((await request.json()) as TelegramUpdate, appUrl(request));
  } catch (err) {
    console.error("Telegram update failed:", err);
  }
  return Response.json({ ok: true });
}

/**
 * The app's public address: the host Telegram was told to post to. request.url
 * can't be used because behind a dev tunnel it is localhost, and Telegram only
 * opens Mini Apps over HTTPS.
 */
function appUrl(request: Request): string {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  return `https://${host}/`;
}
