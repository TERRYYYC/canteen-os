-- An explicit correction records the job it revises (ADR-0013 §3), so a later correction can tell its own batch's
-- revisions from an ordinary batch whose ID merely looks like one. `revises` is set once, when the batch is first
-- written, and never changes. Batches written before this migration have none: they keep meaning what they meant,
-- ordinary batches, and their rows and receipts are not touched.
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = FULL;
PRAGMA recursive_triggers = ON;
BEGIN IMMEDIATE;

ALTER TABLE content_translation_batches ADD COLUMN revises TEXT
  CHECK(revises IS NULL OR (length(revises) BETWEEN 1 AND 100 AND revises NOT GLOB '*[^a-z0-9._-]*'));

DROP TRIGGER content_translation_batches_update;
CREATE TRIGGER content_translation_batches_update BEFORE UPDATE ON content_translation_batches
WHEN NEW.job_id<>OLD.job_id OR NEW.batch_id<>OLD.batch_id OR NEW.generator<>OLD.generator
  OR NEW.created_at<>OLD.created_at OR NEW.revises IS NOT OLD.revises OR OLD.disabled_at IS NOT NULL OR NEW.disabled_at IS NULL
BEGIN SELECT RAISE(ABORT,'a translation batch can only be disabled once'); END;
COMMIT;
