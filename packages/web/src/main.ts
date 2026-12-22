/**
 * 入口：挂应用壳 → 同版资料/共享计划选择 → hash 路由分发到 pages/<route>.ts。
 * 语言切换 = 重画壳层 + 重新 render 当前页；主题在壳层内切换（theme.ts）。
 * PWA（SW 注册、「有新版本」提示条、iOS 提示）在 pwa.ts，这里只调 initPwa(shell)。
 * 页面契约见 src/types.ts。
 */
import "./tokens.css";
import "./styles.css";

import { dataApi, PublishedDataError, type Publication } from "./data";
import { getLang, onLangChange, t } from "./i18n";
import { initPwa } from "./pwa";
import { normalize, onRoute, type Route } from "./router";
import { mountShell } from "./shell";
import { applyTheme } from "./theme";
import type { PageCtx, PageRender } from "./types";
import { createPageReloadCoverage, inspectReloadSafety } from './view-models/reload-safety';
import { consumeTokenFromRest, getAuthSessionVersion, peekAuthSessionVersion,onAuthSessionChange, peekToken } from './admin/token';
import { ensureKitchenAccess, kitchenAccess, readTeamPlans } from './admin/local-access';
import {createPlanSelection,routePlanId,planHref} from './plan-selection';

// Native module caching retains each renderer's editor/auxiliary state across visits.
const PAGES: Record<Route, () => Promise<{ render: PageRender }>> = {
  prep: () => import('./pages/prep'),
  purchase: () => import('./pages/purchase'),
  menu: () => import('./pages/menu'),
  dishes: () => import('./pages/dishes'),
  admin: () => import('./pages/admin'),
  qr: () => import('./pages/qr'),
  guide: () => import('./pages/guide'),
};
/** 顶栏标题键 */
const TITLE = { prep: "page.prep", purchase: "page.purchase", menu: "page.menu", dishes: "page.dishes", admin: "page.admin", qr: "page.qr", guide: "page.guide" } as const;

