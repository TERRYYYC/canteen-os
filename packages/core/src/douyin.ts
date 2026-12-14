// Match the favorites importer exactly. Work IDs exceed JS integer precision.
// Never forward extra URL components (credentials, redirects, tracking or tokens).
export function isDouyinWorkUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/www\.douyin\.com\/(video|note)\/[0-9]{15,22}$/.test(value);
}

type Work = { platform?: unknown; contentId?: unknown; kind?: unknown; url?: unknown };

export function favoriteDouyinUrl({platform, contentId, kind, url}: Work): string | undefined {
  if (platform !== 'douyin' || typeof contentId !== 'string' || (kind !== 'video' && kind !== 'note')) return;
  if (isDouyinWorkUrl(url) && url === `https://www.douyin.com/${kind}/${contentId}`) return url;
}

// Saving a favorite records a note as a web source, and a video as a video source.
type RecordedSource = { metadata?: { platform?: unknown; contentId?: unknown }; kind?: unknown; url?: unknown };

export function sourceDouyinUrl({metadata, kind, url}: RecordedSource): string | undefined {
  if (kind !== 'web' && kind !== 'video') return;
  // Explicit sources have no importer metadata. The web form accepts both
  // kinds of work, while the API's video record must point to a video.
  if (metadata === undefined) {
    if (isDouyinWorkUrl(url) && (kind === 'web' || url.includes('/video/'))) return url;
    return;
  }
  return favoriteDouyinUrl({platform:metadata?.platform, contentId:metadata?.contentId,
    kind:kind === 'web' ? 'note' : 'video', url});
}

/** Only follow attached sources from this one snapshot. A reference image,
 * a free-text URL or an older approval cannot identify this revision's work. */
export function recipeDouyinUrl(refs: unknown, records: unknown): string | undefined {
  if (!Array.isArray(refs) || !Array.isArray(records)) return;
  const ids = new Set(refs.map(ref => ref?.sourceId).filter(id => typeof id === 'string' && id));
  let result: string | undefined;
  for (const record of records) {
    if (!ids.has(record?.id)) continue;
    const url = sourceDouyinUrl(record);
    if (!url) {
      if (record.metadata?.platform === 'douyin' || isDouyinWorkUrl(record.url)) return;
      continue;
    }
    if (result && result !== url) return;
    result = url;
  }
  return result;
}
