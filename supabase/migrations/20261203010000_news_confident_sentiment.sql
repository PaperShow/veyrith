-- Expose sentiment only where FinBERT is confident (>= 0.8). Measured agreement with labelled
-- headlines: 68% overall vs 73% at >= 0.8 (docs/milestone-3-news-and-sentiment.md §11).

create or replace view public.news_feed with (security_invoker = true) as
select s.symbol, s.confidence, s.match_type, n.id, n.title, n.url, n.source, n.feed,
       n.published_at, n.session_date, n.category,
       case when n.sentiment_conf >= 0.8 then n.sentiment_score end as sentiment_score,
       case when n.sentiment_conf >= 0.8 then n.sentiment_label end as sentiment_label
from public.news_items n
join public.news_item_symbols s on s.item_id = n.id;

create or replace view public.sentiment_daily with (security_invoker = true) as
select s.symbol, n.session_date,
       count(*)                                                    as items,
       avg(n.sentiment_score) filter (where n.sentiment_conf >= 0.8) as mean_score,
       count(*) filter (where n.sentiment_conf >= 0.8 and n.sentiment_label = 'positive') as positive,
       count(*) filter (where n.sentiment_conf >= 0.8 and n.sentiment_label = 'negative') as negative
from public.news_items n
join public.news_item_symbols s on s.item_id = n.id
where s.confidence >= 0.8
group by s.symbol, n.session_date;
