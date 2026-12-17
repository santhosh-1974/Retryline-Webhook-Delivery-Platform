create table users (
  id text primary key,
  email text not null unique check (char_length(email) <= 254 and email = lower(email)),
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,
  user_id text not null references users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table applications (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table api_keys (
  id text primary key,
  application_id text not null references applications (id) on delete cascade,
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table endpoints (
  id text primary key,
  application_id text not null references applications (id) on delete cascade,
  url text not null check (char_length(url) <= 2048),
  event_types text[] not null default '{}' check (coalesce(array_length(event_types, 1), 0) <= 50),
  status text not null default 'active' check (status in ('active', 'paused', 'disabled')),
  disabled_reason text,
  secret_encrypted bytea not null,
  previous_secret_encrypted bytea,
  previous_secret_expires_at timestamptz,
  breaker_state text not null default 'closed' check (breaker_state in ('closed', 'open', 'half_open')),
  consecutive_failures int not null default 0,
  open_until timestamptz,
  cooldown_seconds int not null default 30,
  current_limit int not null default 5 check (current_limit between 1 and 5),
  created_at timestamptz not null default now()
);

create table events (
  id text primary key,
  application_id text not null references applications (id) on delete cascade,
  type text not null check (char_length(type) between 1 and 100 and type ~ '^[a-z0-9_.-]+$'),
  payload_text text not null,
  request_hash text not null,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 255),
  ordering_key text check (ordering_key is null or char_length(ordering_key) <= 128),
  created_at timestamptz not null default now(),
  unique (application_id, idempotency_key)
);

create table ordering_streams (
  endpoint_id text not null references endpoints (id) on delete cascade,
  ordering_key text not null check (char_length(ordering_key) <= 128),
  next_seq bigint not null default 1,
  primary key (endpoint_id, ordering_key)
);

create table deliveries (
  id text primary key,
  application_id text not null references applications (id) on delete cascade,
  event_id text not null references events (id) on delete cascade,
  endpoint_id text not null references endpoints (id) on delete cascade,
  ordering_key text,
  seq bigint,
  status text not null default 'pending' check (status in ('pending', 'queued', 'delivering', 'succeeded', 'dead', 'skipped')),
  attempt_count int not null default 0,
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  lease_token bigint not null default 0,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id, endpoint_id),
  check ((ordering_key is null and seq is null) or (ordering_key is not null and seq is not null))
);

create table delivery_attempts (
  id text primary key,
  delivery_id text not null references deliveries (id) on delete cascade,
  lease_token bigint not null,
  attempt_number int not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  result text check (result is null or result in ('success', 'failure', 'unknown')),
  status_code int,
  error_code text,
  response_excerpt text check (response_excerpt is null or char_length(response_excerpt) <= 4096),
  duration_ms int,
  unique (delivery_id, lease_token)
);

create index deliveries_pending_idx on deliveries (application_id, next_attempt_at) where status = 'pending';
create index deliveries_inflight_endpoint_idx on deliveries (endpoint_id) where status in ('queued', 'delivering');
create index deliveries_lease_expires_idx on deliveries (lease_expires_at) where status in ('queued', 'delivering');
create index deliveries_ordering_idx on deliveries (endpoint_id, ordering_key, seq)
  where ordering_key is not null and status not in ('succeeded', 'skipped');
create index deliveries_app_created_idx on deliveries (application_id, created_at desc, id);
create index events_app_created_idx on events (application_id, created_at desc, id);
