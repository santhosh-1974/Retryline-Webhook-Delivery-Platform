grant usage on schema public to
  retryline_ingestion,
  retryline_management,
  retryline_scheduler,
  retryline_worker;

-- ingestion-api: authenticate API keys, read endpoints, store events/outbox deliveries
grant select on applications, endpoints to retryline_ingestion;
grant select, update (last_used_at) on api_keys to retryline_ingestion;
grant select, insert on events, deliveries to retryline_ingestion;
grant select, insert, update on ordering_streams to retryline_ingestion;

-- management-api: auth, apps, keys, endpoints, read events/attempts, replay/skip deliveries
grant select, insert, delete on users, sessions to retryline_management;
grant select, insert, update, delete on applications, endpoints to retryline_management;
grant select, insert, update on api_keys to retryline_management;
grant select on events, delivery_attempts to retryline_management;
grant select, update on deliveries to retryline_management;

-- scheduler: round-robin app locks, claim/recover/expire deliveries, probe breaker, retention
grant select, update on applications, endpoints, deliveries to retryline_scheduler;
grant select, update on delivery_attempts to retryline_scheduler;
grant select, delete on events, sessions, ordering_streams to retryline_scheduler;

-- worker: transition queued->delivering, read event payload, record attempts, update breaker/410
grant select on events to retryline_worker;
grant select, update on endpoints, deliveries to retryline_worker;
grant select, insert, update on delivery_attempts to retryline_worker;
