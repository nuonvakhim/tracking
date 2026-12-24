// Tells Telegram to deliver the bot's messages to this app. Run once per
// deployment URL (again whenever a dev tunnel's URL changes):
//   npm run bot:webhook -- https://your-app.example.com

const TIMEOUT_MS = 10_000;

const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret } = process.env;
const base = process.argv[2];

if (!token || !secret) fail("Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in .env or .env.local first.");
if (!/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
  fail("TELEGRAM_WEBHOOK_SECRET must be 16-256 characters: letters, digits, _ and - only.");
}
if (!base?.startsWith("https://")) fail("Usage: npm run bot:webhook -- https://tracking-xi-five.vercel.app");

const url = new URL("/api/telegram/webhook", base).href;
await call("setWebhook", {
  url,
  secret_token: secret,
  allowed_updates: ["message", "callback_query"],
});
await call("setMyCommands", {
  commands: [
    { command: "spending", description: "List what you've spent" },
    { command: "income", description: "List what you've earned" },
    { command: "budget", description: "See what's left to spend" },
    { command: "balance", description: "See your balance and savings" },
    { command: "app", description: "Open the app" },
    { command: "help", description: "How to add an entry" },
  ],
});
console.log(`Done. Telegram now sends bot messages to ${url}`);

async function call(method, payload) {
  let result;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    result = await res.json();
  } catch (err) {
    // Don't print the request: its URL contains the bot token.
    fail(`${method} failed: ${err.name}`);
  }
  if (!result.ok) fail(`${method} failed: ${result.description}`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
