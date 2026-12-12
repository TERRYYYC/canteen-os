import type { AnyDish } from '@canteenos/core';
import { canAccessFavorites } from '../admin/local-access';
import { onAuthSessionChange, peekAuthSessionVersion } from '../admin/token';
import { getKnowledgeApi, type SourceIllustrationLinks } from '../api/knowledge';
import { h } from '../dom';
import type { Lang } from '../i18n';
import './local-food-preview.css';

type Reference = { recipeId: string; version: number } | { candidateId: string; thumbnailAssetId?: string | null };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

/** The menu's immutable recipe version is the only valid key. Never match by name. */
export function menuReference(dish: AnyDish): Reference | undefined {
  const source = dish.provenance;
  if (!dish.image && source?.source === 'knowledge') {
    return { recipeId:source.recipeId, version:source.recipeVersion };
  }
}

async function referenceAsset(ref: Reference, signal: AbortSignal) {
  // The favorites list already selects a thumbnail from this exact candidate.
  if ('candidateId' in ref) return ref.thumbnailAssetId;
  const {recipeId, version} = ref;
  if (!uuid.test(recipeId) || !Number.isSafeInteger(version) || version < 1) return;
  const {data} = await getKnowledgeApi().request<SourceIllustrationLinks>(
    `/recipes/${recipeId}/source-illustrations?version=${version}`, {signal});
  if (data.recipeId !== recipeId || data.recipeVersion !== version || !data.candidateId) return;
  return data.illustrations.find(item => item.role === 'finished')?.assetId;
}

/** Private source frames are transient overlays, never publication assets or recipe covers. */
export function createFoodPreviews(lang: Lang) {
  const session = peekAuthSessionVersion();
  const permitted = () => import.meta.env?.VITE_LOCAL_MODE === '1' && session !== null &&
    session === peekAuthSessionVersion() && canAccessFavorites();
  const label = {zh:'原片参考',en:'Source frame',uk:'Кадр відео'}[lang];
  const badge = {zh:'参考',en:'Frame',uk:'Кадр'}[lang];
  const tasks = new Map<Element, () => void>();
  const releases = new Set<() => void>();
  const controller = new AbortController();
  const {signal} = controller;
  let unsubscribe: (() => void) | undefined;
  let observer: IntersectionObserver | undefined;
  function dispose() {
    unsubscribe?.();
    observer?.disconnect();
    controller.abort();
    for (const release of releases) release();
    tasks.clear();
  }
  function load(element: Element) {
    observer?.unobserve(element);
    tasks.get(element)?.();
    tasks.delete(element);
  }
  function observe(box: HTMLElement, ref: Reference | undefined, name: string) {
    if (!ref || signal.aborted || !permitted() || ('candidateId' in ref && !ref.thumbnailAssetId)) return;
    unsubscribe ??= onAuthSessionChange(dispose);
    const current = () => !signal.aborted && box.isConnected && permitted();
    async function read() {
      if (!ref || !current()) return;
      const id = await referenceAsset(ref, signal);
      if (!id || !uuid.test(id) || !current()) return;
      const blob = await getKnowledgeApi().image(`/api/v1/assets/${id}/content`, signal);
      if (!current()) return;
      const url = URL.createObjectURL(blob);
      const img = h('img', {src:url, alt:`${name} · ${label}`, title:label, decoding:'async'});
      const marker = h('span', {class:'food-reference-label','aria-hidden':'true'}, badge);
      const release = () => {
        if (!releases.delete(release)) return;
        img.remove(); marker.remove();
        box.classList.remove('food-preview');
        URL.revokeObjectURL(url);
      };
      releases.add(release);
      img.addEventListener('error', release, {once:true});
      box.classList.add('food-preview');
      box.append(img, marker);
    }
    // Keep the fallback visible when the media is absent, unreadable or no longer authorized.
    tasks.set(box, () => void read().catch(() => {}));
    if (typeof IntersectionObserver === 'undefined') { queueMicrotask(() => load(box)); return; }
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) load(entry.target);
    }, {rootMargin:'100px 0px'});
    observer.observe(box);
  }
  return {observe,dispose};
}
