DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'retryline_migrator') THEN
    CREATE ROLE retryline_migrator LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'retryline_ingestion') THEN
    CREATE ROLE retryline_ingestion LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'retryline_management') THEN
    CREATE ROLE retryline_management LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'retryline_scheduler') THEN
    CREATE ROLE retryline_scheduler LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'retryline_worker') THEN
    CREATE ROLE retryline_worker LOGIN;
  END IF;
END
$$;
