-- M4: risk profiles, paper deployments, orders / fills / trades / positions, daily snapshots,
-- an append-only risk event log and a per-user kill switch.
--
-- Everything is owner-only. Users can create risk profiles and *request* a deployment; the worker
-- (service role) runs the promotion gate and the daily cycle. Status changes and the kill switch go
-- through functions that log a risk event in the same transaction.

-- ---------------------------------------------------------------- risk profiles

create table public.risk_profiles (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 80),
  limits      jsonb not null default '{}' check (jsonb_typeof(limits) = 'object'),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index risk_profiles_owner_idx on public.risk_profiles (owner, created_at);
create trigger risk_profiles_touch before update on public.risk_profiles
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- critique review (promotion gate item 4)

alter table public.backtest_runs add column critique_reviewed_at timestamptz;

create function public.mark_critique_reviewed(p_run_id uuid, p_reviewed boolean default true)
returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare v timestamptz;
begin
  update public.backtest_runs
     set critique_reviewed_at = case when p_reviewed then now() else null end
   where id = p_run_id and owner = auth.uid() and status = 'done'
  returning critique_reviewed_at into v;
  if not found then raise exception 'Run not found'; end if;
  return v;
end;
$$;
revoke all on function public.mark_critique_reviewed(uuid, boolean) from public, anon;
grant execute on function public.mark_critique_reviewed(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- deployments

create table public.deployments (
  id               uuid primary key default gen_random_uuid(),
  owner            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 120),
  source_run_id    uuid not null references public.backtest_runs(id) on delete restrict,
  risk_profile_id  uuid references public.risk_profiles(id) on delete set null,
  capital          double precision not null check (capital between 10000 and 1000000000),
  mode             text not null default 'paper' check (mode in ('paper')),
  status           text not null default 'pending'
                   check (status in ('pending', 'rejected', 'active', 'paused', 'stopped')),
  status_reason    text,
  -- Frozen by the worker when the gate passes: the deployment never changes under you.
  strategy_name    text,
  definition       jsonb,
  costs            jsonb,
  universe         text[],
  limits           jsonb,
  baseline         jsonb,
  gate             jsonb,           -- the promotion-gate checklist, pass or fail
  first_session    date,            -- first session whose close is used for decisions
  last_session     date,            -- last session processed by the daily cycle
  state            jsonb,           -- the engine's book, resumed each session
  activated_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index deployments_owner_idx on public.deployments (owner, created_at desc);
create index deployments_running_idx on public.deployments (status) where status in ('pending', 'active', 'paused', 'stopped');
create trigger deployments_touch before update on public.deployments
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- orders, fills, trades, positions, daily

create table public.orders (
  id               bigint generated always as identity primary key,
  owner            uuid not null references auth.users(id) on delete cascade,
  deployment_id    uuid not null references public.deployments(id) on delete cascade,
  idempotency_key  text not null unique,   -- deployment|symbol|side|session
  session_date     date not null,           -- the close the decision was made on
  symbol           text not null,
  side             text not null check (side in ('buy', 'sell')),
  status           text not null check (status in ('proposed', 'approved', 'rejected', 'filled', 'cancelled')),
  qty              int,
  max_qty          int,                     -- cap set by the risk engine (null = none)
  intended_price   double precision,
  reason           text,                    -- the risk decision (or exit reason)
  checks           jsonb not null default '[]',
  inputs           jsonb not null default '{}',
  fill_price       double precision,
  filled_qty       int,
  filled_session   date,
  note             text,                    -- what happened at the open
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index orders_deployment_idx on public.orders (deployment_id, session_date desc);
create index orders_owner_idx on public.orders (owner, session_date desc);
create trigger orders_touch before update on public.orders
  for each row execute function public.touch_updated_at();

create table public.fills (
  id             bigint generated always as identity primary key,
  owner          uuid not null references auth.users(id) on delete cascade,
  deployment_id  uuid not null references public.deployments(id) on delete cascade,
  order_id       bigint references public.orders(id) on delete set null,
  session_date   date not null,
  symbol         text not null,
  side           text not null check (side in ('buy', 'sell')),
  qty            int not null,
  price          double precision not null,
  costs          double precision not null,
  reason         text,
  created_at     timestamptz not null default now()
);
create index fills_deployment_idx on public.fills (deployment_id, session_date desc);

create table public.paper_trades (
  id             bigint generated always as identity primary key,
  owner          uuid not null references auth.users(id) on delete cascade,
  deployment_id  uuid not null references public.deployments(id) on delete cascade,
  symbol         text not null,
  entry_date     date not null,
  exit_date      date not null,
  entry_price    double precision not null,
  exit_price     double precision not null,
  qty            int not null,
  pnl            double precision not null,
  pnl_pct        double precision not null,
  r              double precision,
  hold_days      int not null,
  reason         text not null,
  costs          double precision not null,
  created_at     timestamptz not null default now()
);
create index paper_trades_deployment_idx on public.paper_trades (deployment_id, exit_date desc);

create table public.positions (
  deployment_id   uuid not null references public.deployments(id) on delete cascade,
  symbol          text not null,
  owner           uuid not null references auth.users(id) on delete cascade,
  qty             int not null,
  avg_price       double precision not null,
  stop            double precision,
  target          double precision,
  opened_on       date not null,
  last_close      double precision,
  market_value    double precision,
  unrealised_pnl  double precision,
  risk_per_share  double precision,
  sector          text,
  pending_exit    text,
  as_of           date not null,
  primary key (deployment_id, symbol)
);

create table public.portfolio_daily (
  deployment_id   uuid not null references public.deployments(id) on delete cascade,
  session_date    date not null,
  owner           uuid not null references auth.users(id) on delete cascade,
  equity          double precision not null,
  cash            double precision not null,
  invested        double precision not null,
  exposure_pct    double precision,
  peak            double precision,
  drawdown_pct    double precision,
  day_pnl         double precision,
  day_pnl_pct     double precision,
  realised_pnl    double precision,
  open_positions  int,
  costs_total     double precision,
  primary key (deployment_id, session_date)
);
create index portfolio_daily_owner_idx on public.portfolio_daily (owner, session_date desc);

-- ---------------------------------------------------------------- risk events (append-only) and kill switch

create table public.risk_events (
  id             bigint generated always as identity primary key,
  owner          uuid not null references auth.users(id) on delete cascade,
  deployment_id  uuid references public.deployments(id) on delete cascade,   -- null = applies to all of the owner's deployments
  session_date   date,
  kind           text not null,
  severity       text not null check (severity in ('info', 'warn', 'alert')),
  message        text not null,
  data           jsonb not null default '{}',
  actor          text not null default 'worker',   -- worker | user
  notified_at    timestamptz,                      -- set once an alert has been emailed
  created_at     timestamptz not null default now()
);
create index risk_events_owner_idx on public.risk_events (owner, created_at desc);
create index risk_events_deployment_idx on public.risk_events (deployment_id, created_at desc);
create index risk_events_unnotified_idx on public.risk_events (created_at) where severity = 'alert' and notified_at is null;

-- Append-only: no edits at all, except marking an alert as emailed; deletes only by cascade
-- (deleting a user or deployment), never directly.
create function public.risk_events_append_only() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - 'notified_at') = (to_jsonb(old) - 'notified_at') then
      return new;
    end if;
    raise exception 'risk_events is append-only';
  end if;
  if pg_trigger_depth() <= 1 then
    raise exception 'risk_events is append-only';
  end if;
  return old;
end;
$$;
create trigger risk_events_append_only before update or delete on public.risk_events
  for each row execute function public.risk_events_append_only();

create table public.system_state (
  owner       uuid primary key references auth.users(id) on delete cascade,
  halted      boolean not null default false,
  reason      text,
  set_by      text,
  set_at      timestamptz not null default now()
);

-- One line per owner per session, written after the cycle (shown on the Portfolio page).
create table public.paper_summaries (
  owner         uuid not null references auth.users(id) on delete cascade,
  session_date  date not null,
  summary       text not null,
  data          jsonb not null default '{}',
  created_at    timestamptz not null default now(),
  primary key (owner, session_date)
);

-- ---------------------------------------------------------------- RLS

alter table public.risk_profiles   enable row level security;
alter table public.deployments     enable row level security;
alter table public.orders          enable row level security;
alter table public.fills           enable row level security;
alter table public.paper_trades    enable row level security;
alter table public.positions       enable row level security;
alter table public.portfolio_daily enable row level security;
alter table public.risk_events     enable row level security;
alter table public.system_state    enable row level security;
alter table public.paper_summaries enable row level security;

create policy "own profiles" on public.risk_profiles for all to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

create policy "own read" on public.deployments     for select to authenticated using (owner = auth.uid());
create policy "own read" on public.orders          for select to authenticated using (owner = auth.uid());
create policy "own read" on public.fills           for select to authenticated using (owner = auth.uid());
create policy "own read" on public.paper_trades    for select to authenticated using (owner = auth.uid());
create policy "own read" on public.positions       for select to authenticated using (owner = auth.uid());
create policy "own read" on public.portfolio_daily for select to authenticated using (owner = auth.uid());
create policy "own read" on public.risk_events     for select to authenticated using (owner = auth.uid());
create policy "own read" on public.system_state    for select to authenticated using (owner = auth.uid());
create policy "own read" on public.paper_summaries for select to authenticated using (owner = auth.uid());

-- Users may only *request* a deployment of their own finished run; the worker decides.
create policy "own request" on public.deployments for insert to authenticated
  with check (
    owner = auth.uid() and status = 'pending' and mode = 'paper'
    and definition is null and state is null and gate is null and baseline is null and limits is null
    and last_session is null and activated_at is null
    and exists (select 1 from public.backtest_runs r where r.id = source_run_id and r.owner = auth.uid() and r.status = 'done')
    and (risk_profile_id is null or exists (select 1 from public.risk_profiles p where p.id = risk_profile_id and p.owner = auth.uid()))
  );

-- ---------------------------------------------------------------- user actions (logged)

-- pause: active -> paused; resume: paused -> active; stop: active/paused -> stopped (closes positions at the next open)
create function public.set_deployment_status(p_id uuid, p_action text, p_reason text)
returns text
language plpgsql security definer set search_path = '' as $$
declare d public.deployments; v_new text;
begin
  if coalesce(char_length(trim(p_reason)), 0) < 3 then raise exception 'Give a reason (at least 3 characters)'; end if;
  select * into d from public.deployments where id = p_id and owner = auth.uid() for update;
  if not found then raise exception 'Deployment not found'; end if;
  v_new := case
    when p_action = 'pause'  and d.status = 'active' then 'paused'
    when p_action = 'resume' and d.status = 'paused' then 'active'
    when p_action = 'stop'   and d.status in ('active', 'paused') then 'stopped'
  end;
  if v_new is null then raise exception 'Cannot % a deployment that is %', p_action, d.status; end if;
  update public.deployments set status = v_new, status_reason = trim(p_reason) where id = d.id;
  insert into public.risk_events (owner, deployment_id, session_date, kind, severity, message, data, actor)
  values (d.owner, d.id, d.last_session, 'manual_' || p_action, case when p_action = 'resume' then 'info' else 'warn' end,
          (case p_action when 'pause' then 'Paused' when 'resume' then 'Resumed' else 'Stopped' end) || ' by you: ' || trim(p_reason), jsonb_build_object('from', d.status, 'to', v_new), 'user');
  return v_new;
end;
$$;
revoke all on function public.set_deployment_status(uuid, text, text) from public, anon;
grant execute on function public.set_deployment_status(uuid, text, text) to authenticated;

-- The kill switch: halts new entries in all of the caller's deployments; stops and exits keep running.
create function public.set_kill_switch(p_halted boolean, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if coalesce(char_length(trim(p_reason)), 0) < 3 then raise exception 'Give a reason (at least 3 characters)'; end if;
  insert into public.system_state (owner, halted, reason, set_by, set_at)
  values (auth.uid(), p_halted, trim(p_reason), 'user', now())
  on conflict (owner) do update set halted = excluded.halted, reason = excluded.reason, set_by = excluded.set_by, set_at = now();
  insert into public.risk_events (owner, kind, severity, message, actor)
  values (auth.uid(), case when p_halted then 'kill_switch_on' else 'kill_switch_off' end,
          case when p_halted then 'alert' else 'info' end,
          case when p_halted then 'Kill switch ON: ' else 'Kill switch off: ' end || trim(p_reason), 'user');
end;
$$;
revoke all on function public.set_kill_switch(boolean, text) from public, anon;
grant execute on function public.set_kill_switch(boolean, text) to authenticated;

-- ---------------------------------------------------------------- worker: commit one session atomically

create function public.paper_commit(p jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  d public.deployments;
  v_session date := (p->>'session')::date;
  v_halted boolean;
begin
  select * into d from public.deployments where id = (p->>'deployment_id')::uuid for update;
  if not found then raise exception 'deployment % not found', p->>'deployment_id'; end if;
  if d.last_session is distinct from (p->>'expected_last_session')::date then
    raise exception 'stale commit: deployment % is at %, expected %', d.id, d.last_session, p->>'expected_last_session';
  end if;
  -- The cycle was computed with a status and kill switch; if either changed meanwhile, recompute.
  select coalesce((select halted from public.system_state where owner = d.owner), false) into v_halted;
  if d.status is distinct from p->>'status_used' or v_halted is distinct from (p->>'halted_used')::boolean then
    raise exception 'status changed during cycle: retry';
  end if;

  insert into public.orders (owner, deployment_id, idempotency_key, session_date, symbol, side, status, qty, max_qty,
                             intended_price, reason, checks, inputs, fill_price, filled_qty, filled_session)
  select d.owner, d.id, o.order_key, o.session_date, o.symbol, o.side, o.status, o.qty, o.max_qty,
         o.intended_price, o.reason, coalesce(o.checks, '[]'), coalesce(o.inputs, '{}'), o.fill_price,
         case when o.status = 'filled' then o.qty end, case when o.status = 'filled' then v_session end
    from jsonb_to_recordset(p->'orders') as o(order_key text, session_date date, symbol text, side text, status text,
         qty int, max_qty int, intended_price float8, reason text, checks jsonb, inputs jsonb, fill_price float8)
  on conflict (idempotency_key) do nothing;

  update public.orders x
     set status = u.status, fill_price = u.fill_price, filled_qty = u.fill_qty, filled_session = v_session, note = u.note
    from jsonb_to_recordset(p->'order_updates') as u(order_key text, status text, fill_price float8, fill_qty int, note text)
   where x.idempotency_key = u.order_key and x.deployment_id = d.id and x.status = 'approved';

  insert into public.fills (owner, deployment_id, order_id, session_date, symbol, side, qty, price, costs, reason)
  select d.owner, d.id, (select id from public.orders where idempotency_key = f.order_key), v_session,
         f.symbol, f.side, f.qty, f.price, f.costs, f.reason
    from jsonb_to_recordset(p->'fills') as f(order_key text, symbol text, side text, qty int, price float8, costs float8, reason text);

  insert into public.paper_trades (owner, deployment_id, symbol, entry_date, exit_date, entry_price, exit_price, qty,
                                   pnl, pnl_pct, r, hold_days, reason, costs)
  select d.owner, d.id, t.symbol, t.entry_date, t.exit_date, t.entry_price, t.exit_price, t.qty,
         t.pnl, t.pnl_pct, t.r, t.hold_days, t.reason, t.costs
    from jsonb_to_recordset(p->'trades') as t(symbol text, entry_date date, exit_date date, entry_price float8,
         exit_price float8, qty int, pnl float8, pnl_pct float8, r float8, hold_days int, reason text, costs float8);

  delete from public.positions where deployment_id = d.id;
  insert into public.positions (deployment_id, symbol, owner, qty, avg_price, stop, target, opened_on, last_close,
                                market_value, unrealised_pnl, risk_per_share, sector, pending_exit, as_of)
  select d.id, x.symbol, d.owner, x.qty, x.avg_price, x.stop, x.target, x.opened_on, x.last_close,
         x.market_value, x.unrealised_pnl, x.risk_per_share, x.sector, x.pending_exit, v_session
    from jsonb_to_recordset(p->'positions') as x(symbol text, qty int, avg_price float8, stop float8, target float8,
         opened_on date, last_close float8, market_value float8, unrealised_pnl float8, risk_per_share float8,
         sector text, pending_exit text);

  insert into public.portfolio_daily (deployment_id, session_date, owner, equity, cash, invested, exposure_pct, peak,
                                     drawdown_pct, day_pnl, day_pnl_pct, realised_pnl, open_positions, costs_total)
  select d.id, v_session, d.owner, x.equity, x.cash, x.invested, x.exposure_pct, x.peak, x.drawdown_pct,
         x.day_pnl, x.day_pnl_pct, x.realised_pnl, x.open_positions, x.costs_total
    from jsonb_to_record(p->'daily') as x(equity float8, cash float8, invested float8, exposure_pct float8, peak float8,
         drawdown_pct float8, day_pnl float8, day_pnl_pct float8, realised_pnl float8, open_positions int, costs_total float8)
  on conflict (deployment_id, session_date) do update set
    equity = excluded.equity, cash = excluded.cash, invested = excluded.invested, exposure_pct = excluded.exposure_pct,
    peak = excluded.peak, drawdown_pct = excluded.drawdown_pct, day_pnl = excluded.day_pnl,
    day_pnl_pct = excluded.day_pnl_pct, realised_pnl = excluded.realised_pnl,
    open_positions = excluded.open_positions, costs_total = excluded.costs_total;

  insert into public.risk_events (owner, deployment_id, session_date, kind, severity, message, data, actor)
  select d.owner, d.id, e.session_date, e.kind, e.severity, e.message, coalesce(e.data, '{}'), 'worker'
    from jsonb_to_recordset(p->'events') as e(session_date date, kind text, severity text, message text, data jsonb);

  update public.deployments
     set state = p->'state',
         last_session = v_session,
         status = case when jsonb_typeof(p->'status_change') = 'object' and d.status = 'active'
                       then p->'status_change'->>'status' else d.status end,
         status_reason = case when jsonb_typeof(p->'status_change') = 'object' and d.status = 'active'
                              then p->'status_change'->>'reason' else d.status_reason end
   where id = d.id;
end;
$$;
revoke all on function public.paper_commit(jsonb) from public, anon, authenticated;
grant execute on function public.paper_commit(jsonb) to service_role;

-- ---------------------------------------------------------------- views for the app

create view public.deployment_overview with (security_invoker = true) as
select d.id, d.owner, d.name, d.strategy_name, d.status, d.status_reason, d.capital, d.mode,
       d.source_run_id, d.risk_profile_id, d.first_session, d.last_session, d.activated_at, d.created_at,
       d.gate, d.baseline, d.limits, d.universe,
       pd.equity, pd.cash, pd.invested, pd.exposure_pct, pd.drawdown_pct, pd.day_pnl, pd.day_pnl_pct, pd.peak,
       pd.open_positions, pd.session_date as as_of,
       (select count(*) from public.paper_trades t where t.deployment_id = d.id) as trades,
       (select count(*) from public.risk_events e where e.deployment_id = d.id and e.severity = 'alert') as alerts
  from public.deployments d
  left join lateral (
    select * from public.portfolio_daily x where x.deployment_id = d.id order by x.session_date desc limit 1
  ) pd on true;
