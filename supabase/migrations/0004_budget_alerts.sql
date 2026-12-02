-- Telegram alerts when spending reaches 80% and 100% of the monthly budget.
-- Run after 0003_budget.sql.
--
-- budget_alert_month / budget_alert_level remember the highest alert already
-- sent ('YYYY-MM', 80 or 100), so each one goes out at most once a month.

alter table public.profiles
  add column if not exists budget_alerts boolean not null default true,
  add column if not exists budget_alert_month text,
  add column if not exists budget_alert_level smallint not null default 0;
