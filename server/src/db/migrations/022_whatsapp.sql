-- WhatsApp notices from the sheikh's own number (docs/WHATSAPP.md).

-- One row per sheikh (users.id): his linked number and its state.
-- bridge_token is the session token on the local bridge (halaqa-wa): server-only,
-- never returned by any route.
create table if not exists wa_numbers (
  user_id uuid primary key references users(id) on delete cascade,
  bridge_user text,
  bridge_token text not null,
  status text not null default 'unlinked'
    check (status in ('unlinked', 'pending', 'connected', 'disconnected')),
  phone text,
  method text,
  wanted_phone text,
  linked_at timestamptz,
  last_seen timestamptz,
  last_sent_at timestamptz,
  pending_since timestamptz,
  disconnected_at timestamptz,
  down_since timestamptz,
  down_reason text,
  paused boolean not null default false,
  day_key text,
  day_sent integer not null default 0,
  hour_key text,
  hour_sent integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The send queue. Each row is one message to one phone, and points at the
-- notification_log row the sheikh sees (kept in step with it).
create table if not exists wa_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  log_id uuid references notification_log(id) on delete set null,
  guardian_id uuid references guardians(id) on delete set null,
  notification_type text,
  to_phone text not null,
  body text not null,
  dedupe_key text,
  status text not null default 'queued'
    check (status in ('queued', 'held', 'sending', 'sent', 'failed', 'dropped')),
  held_reason text,
  attempts integer not null default 0,
  next_at timestamptz,
  error text,
  provider_id text,
  from_phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists idx_wa_outbox_queue on wa_outbox(status, user_id, created_at)
  where status in ('queued', 'held', 'sending');
create unique index if not exists idx_wa_outbox_dedupe on wa_outbox(user_id, dedupe_key)
  where dedupe_key is not null;
create index if not exists idx_wa_outbox_user_created on wa_outbox(user_id, created_at desc);

-- Whether a guardian's phone is on WhatsApp, as the bridge last answered.
alter table guardians
  add column if not exists wa_exists boolean,
  add column if not exists wa_checked_at timestamptz,
  -- The sheikh's own switch: no notices at all to this guardian, on any channel.
  add column if not exists notify_off boolean not null default false;
