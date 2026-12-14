-- Kitchen catalog (ADR-0013 §1, §2.2-2.4): ingredient roles, standard-ingredient bindings and dish classes.
-- Additive only. Recipe/candidate documents stay immutable; a classification reaches a saved recipe through a
-- new recipe revision, and candidates keep their original document (results are applied when they are saved).
BEGIN IMMEDIATE;

-- One accepted classification batch (AI job or a person). The digest makes a replay return the same receipt.
-- Results reference their batch with a deferred key: the batch row, which holds the full receipt, is written last.
CREATE TABLE kitchen_batches (
  id TEXT PRIMARY KEY NOT NULL,
  digest TEXT NOT NULL UNIQUE CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  actor TEXT NOT NULL CHECK(actor IN ('agent','web')),
  generator TEXT NOT NULL CHECK(json_valid(generator) AND json_type(generator)='object'),
  receipt TEXT NOT NULL CHECK(json_valid(receipt) AND json_type(receipt)='object'),
  created_at TEXT NOT NULL
) STRICT;

-- Every conclusion keeps its source locator, fingerprint and basis. A result is valid for the current object only
-- while the object's source fingerprint for that target is unchanged; rows keep their stable ids across candidate
-- versions and saving, so a still-valid result migrates by (row_id, field, fingerprint). value NULL = unknown.
CREATE TABLE kitchen_results (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL REFERENCES kitchen_batches(id) DEFERRABLE INITIALLY DEFERRED,
  subject_kind TEXT NOT NULL CHECK(subject_kind IN ('recipe','candidate')),
  subject_id TEXT NOT NULL,
  subject_version INTEGER CHECK(subject_version IS NULL OR subject_version > 0),
  subject_digest TEXT CHECK(subject_digest IS NULL OR length(subject_digest)=64),
  lineage TEXT NOT NULL CHECK(lineage GLOB 'recipe:*' OR lineage GLOB 'source:*'),
  row_id TEXT,
  field TEXT NOT NULL CHECK(field IN ('role','ingredient','course','composition')),
  value TEXT,
  origin TEXT NOT NULL CHECK(origin IN ('ai','human')),
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  basis TEXT NOT NULL CHECK(json_valid(basis) AND json_type(basis)='object'),
  created_at TEXT NOT NULL,
  CHECK((subject_kind='recipe' AND subject_version IS NOT NULL AND subject_digest IS NULL)
    OR (subject_kind='candidate' AND subject_version IS NULL AND subject_digest IS NOT NULL)),
  CHECK((field IN ('role','ingredient')) = (row_id IS NOT NULL)),
  CHECK(value IS NULL OR (field='role' AND value IN ('main','seasoning'))
    OR (field='course' AND value IN ('main','side','soup','staple','dessert','other'))
    OR (field='composition' AND value IN ('meat','vegetable','mixed','other'))
    OR (field='ingredient' AND length(value)=36))
) STRICT;
CREATE INDEX kitchen_results_row ON kitchen_results(row_id,field,fingerprint,created_at) WHERE row_id IS NOT NULL;
CREATE INDEX kitchen_results_dish ON kitchen_results(lineage,field,origin,created_at) WHERE row_id IS NULL;
CREATE INDEX kitchen_results_batch ON kitchen_results(batch_id);

-- Identity attributes of a standard ingredient (part, purchase form, variety). They stay out of the ingredient
-- document because that document is pinned verbatim into Git (ingredient-v3 allows no extra fields). The key is the
-- only trusted binding rule: an exact match, never the same name, containment or similarity.
CREATE TABLE ingredient_identities (
  ingredient_id TEXT PRIMARY KEY NOT NULL REFERENCES ingredients(id),
  identity_key TEXT NOT NULL UNIQUE CHECK(length(identity_key) BETWEEN 3 AND 400),
  attributes TEXT NOT NULL CHECK(json_valid(attributes) AND json_type(attributes)='object'),
  batch_id TEXT NOT NULL REFERENCES kitchen_batches(id) DEFERRABLE INITIALLY DEFERRED,
  basis TEXT NOT NULL CHECK(json_valid(basis) AND json_type(basis)='object'),
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER kitchen_batches_no_update BEFORE UPDATE ON kitchen_batches BEGIN SELECT RAISE(ABORT,'kitchen batches are immutable'); END;
CREATE TRIGGER kitchen_batches_no_delete BEFORE DELETE ON kitchen_batches BEGIN SELECT RAISE(ABORT,'kitchen batches are immutable'); END;
CREATE TRIGGER kitchen_results_no_update BEFORE UPDATE ON kitchen_results BEGIN SELECT RAISE(ABORT,'kitchen results are append-only'); END;
CREATE TRIGGER kitchen_results_no_delete BEFORE DELETE ON kitchen_results BEGIN SELECT RAISE(ABORT,'kitchen results are append-only'); END;
CREATE TRIGGER ingredient_identities_no_update BEFORE UPDATE ON ingredient_identities BEGIN SELECT RAISE(ABORT,'ingredient identity requires an explicit migration'); END;
CREATE TRIGGER ingredient_identities_no_delete BEFORE DELETE ON ingredient_identities BEGIN SELECT RAISE(ABORT,'ingredient identity is immutable'); END;

COMMIT;
