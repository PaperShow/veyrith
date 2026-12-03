-- Results announced after 15:30 IST can only move the price in the next session.
-- date = IST announcement day (for display); session_date = first session that can react (for backtests).
alter table public.corporate_events add column session_date date;
update public.corporate_events set session_date = date where session_date is null;
alter table public.corporate_events alter column session_date set not null;
