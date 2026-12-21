import { otherSourceUrl, recipeWorkLink } from '../../douyin-work';
import { h, replace } from '../../../dom';
import { allowedImageLicense, completeKnowledgeImageRights, sourceDouyinUrl } from '@canteenos/core';
import { getKnowledgeApi, type Media, type Source, type RecipeDetail } from '../../../api/knowledge';
import { button, field, input, select, section, safeExternal, jsonEvidence, type Words } from './ui';
import { readableRevision } from './recipe-view';
import { getLang, type Lang } from '../../../i18n';
import type { Draft } from './model';

export interface MediaView {
  t: Words; current(): boolean; image(url: string, target: HTMLElement): void;
  /** The page language; read-only revisions show machine translations for it (ADR-0013 §3). */
  lang?: Lang;
  changed(repaint?: boolean): void; paint(): void; error(error: unknown): string;
}
export function showMedia(media: Media[], view: MediaView): HTMLElement {
  const { t } = view;
  return h('div', {}, ...media.map(item => {
    const card = h('div', { class: 'kb-row' });
    // A linked attachment is not provenance. Only a complete video can
    // retain a Douyin playback link, never an arbitrary clip URL.
    const external = import.meta.env?.VITE_LOCAL_MODE === '1' && item.kind === 'video'
      ? (!item.clip && sourceDouyinUrl({kind:'video',url:item.url})) || otherSourceUrl(item.url)
      : safeExternal(item.url);
    if (item.kind === 'image') {
      if (external) card.append(h('img', { src: external, alt: t('菜谱图片', 'Recipe image', 'Зображення рецепта'), loading: 'lazy', referrerpolicy: 'no-referrer' }));
      else if (item.url?.startsWith('/api/v1/assets/')) view.image(item.url, card);
    }
    if (external) card.append(h('a', { href: external, target: '_blank', rel: 'noopener noreferrer', referrerpolicy:'no-referrer' }, item.kind === 'video' ? t('打开视频', 'Open video', 'Відкрити відео') : t('打开原图', 'Open image', 'Відкрити зображення')));
    card.append(jsonEvidence({ assetId: item.assetId }, t('资料标识', 'Record identifiers', 'Ідентифікатори запису')));
    if (item.clip) card.append(h('p', {}, `${item.clip.start}–${item.clip.end} s`));
    if (item.rights) card.append(h('small', {}, `${item.rights.license}${item.rights.author ? ` · ${item.rights.author}` : ''}`));
    return card;
  }));
}
export function readonlyDetail(detail: RecipeDetail, view: MediaView): HTMLElement {
  const { t } = view;
  // A historical revision is self-contained; never resolve its source records against current ones.
  const work = import.meta.env?.VITE_LOCAL_MODE === '1' && recipeWorkLink(detail, t);
  // ADR-0013 §3: the revision's own machine translations (read with it, never saved into it) in the page language.
  return h('div', {}, work && h('div', {class:'kb-actions'}, h('strong', {}, `v${detail.version}`), work),
    readableRevision(detail.recipe, detail.translations, view.lang ?? getLang(), t,
      { kind: 'recipe', id: detail.id, version: detail.version }),
    jsonEvidence(detail.recipe, t('菜谱完整内容（只读）', 'Complete recipe (read only)', 'Повний рецепт (лише читання)')),
    showMedia(detail.media || [], view), jsonEvidence(detail.sourceRecords || detail.sources || [], t('当时的来源', 'Sources at this revision', 'Джерела цієї версії')),
    detail.legacy ? jsonEvidence(detail.legacy, t('当时的导入原文', 'Imported evidence at this revision', 'Імпортовані дані цієї версії')) : null);
}
export function mediaEditor(draft: Draft, view: MediaView): HTMLElement[] {
  const { t } = view, recipe = draft.recipe;
  const textField = (key: string, title: string, multiline = false) => field(title, input(draft.pending[key] || '', value => { draft.pending[key] = value; view.changed(); }, multiline));
  async function add(kind: 'source' | 'external' | 'upload', file?: File) {
    if (draft.busy || draft.unknown) return;
    if (kind === 'external' && !safeExternal(draft.pending.assetUrl)) { draft.error = t('请输入完整的 http/https 网址。', 'Enter a complete http/https URL.', 'Введіть повну адресу http/https.'); view.paint(); return; }
    if (kind === 'source' && ((draft.pending.sourceUrl?.trim() && !safeExternal(draft.pending.sourceUrl)) || (!draft.pending.sourceText?.trim() && !safeExternal(draft.pending.sourceUrl)))) { draft.error = t('请填写来源文字或网址。', 'Enter source text or a URL.', 'Введіть текст джерела або URL.'); view.paint(); return; }
    if (file && (file.size > 8 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))) { draft.error = t('请选择不超过 8 MiB 的 JPEG、PNG 或 WebP 图片。', 'Choose a JPEG, PNG or WebP image up to 8 MiB.', 'Виберіть JPEG, PNG або WebP до 8 MiB.'); view.paint(); return; }
    const api = getKnowledgeApi(), operation = draft.registration.beginOperation('write');
    draft.busy = true; draft.error = ''; view.paint();
    try {
      if (kind === 'source') {
        const value = { kind: draft.pending.sourceUrl?.trim() ? 'web' : 'text', ...(draft.pending.sourceTitle?.trim() ? { title: draft.pending.sourceTitle } : {}), ...(draft.pending.sourceAuthor?.trim() ? { author: draft.pending.sourceAuthor } : {}), ...(draft.pending.sourceText?.trim() ? { textContent: draft.pending.sourceText } : {}), ...(draft.pending.sourceUrl?.trim() ? { url: draft.pending.sourceUrl.trim() } : {}) };
        const { data } = await api.request<Source>('/sources', { method: 'POST', body: JSON.stringify(value) });
        if (!view.current()) return;
        draft.sources.push(data); (recipe.sources ??= []).push({ sourceId: data.id });
        for (const key of ['sourceTitle', 'sourceAuthor', 'sourceText', 'sourceUrl']) delete draft.pending[key];
      } else {
        let body: FormData | string;
        if (file) { body = new FormData(); body.append('file', file); }
        else body = JSON.stringify({ kind: draft.pending.assetKind || 'video', url: draft.pending.assetUrl?.trim() });
        const { data } = await api.request<{ id: string; kind: string; url: string; status: string }>(file ? '/assets/upload' : '/assets/external', { method: 'POST', body });
        if (!view.current()) return;
        draft.media.push({ assetId: data.id, kind: data.kind, url: data.url, status: data.status });
        (recipe.assets ??= []).push({ assetId: data.id, role: 'reference' });
        if (!file) { delete draft.pending.assetUrl; delete draft.pending.assetKind; }
      }
      draft.generation++;
      draft.notice = t('资料已添加到当前编辑内容，请保存菜谱。', 'Added to this draft. Save the recipe to attach it.', 'Додано до чернетки. Збережіть рецепт.');
    } catch (error) { if (view.current()) draft.error = view.error(error); }
    finally { draft.registration.settleOperation(operation, 'completed'); draft.busy = false; if (view.current()) view.paint(); }
  }
  const materialRows = (recipe.assets || []).map((ref, index) => {
    const media = draft.media.find(m => m.assetId === ref.assetId);
    const controls = h('div', { class: 'kb-row' }, media ? showMedia([{ ...media, ...ref }], view) : h('p', {}, t('素材资料', 'Asset', 'Матеріал')));
    if(media?.kind==='image'&&media.url?.startsWith('/api/v1/assets/')&&!completeKnowledgeImageRights(media.rights)){
      const imageMedia=media;
      if(media.rights?.license&&!allowedImageLicense(media.rights.license)){
        controls.append(h('p',{class:'kb-muted',role:'status'},t('现有图片许可不能用于菜单；请重新上传可授权图片，并保存新菜谱版本。','This image license cannot be used in a menu. Upload an image with usable rights and save a new recipe revision.','Цю ліцензію не можна використовувати в меню. Завантажте нове зображення.')));
      }else{
      const license=h('input',{type:'text',placeholder:'own 或许可名称'}) as HTMLInputElement;
      const author=h('input',{type:'text',placeholder:'图片作者'}) as HTMLInputElement;
      const sourceUrl=h('input',{type:'url',placeholder:'图片来源网址（非自有必填）'}) as HTMLInputElement;
      license.value=media.rights?.license??'';author.value=media.rights?.author??'';sourceUrl.value=media.rights?.sourceUrl??'';
      const feedback=h('div');
      const confirm=button(t('确认图片使用许可','Confirm image rights','Підтвердити права'),()=>void setRights());
      async function setRights(){
        const rights={license:license.value.trim(),author:author.value.trim(),...(sourceUrl.value.trim()?{sourceUrl:sourceUrl.value.trim()}:{})};
        if(!completeKnowledgeImageRights(rights)){
          replace(feedback,h('p',{role:'alert'},t('请填可发布的许可、作者；非自有图片还需来源网址。','Enter a publishable license, author, and source URL for non-owned images.','Вкажіть придатну ліцензію, автора та джерело.')));return;
        }
        const operation=draft.registration.beginOperation('write');confirm.disabled=true;draft.busy=true;
        try{const {data}=await getKnowledgeApi().request<Media>(`/assets/${imageMedia.assetId}/rights`,{method:'POST',body:JSON.stringify(rights)});
          if(!view.current())return;
          imageMedia.rights=data.rights;draft.rightsChanged=true;draft.generation++;
          draft.notice=t('许可资料已固定；请保存菜谱，让新版本记录此图片。','Rights recorded; save the recipe to snapshot the image in a new version.','Права збережено; збережіть нову версію рецепта.');
          view.paint();
        }catch(error){if(view.current())replace(feedback,h('p',{role:'alert'},view.error(error)));}
        finally{draft.registration.settleOperation(operation,'completed');draft.busy=false;confirm.disabled=false;if(view.current())view.paint();}
      }
      controls.append(field(t('图片许可','Image license','Ліцензія зображення'),license),field(t('图片作者','Image author','Автор зображення'),author),field(t('图片来源网址','Image source URL','Джерело зображення'),sourceUrl),
        h('p',{class:'kb-muted'},t('只有确认使用许可并保存新菜谱版本后，图片才能固定到菜单。','Confirm rights and save a new recipe revision before pinning this image to a menu.','Підтвердьте права й збережіть нову версію рецепта.')),confirm,feedback);
      }
    }
    controls.append(field(t('用途', 'Use', 'Призначення'), select(ref.role, [['cover', t('封面', 'Cover', 'Обкладинка')], ['reference', t('参考', 'Reference', 'Довідка')], ['step', t('步骤', 'Step', 'Крок')]], value => {
      ref.role = value as typeof ref.role;
      if (value !== 'step') delete ref.stepId; else ref.stepId = recipe.steps?.[0]?.id;
      view.changed(true);
    })));
    if (ref.role === 'step') controls.append(field(t('关联步骤', 'Linked step', "Пов’язаний крок"), select(ref.stepId || '', [['', t('请选择步骤', 'Choose a step', 'Виберіть крок')], ...(recipe.steps || []).map((step, i) => [step.id, `${i + 1}. ${Object.values(step.text).find(Boolean) || ''}`] as [string, string])], value => { ref.stepId = value; view.changed(); })));
    if (media?.kind === 'video') {
      const clip = h('input', { type: 'checkbox', checked: !!ref.clip });
      clip.addEventListener('change', () => { if (clip.checked) ref.clip = { start: 0, end: 1 }; else delete ref.clip; view.changed(true); });
      controls.append(field(t('记录视频片段', 'Record video clip', 'Записати фрагмент відео'), clip));
      if (ref.clip) controls.append(h('div', { class: 'kb-grid' }, field(t('开始秒数', 'Start (seconds)', 'Початок (секунди)'), input(String(ref.clip.start), value => { ref.clip!.start = value.trim() ? Number(value) : NaN; view.changed(); })), field(t('结束秒数', 'End (seconds)', 'Кінець (секунди)'), input(String(ref.clip.end), value => { ref.clip!.end = value.trim() ? Number(value) : NaN; view.changed(); }))));
    }
    controls.append(button(t('移除素材引用', 'Remove asset reference', 'Вилучити посилання на матеріал'), () => { recipe.assets!.splice(index, 1); view.changed(true); }));
    return controls;
  });
  const upload = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
  upload.addEventListener('change', () => { const file = upload.files?.[0]; if (file) void add('upload', file); });
  const material = section(t('图片与视频', 'Images and videos', 'Зображення та відео'), ...materialRows,
    h('div', { class: 'kb-grid' }, field(t('素材类型', 'Asset type', 'Тип матеріалу'), select(draft.pending.assetKind || 'video', [['video', t('视频', 'Video', 'Відео')], ['image', t('图片', 'Image', 'Зображення')]], value => { draft.pending.assetKind = value; view.changed(); })), textField('assetUrl', t('外部素材网址', 'External asset URL', 'Зовнішня адреса матеріалу'))),
    button(t('添加外链素材', 'Add external asset', 'Додати зовнішній матеріал'), () => void add('external')),
    field(t('上传图片（最多 8 MiB）', 'Upload image (up to 8 MiB)', 'Завантажити зображення (до 8 MiB)'), upload));
  const sourceRows = (recipe.sources || []).map((ref, index) => {
    const source = draft.sources.find(s => s.id === ref.sourceId);
    const url = source && (sourceDouyinUrl(source) ?? (source.metadata?.platform === 'douyin' ? undefined : otherSourceUrl(source.url)));
    const sourceText=source?.textContent??'';
    const preview=sourceText.replace(/\s+/g,' ').trim();
    return h('div', { class: 'kb-row' }, h('strong', {}, source?.title || source?.url || t('来源资料', 'Source', 'Джерело')), source?.author ? h('p', {}, source.author) : null,
      url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', referrerpolicy:'no-referrer' }, url) : null,
      sourceText ? h('p',{class:'kb-source-excerpt kb-muted'},`${t('原文摘要','Source preview','Короткий опис')}: ${preview.slice(0,96)}${preview.length>96?'…':''}`) : null,
      sourceText ? h('details',{class:'kb-source-evidence'},h('summary',{},t('展开查看原始证据','Expand original evidence','Розгорнути оригінальні дані')),
        h('p',{style:'white-space:pre-wrap'},sourceText)) : null,
      ref.evidence ? jsonEvidence(ref.evidence, t('引用原始证据', 'Reference evidence', 'Дані посилання')) : null,
      button(t('移除来源引用', 'Remove source reference', 'Вилучити посилання на джерело'), () => { recipe.sources!.splice(index, 1); view.changed(true); }));
  });
  return [material, section(t('来源资料', 'Sources', 'Джерела'), ...sourceRows, textField('sourceTitle', t('来源标题', 'Source title', 'Назва джерела')), textField('sourceAuthor', t('作者', 'Author', 'Автор')), textField('sourceUrl', t('来源网址', 'Source URL', 'URL джерела')), textField('sourceText', t('来源原文', 'Source text', 'Текст джерела'), true), button(t('添加这份资料', 'Add source', 'Додати джерело'), () => void add('source')))];
}
