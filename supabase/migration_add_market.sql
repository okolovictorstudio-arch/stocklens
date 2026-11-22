-- =============================================================================
-- Migration: Add market column ('US' | 'NG') to watchlist and chats
-- Paste this entire file into the Supabase SQL Editor and click "Run".
-- =============================================================================

-- 1. Watchlist Table: Add market column (default 'US')
alter table public.watchlist
  add column if not exists market text not null default 'US'
  check (market in ('US', 'NG'));

-- Ensure any existing rows have 'US'
update public.watchlist set market = 'US' where market is null;

-- Update unique constraint to include market
alter table public.watchlist drop constraint if exists watchlist_device_ticker_unique;
alter table public.watchlist drop constraint if exists watchlist_device_ticker_market_unique;
alter table public.watchlist add constraint watchlist_device_ticker_market_unique unique (device_id, ticker, market);

-- 2. Chats Table: Add market column (default 'US')
alter table public.chats
  add column if not exists market text not null default 'US'
  check (market in ('US', 'NG'));

-- Ensure any existing rows have 'US'
update public.chats set market = 'US' where market is null;

-- Deduplicate any existing duplicate chats keeping the newest before adding unique constraint
delete from public.chats c1
where exists (
  select 1 from public.chats c2
  where c2.device_id = c1.device_id
    and c2.ticker = c1.ticker
    and c2.market = c1.market
    and c2.updated_at > c1.updated_at
);

-- Update unique constraint on chats to include market
alter table public.chats drop constraint if exists chats_device_ticker_unique;
alter table public.chats drop constraint if exists chats_device_ticker_market_unique;
alter table public.chats add constraint chats_device_ticker_market_unique unique (device_id, ticker, market);
