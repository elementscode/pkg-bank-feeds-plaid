-- create bank feeds plaid
--
-- bankFeedsPlaid.items is one row per bank login linked through Plaid,
-- which Plaid calls an Item: its access token, the cursor of the last
-- finished sync, and the state of the last sync. The transactions
-- themselves are in the bankFeeds schema, written through the functions
-- @elements/bank-feeds exports.
--
-- Every statement can run twice without error, and names only the
-- bankFeedsPlaid schema.

create schema if not exists bankFeedsPlaid;

create or replace function bankFeedsPlaid.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists bankFeedsPlaid.items (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- Plaid's id for the Item.
  itemId text not null unique,

  -- The token every call for this Item is made with. It is never logged
  -- and never sent to the browser.
  accessToken text not null,
  institutionId text not null default '',
  institution text not null default '',

  -- The cursor /transactions/sync returned at the end of the last sync
  -- whose transactions were all stored. Empty before the first sync.
  cursor text not null default '',
  status text not null default 'ok' check (status in ('ok', 'error')),
  lastSyncedAt timestamptz,

  -- Plaid's error code and message from the last failed call.
  error text not null default ''
);

create or replace trigger itemsTouchUpdatedAt
  before update on bankFeedsPlaid.items
  for each row execute function bankFeedsPlaid.touchUpdatedAt();