function boot(): void {
  applyTheme();
  const root = document.getElementById("app");
  if (!root) throw new Error("#app not found");
  const shell = mountShell(root);
  const selection=createPlanSelection(typeof sessionStorage==='undefined'?null:sessionStorage);
  let selectionAuth=getAuthSessionVersion();
  let publication: Publication | null = null;
  let publicationError: PublishedDataError | null = null;
  let publicationRequest = 0;
  initPwa(shell, {
    usesPublication: () => publicationRequest > 0,
    refreshPublication: () => refreshPublication(true),
    appliedPublication() {
      // A failed plan read leaves the picker incomplete even when build.json loaded.
      if (publication?.kind === 'team-meals' && selection.snapshot().publishedChoices?.length !== publication.manifest.plans.length) return null;
      return publication;
    },
  });
  const reloadCoverage = createPageReloadCoverage();
  let ready = false; // 菜单相关页面等待 build.json。通用图卡不依赖发布资料。
  let current: { route: Route; rest: string; navigationId: symbol } | null = null;
  let renderGeneration = 0;
  let pageStarted = false;
  let readOnlyPurchase = false;
  function updateSelection():void {
    const auth=getAuthSessionVersion();
    if(auth!==selectionAuth){selectionAuth=auth;selection.clearPrivateNames();}
    // During a role lookup even the links built by the shell must be public.
    const publishedOnly=import.meta.env?.VITE_LOCAL_MODE==='1'&&kitchenAccess()!==true;
    shell.setPlanSelection?.(selection.snapshot({publishedOnly}),id=>{
      selection.select(id);
      updateSelection();
      if(!current)return;
      const {route,rest}=current;
      const carried=/^plan\/[a-z][a-z0-9-]*\/(select\/kb-[0-9a-f]{32}-v[1-9][0-9]*)$/.exec(rest)?.[1];
      const target=route==='admin'&&rest.startsWith('plan')?`plan/${id}${carried?'/'+carried:''}`:route==='menu'||route==='prep'||route==='dishes'?'':route==='purchase'&&(!rest||rest.startsWith('new'))?`new/${id}`:rest;
      location.hash=planHref(route,target,id);
    });
  }

  function renderPage(): void {
    if (!current) return;
    const generation = ++renderGeneration;
    pageStarted = false;
    readOnlyPurchase = false;
    const entry = current;
    const { route, rest } = entry;
    const auth = getAuthSessionVersion(), lang = getLang(), source = publication, failure = publicationError;
    let planId=selection.id;
    updateSelection();
    shell.setActive(route, rest);
    shell.setTitle(t(route === "menu" && publication?.kind === "team-meals" ? "page.teamMenu" : TITLE[route]));
    const el = shell.newOutlet();
    const loading = document.createElement("p");
    loading.className = "muted";
    loading.textContent = t("data.loading");
    el.append(loading);
    // No renderer has started: do not create coverage or retire an earlier unresolved page.
    if (!ready && route !== 'guide') return;
    function isCurrent(): boolean {
      if (generation !== renderGeneration || !el.isConnected) return false;
      if(route==='guide')return getLang()===lang;
      if(planId!==selection.id)return false;
      if (peekAuthSessionVersion() !== auth || getLang() !== lang || publication !== source || publicationError !== failure) {
        renderPage();
        return false;
      }
      return true;
    }
    async function loadPage(): Promise<void> {
      try {
        if (route === 'guide') {
          // Restore signed-in links in the background. The public card needs neither a role nor a plan.
          if (import.meta.env?.VITE_LOCAL_MODE === '1' && peekToken() && kitchenAccess() === undefined) {
            void ensureKitchenAccess().then(() => { if (isCurrent()) updateSelection(); });
          }
        } else if (import.meta.env?.VITE_LOCAL_MODE === '1' && peekToken()) {
          if (kitchenAccess() === undefined) {
            await ensureKitchenAccess();
            if (!isCurrent()) return;
            // Update the chrome before mounting an editor, never redraw a live shopping form.
            updateSelection();
            shell.setTitle(t(TITLE[route]));
          }
          // Keep published-only sessions on published choices during migration.
          if (kitchenAccess() === false && source && selection.forgetUnpublished()) {
            if (route === 'purchase' && rest.startsWith('new/')) entry.rest = '';
            history.replaceState(history.state, '', planHref(route, entry.rest));
            renderPage();
            return;
          }
          if (route === 'admin' && kitchenAccess() !== true) {
            if (kitchenAccess() === false) {
              const target = rest.startsWith('knowledge') ? 'dishes' : rest ? 'menu' : 'purchase';
              location.replace(planHref(target, '', planId));
              return;
            }
            loading.textContent = {zh:'暂时无法确认操作权限。',en:'Could not check access.',uk:'Не вдалося перевірити доступ.'}[lang];
            const retry = document.createElement('button');
            retry.textContent = {zh:'重试',en:'Retry',uk:'Повторити'}[lang];
            retry.addEventListener('click', renderPage);
            el.append(retry);
            reloadCoverage.beginRender(route, rest)('read-only');
            return;
          }
          if (kitchenAccess() === true) {
            const index = await readTeamPlans();
            if (!isCurrent()) return;
            selection.setTeamPlans(index);
            planId = selection.id;
            updateSelection();
            if (!index && (route === 'menu' || route === 'prep' || route === 'dishes')) {
              loading.textContent = {zh:'暂时读不到团队保存的菜单。',en:'Saved team menus are unavailable.',uk:'Збережені меню команди недоступні.'}[lang];
              const retry = document.createElement('button');
              retry.textContent = {zh:'重试',en:'Retry',uk:'Повторити'}[lang];
              retry.addEventListener('click', renderPage);
              el.append(retry);
              reloadCoverage.beginRender(route, rest)('read-only');
              return;
            }
          }
        }
        const { render } = await PAGES[route]();
        if (!isCurrent()) return;
        loading.remove();
        pageStarted = true;
        const coverage = reloadCoverage.beginRender(route, rest);
        const ctx: PageCtx = { lang, planId, navigationId:entry.navigationId, planSelection:{...selection.snapshot(),select(id,name){
            // A background publication refresh cannot invalidate an active editor.
            if(generation!==renderGeneration||!el.isConnected||peekAuthSessionVersion()!==auth||getLang()!==lang||selection.id!==planId)return;
            selection.select(id,name);updateSelection();
            // Keep legacy page rest and never preserve a credential route in a copyable link.
            if(current)history.replaceState(history.state,'',selection.href(current.route,current.rest));
          }}, route, rest, data: dataApi, t, publication: source, publicationError: failure,
          refreshLocalPublication: import.meta.env?.VITE_LOCAL_MODE === '1' ? () => refreshPublication(true) : undefined,
          setReloadCoverage(value) {
            coverage(value);
            if(generation===renderGeneration&&route==='purchase')readOnlyPurchase=value==='read-only';
          },
        };
        ctx.planSelection!.consumeDish=dishRef=>{
          // The URL belongs to this navigation, not to a particular language render.
          if(current!==entry||peekAuthSessionVersion()!==auth||!planId||selection.id!==planId)return;
          if(current?.route!=='admin'||current.rest!==`plan/${planId}/select/${dishRef}`)return;
          current.rest=`plan/${planId}`;
          history.replaceState(history.state,'',selection.href(current.route,current.rest));
        };
        ctx.planSelection!.selectSlot=(date,mealType)=>{
          if(generation!==renderGeneration||!el.isConnected||peekAuthSessionVersion()!==auth||getLang()!==lang||selection.id!==planId)return;
          selection.selectSlot(date,mealType);updateSelection();
          if(current&&(route==='menu'||route==='prep'))history.replaceState(history.state,'',selection.href(route,current.rest));
        };
        await render(el, ctx);
      } catch (err: unknown) {
        console.error(err);
        if (generation !== renderGeneration || !el.isConnected) return;
        // Once started, the page owns coverage; a renderer failure cannot acknowledge it.
        if (!pageStarted && !isCurrent()) return;
        loading.remove();
        const p = document.createElement("p");
        p.className = "muted";
        p.textContent = t("data.notReady");
        el.append(p);
      }
    }
    void loadPage();
  }

  function viewingMenu(){
    return current?.route==='menu'||current?.route==='prep'||current?.route==='dishes';
  }
  // A prep page may host a short-lived editor. Refreshes can race with opening it
  // while a read is in flight. Its own version check will reject any stale save.
  function editingPrep(){
    return current?.route==='prep'&&inspectReloadSafety().records.some(r=>r.kind==='prep-task');
  }
  onAuthSessionChange(()=>{
    selection.clearPrivateNames();selectionAuth=getAuthSessionVersion();updateSelection();
    if(import.meta.env?.VITE_LOCAL_MODE==='1'&&viewingMenu()&&ready)renderPage();
  });
  if(import.meta.env?.VITE_LOCAL_MODE==='1'){
    // Check again on return even if the separate visitor publication did not change.
    document.addEventListener('visibilitychange',async()=>{
      if(document.visibilityState!=='visible'||!ready||!viewingMenu()||kitchenAccess()!==true)return;
      const generation=renderGeneration;
      const next=await readTeamPlans();
      if(generation===renderGeneration&&next&&next.revision!==selection.snapshot().teamRevision&&!editingPrep())renderPage();
    });
  }

  normalize();
  onRoute((route, rest,linkedPlan,linkedMeal) => {
    // Never retain a credential-bearing route in page identity, PageCtx, or language redraw state.
    current = { route, rest: route === 'admin' ? consumeTokenFromRest(rest) : rest, navigationId:Symbol() };
    const chosen=route==='guide'?undefined:routePlanId(route,current.rest)??linkedPlan;
    if(chosen)selection.select(chosen);
    if (import.meta.env?.VITE_LOCAL_MODE === '1' && route === 'admin' && current.rest === 'guide') {
      // The local launcher may pick a week, but the resulting card link is public.
      current = { route: 'guide', rest: '', navigationId: current.navigationId };
      history.replaceState(null, '', '#/guide');
    }
    if(linkedMeal&&(route==='menu'||route==='prep'))selection.selectSlot(current.rest.split('/')[0]??'',linkedMeal);
    renderPage();
    if (current.route !== 'guide' && publicationRequest === 0) void refreshPublication();
  });
  onLangChange(() => {
    shell.refresh();
    renderPage();
  });

  async function refreshPublication(fresh = false): Promise<void> {
    const request = ++publicationRequest;
    let next: Publication | null = null;
    let failure: PublishedDataError | null = null;
    try { next = await dataApi.loadPublication({ fresh }); }
    catch (error) { failure = error instanceof PublishedDataError ? error : new PublishedDataError('unavailable', 'manifest', '', null); }
    if (request !== publicationRequest) return;
    const initial = !ready;
    await selection.resolve(next,dataApi);
    if(request!==publicationRequest)return;
    publication = next;
    publicationError = failure;
    ready = true;
    shell.setBuild(next?.manifest ?? null, next?.kind);
    updateSelection();
    if (current?.route === 'guide') return;
    // Reader updates must not replace an active editor DOM or its pending operations.
    if (initial || !pageStarted || readOnlyPurchase || (current?.route !== 'admin' && current?.route !== 'purchase' && !editingPrep())) renderPage();
  }
}

boot();
