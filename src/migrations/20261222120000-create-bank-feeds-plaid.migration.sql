-- create bank feeds plaid
--
-- bankFeedsPlaid.items is one row per bank login linked through Plaid,
-- which Plaid calls an Item: its access token, the cursor of the last
-- finished sync, and the error of the last sync when it failed.
-- bankFeedsPlaid.itemAccounts says which bank-feeds accounts an Item
-- feeds. The accounts and the transactions themselves are in the bankFeeds
-- schema, written through the functions @elements/bank-feeds exports. The
-- bank's name is kept on the bank-feeds account and nowhere here.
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

  -- Plaid's id for the Item. Every row of this table is Plaid's, so there
  -- is no vendor column beside it.
  vendorId text not null,

  -- The token every call for this Item is made with. It is never logged
  -- and never sent to the browser.
  accessToken text not null,

  -- The cursor /transactions/sync returned at the end of the last sync
  -- whose transactions were all stored. Null before the first sync.
  cursor text,
  lastSyncedAt timestamptz,

  -- Plaid's error code and message from the last call when it failed. Null
  -- when the last call worked. Whether the Item is syncing is read from
  -- this column, so no status is stored.
  error text,

  constraint itemsVendorId unique (vendorId),
  constraint itemsVendorIdGiven check (vendorId <> ''),
  constraint itemsAccessTokenGiven check (accessToken <> ''),
  constraint itemsCursorGiven check (cursor <> ''),
  constraint itemsErrorGiven check (error <> '')
);

create index if not exists itemsCreatedAt
  on bankFeedsPlaid.items (createdAt);

create or replace trigger itemsTouchUpdatedAt
  before update on bankFeedsPlaid.items
  for each row execute function bankFeedsPlaid.touchUpdatedAt();

create table if not exists bankFeedsPlaid.itemAccounts (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The link is part of the Item, so it goes when the Item is unlinked.
  itemId uuid not null references bankFeedsPlaid.items (id) on delete cascade,

  -- The id of the bank-feeds account, a row of bankFeeds.accounts. Bank
  -- feeds is another package, so this is a plain id and not a foreign key.
  -- Plaid's id for the account is that row's vendorId. An account is fed by
  -- one Item.
  accountId uuid not null,

  constraint itemAccountsAccountId unique (accountId)
);

create index if not exists itemAccountsItemId
  on bankFeedsPlaid.itemAccounts (itemId);

create or replace trigger itemAccountsTouchUpdatedAt
  before update on bankFeedsPlaid.itemAccounts
  for each row execute function bankFeedsPlaid.touchUpdatedAt();
