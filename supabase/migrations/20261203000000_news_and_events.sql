-- M3: news headlines (metadata only), symbol links, corporate events and per-symbol rollups.
-- Written by the worker (service role); readable by signed-in users.

create table public.news_items (
  id               uuid primary key,              -- uuid5 of the URL (stable across runs)
  url              text not null unique,
  title            text not null,
  source           text not null,                 -- publisher name
  feed             text not null check (feed in ('publisher', 'search')),
  published_at     timestamptz not null,
  session_date     date not null,                 -- IST trading session it belongs to (after 15:30 -> next)
  category         text not null default 'other',
  sentiment_score  double precision,              -- −1..1 = P(positive) − P(negative)
  sentiment_label  text check (sentiment_label in ('positive', 'negative', 'neutral')),
  sentiment_conf   double precision,
  sentiment_model  text,
  fetched_at       timestamptz not null default now()
);

create table public.news_item_symbols (
  item_id     uuid not null references public.news_items(id) on delete cascade,
  symbol      text not null references public.instruments(symbol) on delete cascade,
  alias       text,
  match_type  text not null check (match_type in ('alias', 'search')),
  confidence  double precision not null,
  primary key (item_id, symbol)
);

create table public.corporate_events (
  symbol  text not null references public.instruments(symbol) on delete cascade,
  type    text not null check (type in ('results', 'ex_dividend')),
  date    date not null,
  detail  text,
  source  text not null,
  primary key (symbol, type, date)
);

create table public.news_summary (
  symbol             text primary key references public.instruments(symbol) on delete cascade,
  next_results       date,
  last_results       date,
  next_ex_dividend   date,
  last_ex_dividend   date,
  news_3d            int not null default 0,
  negative_3d        int not null default 0,
  sentiment_3d       double precision,
  sentiment_7d       double precision,
  updated_at         timestamptz not null default now()
);

create index news_items_published_idx on public.news_items (published_at desc);
create index news_item_symbols_symbol_idx on public.news_item_symbols (symbol, item_id);
create index corporate_events_date_idx on public.corporate_events (date);

-- One row per (item, symbol) for feeds; confidence lets the UI hide weak matches.
create view public.news_feed with (security_invoker = true) as
select s.symbol, s.confidence, s.match_type, n.id, n.title, n.url, n.source, n.feed,
       n.published_at, n.session_date, n.category, n.sentiment_score, n.sentiment_label
from public.news_items n
join public.news_item_symbols s on s.item_id = n.id;

-- Daily sentiment per symbol (confident matches only); used by the screener and backtests.
create view public.sentiment_daily with (security_invoker = true) as
select s.symbol, n.session_date,
       count(*)                       as items,
       avg(n.sentiment_score)         as mean_score,
       count(*) filter (where n.sentiment_label = 'positive') as positive,
       count(*) filter (where n.sentiment_label = 'negative') as negative
from public.news_items n
join public.news_item_symbols s on s.item_id = n.id
where s.confidence >= 0.8
group by s.symbol, n.session_date;

alter table public.news_items        enable row level security;
alter table public.news_item_symbols enable row level security;
alter table public.corporate_events  enable row level security;
alter table public.news_summary      enable row level security;

create policy "signed-in read" on public.news_items        for select to authenticated using (true);
create policy "signed-in read" on public.news_item_symbols for select to authenticated using (true);
create policy "signed-in read" on public.corporate_events  for select to authenticated using (true);
create policy "signed-in read" on public.news_summary      for select to authenticated using (true);
