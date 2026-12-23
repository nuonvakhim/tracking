-- Days a user has confirmed they spent nothing, so reminders stop asking about
-- them. Run after 0005_budget_reset.sql and BEFORE deploying the code that uses
-- it: reminders fail without this table.

create table if not exists public.no_spend_days (
  telegram_id bigint not null references public.profiles (telegram_id) on delete cascade,
  day         date not null,
  created_at  timestamptz not null default now(),
  primary key (telegram_id, day)
);

-- No policies, like the other tables: only the server's secret key has access.
alter table public.no_spend_days enable row level security;

-- Supabase no longer grants access to new tables automatically in every project.
grant select, insert, update, delete on public.no_spend_days to service_role;
