-- M2 Strategy Lab: saved strategies and a queue of backtest runs.
-- Users see and edit only their own rows. The Python worker (service role) claims queued runs
-- and writes results back.

create table public.strategies (
  id           uuid primary key default gen_random_uuid(),
  owner        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 120),
  description  text,
  definition   jsonb not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table public.backtest_runs (
  id            uuid primary key default gen_random_uuid(),
  owner         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  strategy_id   uuid references public.strategies(id) on delete set null,
  strategy_name text not null,
  definition    jsonb not null,     -- exact rules used (snapshot, so results stay reproducible)
  settings      jsonb not null default '{}',
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  error         text,
  results       jsonb,
  worker        text,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz
);

create index strategies_owner_idx on public.strategies (owner, updated_at desc);
create index backtest_runs_owner_idx on public.backtest_runs (owner, created_at desc);
create index backtest_runs_queue_idx on public.backtest_runs (created_at) where status = 'queued';

alter table public.strategies    enable row level security;
alter table public.backtest_runs enable row level security;

create policy "own strategies" on public.strategies for all to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

create policy "own runs read"   on public.backtest_runs for select to authenticated using (owner = auth.uid());
create policy "own runs delete" on public.backtest_runs for delete to authenticated using (owner = auth.uid());
-- Users may only enqueue: no results, status must be queued.
create policy "own runs insert" on public.backtest_runs for insert to authenticated
  with check (owner = auth.uid() and status = 'queued' and results is null and error is null);

create function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger strategies_touch before update on public.strategies
  for each row execute function public.touch_updated_at();

-- Worker: atomically take the oldest queued run. Safe with several workers.
create function public.claim_backtest_run(p_worker text)
returns setof public.backtest_runs
language plpgsql security definer set search_path = '' as $$
begin
  return query
  update public.backtest_runs r
     set status = 'running', started_at = now(), worker = p_worker
   where r.id = (
     select id from public.backtest_runs
      where status = 'queued'
      order by created_at
      for update skip locked
      limit 1)
  returning r.*;
end;
$$;

revoke all on function public.claim_backtest_run(text) from public, anon, authenticated;
grant execute on function public.claim_backtest_run(text) to service_role;

-- Re-queue runs whose worker died mid-run (called by the worker on start-up).
create function public.requeue_stale_backtest_runs(p_older_than interval default interval '15 minutes')
returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.backtest_runs set status = 'queued', started_at = null, worker = null
   where status = 'running' and started_at < now() - p_older_than;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.requeue_stale_backtest_runs(interval) from public, anon, authenticated;
grant execute on function public.requeue_stale_backtest_runs(interval) to service_role;
