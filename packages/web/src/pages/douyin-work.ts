import { isDouyinWorkUrl, recipeDouyinUrl, type AnyDish } from '@canteenos/core';
import { getKnowledgeApi, type RecipeDetail } from '../api/knowledge';
import { h } from '../dom';
import './douyin-work.css';

type Translate = (zh: string, en: string, uk: string) => string;

// Keep other supported sources. Team work links use the pinned version instead.
export function otherSourceUrl(value: string | undefined): string | undefined {
  if (!value || !/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || /(^|\.)douyin\.com\.*$/.test(url.hostname)) return;
    return url.href;
  } catch { /* invalid legacy URL */ }
}

export function douyinWorkLink(url: unknown, t: Translate) {
  if (!isDouyinWorkUrl(url)) return null;
  const text = url.includes('/video/')
    ? t('抖音原视频', 'Original Douyin video', 'Оригінал відео в Douyin')
    : t('抖音原图文', 'Original Douyin post', 'Оригінал допису в Douyin');
  return h('a', {class:'douyin-work', href:url, target:'_blank', rel:'noopener noreferrer', referrerpolicy:'no-referrer'},
    text, h('span', {'aria-hidden':'true'}, '↗'));
}

export function recipeWorkLink(detail: RecipeDetail, t: Translate) {
  // The buyer's view has only the projected URL. The full view carries the snapshot itself.
  const url = detail.sourceRecords === undefined ? detail.douyinUrl
    : recipeDouyinUrl(detail.recipe?.sources, detail.sourceRecords);
  return douyinWorkLink(url, t);
}

/** Called only for an authenticated team's saved menu. A formal cover is independent
 * of the work, and an unavailable revision must not hide the frozen recipe. */
export function attachMenuWork(head: Element, source: NonNullable<AnyDish['provenance']>, t: Translate) {
  const controller = new AbortController();
  const {signal} = controller;
  async function lookup() {
    if (source.source === 'video') return douyinWorkLink(source.videoUrl, t);
    if (source.source !== 'knowledge') return;
    const {recipeId, recipeVersion} = source;
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(recipeId) ||
        !Number.isSafeInteger(recipeVersion) || recipeVersion < 1) return;
    const {data} = await getKnowledgeApi().request<RecipeDetail>(
      `/recipes/${recipeId}/revisions/${recipeVersion}`, {signal});
    if (data.id === recipeId && data.version === recipeVersion) return recipeWorkLink(data, t);
  }
  void lookup().then(link => {
    if (link && !signal.aborted && head.isConnected) head.append(link);
  }).catch(() => { /* Optional source only. Never substitute a different revision. */ });
  return () => controller.abort();
}
