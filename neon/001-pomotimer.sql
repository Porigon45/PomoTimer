BEGIN;
CREATE SCHEMA IF NOT EXISTS pomotimer;
CREATE TABLE IF NOT EXISTS pomotimer.snapshot (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  records jsonb NOT NULL DEFAULT '{"tasks":[],"sessions":[]}'::jsonb
);
INSERT INTO pomotimer.snapshot DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE SEQUENCE IF NOT EXISTS pomotimer.muse_task_id START WITH 1000000000000
  MAXVALUE 9007199254740991;
CREATE TABLE IF NOT EXISTS pomotimer.sync_receipt (
  operation_id uuid PRIMARY KEY,
  revision bigint NOT NULL
);
COMMIT;
