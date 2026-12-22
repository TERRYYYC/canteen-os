-- Menu discovery is independent of the immutable recipe, the pending candidate and the planner's evidence.
BEGIN IMMEDIATE;

CREATE TABLE dish_tag_revisions (
  kind TEXT NOT NULL CHECK(kind IN ('recipe','candidate')),
  subject_id TEXT NOT NULL CHECK(length(subject_id)=36),
  subject_version TEXT NOT NULL CHECK(
    (kind='candidate' AND length(subject_version)=64 AND subject_version NOT GLOB '*[^0-9a-f]*')
    OR (kind='recipe' AND subject_version GLOB '[1-9]*' AND subject_version NOT GLOB '*[^0-9]*')),
  revision INTEGER NOT NULL CHECK(revision>0),
  basis TEXT NOT NULL CHECK(length(basis)=64 AND basis NOT GLOB '*[^0-9a-f]*'),
  origin TEXT NOT NULL CHECK(origin IN ('chef','curated','suggested')),
  tags TEXT CHECK(
    (origin='suggested' AND tags IS NULL)
    OR (origin IN ('chef','curated') AND tags IS NOT NULL AND json_valid(tags) AND json_type(tags)='object'
      AND json_type(tags,'$.cuisine') IS 'text' AND json_type(tags,'$.heat') IS 'text'
      AND json_type(tags,'$.category') IS 'text' AND json_type(tags,'$.methods') IS 'array')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(kind,subject_id,revision)
) STRICT;

CREATE TRIGGER dish_tag_revisions_no_update BEFORE UPDATE ON dish_tag_revisions
BEGIN SELECT RAISE(ABORT,'dish tags are append-only'); END;
CREATE TRIGGER dish_tag_revisions_no_delete BEFORE DELETE ON dish_tag_revisions
BEGIN SELECT RAISE(ABORT,'dish tags are append-only'); END;

COMMIT;
