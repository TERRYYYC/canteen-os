/**
 * Which candidate of a source is the current one (ADR-0013 §2.1): its latest. Newest first; two made in the same
 * millisecond in the order they were made in (rowid), as the save that makes them decides it. Candidate IDs are random
 * UUIDs and say nothing about order.
 *
 * Pick the latest first and judge its status afterwards. Filtering by status first would let an older decision hide a
 * newer version: with the earlier of two rejected, the later one would disappear from every list.
 *
 * The kitchen catalog, the favorites list and the translation inventory all read it from here, so they cannot drift
 * apart. Approved 05 (5b0308a) decides it the same way.
 */

/** SQL: the id of the current candidate of the source named by `source` (a SQL expression). */
export const currentCandidateOf = source => `(SELECT n.id FROM favorite_candidates n WHERE n.source_item_id=${source} ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)`;

/** SQL: the candidates of one source, the current one first. */
export const CANDIDATES_NEWEST_FIRST = 'created_at DESC,rowid DESC';
