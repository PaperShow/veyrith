-- Veyrith core schema (M0/M1): market data, computed analytics, user profiles.
-- Market tables are written only by the worker (service role, which bypasses RLS)
-- and are read-only for signed-in users.

create table public.instruments (
  symbol      text primary key,
  name        text not null,
  sector      text,
  industry    text,
  isin        text,
  exchange    text not null default 'NSE',
  indices     text[] not null default '{}',
  updated_at  timestamptz not null default now()
);

create table public.daily_bars (
  symbol  text not null references public.instruments(symbol) on delete cascade,
  date    date not null,
  open    double precision not null,
  high    double precision not null,
  low     double precision not null,
  close   double precision not null,
  volume  bigint not null,
  primary key (symbol, date)
);

create table public.indicators (
  symbol       text not null references public.instruments(symbol) on delete cascade,
  date         date not null,
  sma20        double precision,
  sma50        double precision,
  sma200       double precision,
  ema20        double precision,
  rsi14        double precision,
  macd         double precision,
  macd_signal  double precision,
  macd_hist    double precision,
  atr14        double precision,
  bb_upper     double precision,
  bb_lower     double precision,
  vol_sma20    double precision,
  primary key (symbol, date)
);

create table public.fundamentals (
  symbol           text primary key references public.instruments(symbol) on delete cascade,
  as_of            date not null,
  market_cap       double precision,
  pe               double precision,
  pb               double precision,
  roe              double precision,
  debt_to_equity   double precision,
  revenue_growth   double precision,
  earnings_growth  double precision,
  profit_margin    double precision,
  dividend_yield   double precision,
  beta             double precision,
  book_value       double precision,
  source           text not null,
  updated_at       timestamptz not null default now()
);

-- One row per symbol: the latest computed read (trend, momentum, levels, patterns).
create table public.snapshots (
  symbol        text primary key references public.instruments(symbol) on delete cascade,
  as_of         date not null,
  last_close    double precision not null,
  change        double precision,
  change_pct    double precision,
  trend         text not null,
  momentum      text not null,
  volatility    text not null,
  volume_state  text not null,
  support       double precision,
  resistance    double precision,
  signals       jsonb not null default '[]',
  patterns      jsonb not null default '[]',
  stats         jsonb not null default '{}',
  updated_at    timestamptz not null default now()
);

create table public.index_quotes (
  symbol      text primary key,
  name        text not null,
  exchange    text not null,
  last        double precision not null,
  change      double precision,
  change_pct  double precision,
  as_of       date not null,
  sort_order  int not null default 0
);

create table public.ingest_runs (
  id           bigint generated always as identity primary key,
  provider     text not null,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  symbols_ok   int,
  symbols_failed text[],
  status       text not null default 'running',
  notes        text
);

create table public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  display_name  text,
  created_at    timestamptz not null default now()
);

create index daily_bars_date_idx on public.daily_bars (date desc);
create index snapshots_trend_idx on public.snapshots (trend);

-- One row per stock for the Markets table, the Screener and the analyst's screen tool.
create view public.stock_overview with (security_invoker = true) as
select
  i.symbol, i.name, i.sector, i.exchange, i.indices,
  s.as_of, s.last_close, s.change, s.change_pct,
  s.trend, s.momentum, s.volatility, s.volume_state,
  s.support, s.resistance, s.patterns, s.stats,
  f.market_cap, f.pe, f.pb, f.roe, f.debt_to_equity,
  f.revenue_growth, f.earnings_growth, f.dividend_yield, f.beta
from public.instruments i
join public.snapshots s using (symbol)
left join public.fundamentals f using (symbol);

-- Row-level security
alter table public.instruments  enable row level security;
alter table public.daily_bars   enable row level security;
alter table public.indicators   enable row level security;
alter table public.fundamentals enable row level security;
alter table public.snapshots    enable row level security;
alter table public.index_quotes enable row level security;
alter table public.ingest_runs  enable row level security;
alter table public.profiles     enable row level security;

create policy "signed-in read" on public.instruments  for select to authenticated using (true);
create policy "signed-in read" on public.daily_bars   for select to authenticated using (true);
create policy "signed-in read" on public.indicators   for select to authenticated using (true);
create policy "signed-in read" on public.fundamentals for select to authenticated using (true);
create policy "signed-in read" on public.snapshots    for select to authenticated using (true);
create policy "signed-in read" on public.index_quotes for select to authenticated using (true);
create policy "signed-in read" on public.ingest_runs  for select to authenticated using (true);

create policy "own profile read"   on public.profiles for select to authenticated using (id = auth.uid());
create policy "own profile update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Create a profile row for every new user.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
