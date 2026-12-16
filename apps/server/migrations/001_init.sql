-- Workbench server schema. No table holds code, diffs, prompts or model output.

create table users (
  id text primary key,
  github_id bigint not null unique,
  login text not null,
  -- Needed for receipts and account mail only.
  email text,
  created_at timestamptz not null default now(),
  -- Which privacy notice and terms the person accepted, and when (DPDP Act, s.6 consent).
  consent_version text not null,
  consent_at timestamptz not null
);

create table sessions (
  -- sha256 of the token; the token itself is never stored.
  token_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  device text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user on sessions(user_id);

-- GitHub device sign-in in progress. The GitHub device code stays here, never with the app.
create table device_auth (
  id text primary key,
  github_device_code text not null,
  consent_version text not null,
  device text not null default '',
  expires_at timestamptz not null,
  interval_s integer not null
);

create table subscriptions (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  provider text not null check (provider in ('razorpay', 'stripe')),
  provider_sub_id text not null,
  status text not null,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_sub_id)
);
create index subscriptions_user on subscriptions(user_id);

-- Each payment webhook is applied once.
create table webhook_events (
  provider text not null,
  event_id text not null,
  received_at timestamptz not null default now(),
  primary key (provider, event_id)
);

-- Managed credits, in millionths of a US dollar.
create table credits (
  user_id text primary key references users(id) on delete cascade,
  balance_micro bigint not null default 0,
  granted_for text not null default ''
);

create table credit_ledger (
  id bigserial primary key,
  user_id text not null references users(id) on delete cascade,
  delta_micro bigint not null,
  reason text not null,
  model text,
  input_tokens integer,
  output_tokens integer,
  at timestamptz not null default now()
);
create index credit_ledger_user on credit_ledger(user_id, at);

-- Recap concept ledger synced across machines (concept names and counts only).
create table ledger_sync (
  user_id text primary key references users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Opt-in crash reports, already scrubbed by the app. Not linked to any account. Kept 90 days.
create table crash_reports (
  id text primary key,
  received_at timestamptz not null default now(),
  version text not null,
  platform text not null,
  arch text not null,
  "where" text not null,
  message text not null,
  stack text not null
);
create index crash_reports_received on crash_reports(received_at);
