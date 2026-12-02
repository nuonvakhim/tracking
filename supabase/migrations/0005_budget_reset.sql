-- Monthly budget reset: at the start of each month (in the user's timezone) the
-- budget alerts are re-armed and the user gets a "new month" Telegram message.
-- Run after 0004_budget_alerts.sql and 0004_reminders.sql.
--
-- budget_reset_month ('YYYY-MM') is the last month the reset ran for. It is null
-- until the first run, which only records the current month without messaging.

alter table public.profiles
  add column if not exists budget_reset_month text;
