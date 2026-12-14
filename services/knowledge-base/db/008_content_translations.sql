-- Machine translations attached to immutable subjects (ADR-0013 §1, §3), addressed with the shared kitchen locator
-- (apps/api/kitchen-locator.mjs): a recipe revision, a favorite candidate (id + digest) or a standard ingredient
-- revision; a target (the dish, an ingredient row, a step, or the standard ingredient record); a field; the source
-- fingerprint. Subjects never change, so a row stays valid for its own subject and is reused by a later revision of
-- the same lineage only while the fingerprint matches. Rows are append-only; a batch can be withdrawn once.
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = FULL;
PRAGMA recursive_triggers = ON;
BEGIN IMMEDIATE;

CREATE TABLE content_translation_batches (
  job_id TEXT NOT NULL CHECK(length(job_id) BETWEEN 1 AND 100 AND job_id NOT GLOB '*[^a-z0-9._-]*'),
  batch_id TEXT NOT NULL CHECK(length(batch_id) BETWEEN 1 AND 100 AND batch_id NOT GLOB '*[^a-z0-9._-]*'),
  generator TEXT NOT NULL CHECK(length(trim(generator)) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL,
  disabled_at TEXT,
  disabled_reason TEXT,
  PRIMARY KEY(job_id,batch_id),
  CHECK((disabled_at IS NULL) = (disabled_reason IS NULL))
) STRICT;

CREATE TABLE content_translations (
  id TEXT PRIMARY KEY NOT NULL,
  subject_kind TEXT NOT NULL CHECK(subject_kind IN ('candidate','recipe','ingredient')),
  subject_id TEXT NOT NULL CHECK(length(subject_id)=36),
  subject_version TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK(target_kind IN ('dish','ingredient','step','record')),
  target_id TEXT NOT NULL,
  field TEXT NOT NULL CHECK(field IN ('title','description','name','preparation','original','rawText','kitchenPrep.note','kitchenPrep.size','text')),
  lang TEXT NOT NULL CHECK(lang IN ('en','uk')),
  source_hash TEXT NOT NULL CHECK(length(source_hash)=64 AND source_hash NOT GLOB '*[^0-9a-f]*'),
  text TEXT NOT NULL CHECK(length(trim(text)) > 0 AND length(text) <= 20000),
  origin TEXT NOT NULL CHECK(origin='machine'),
  job_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id,batch_id) REFERENCES content_translation_batches(job_id,batch_id),
  CHECK((target_kind='dish' AND target_id='' AND field IN ('title','description'))
    OR (target_kind='ingredient' AND length(target_id)=36 AND field IN ('name','preparation','original','rawText','kitchenPrep.note','kitchenPrep.size'))
    OR (target_kind='step' AND length(target_id)=36 AND field='text')
    OR (target_kind='record' AND target_id='' AND field='name')),
  CHECK((subject_kind='ingredient') = (target_kind='record')),
  CHECK((subject_kind='candidate' AND length(subject_version)=64 AND subject_version NOT GLOB '*[^0-9a-f]*')
    OR (subject_kind IN ('recipe','ingredient') AND subject_version GLOB '[1-9]*' AND subject_version NOT GLOB '*[^0-9]*')),
  UNIQUE(subject_kind,subject_id,subject_version,target_kind,target_id,field,lang,source_hash,job_id,batch_id)
) STRICT;
CREATE INDEX content_translations_subject ON content_translations(subject_id,subject_kind,subject_version);

CREATE TRIGGER content_translations_no_update BEFORE UPDATE ON content_translations
BEGIN SELECT RAISE(ABORT,'content translations are append-only'); END;
CREATE TRIGGER content_translations_no_delete BEFORE DELETE ON content_translations
BEGIN SELECT RAISE(ABORT,'content translations are append-only'); END;
CREATE TRIGGER content_translation_batches_no_delete BEFORE DELETE ON content_translation_batches
BEGIN SELECT RAISE(ABORT,'translation batches are kept'); END;
CREATE TRIGGER content_translation_batches_update BEFORE UPDATE ON content_translation_batches
WHEN NEW.job_id<>OLD.job_id OR NEW.batch_id<>OLD.batch_id OR NEW.generator<>OLD.generator
  OR NEW.created_at<>OLD.created_at OR OLD.disabled_at IS NOT NULL OR NEW.disabled_at IS NULL
BEGIN SELECT RAISE(ABORT,'a translation batch can only be disabled once'); END;
COMMIT;
