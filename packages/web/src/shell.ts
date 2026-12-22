/** Reference v3 application chrome. Core routes remain ordinary protected links;
 * the existing drawer retains utilities, theme and keyboard/focus behavior. */
import type { BuildManifest } from "@canteenos/core";
import type { Publication } from "./data";
import { h, replace } from "./dom";
import { LANGS, LANG_CHIP, LANG_NAME, LANG_TAG, getLang, setLang, t, type Lang } from "./i18n";
import { hrefOf, type Route } from "./router";
import { THEMES, getTheme, setTheme } from "./theme";
import {planChoiceLabel,planHref,weekPlanId,type PlanSelection} from './plan-selection';
import {weekStartOfPlanId} from '@canteenos/core';
import {localDateIso} from './local-date';
import {peekToken} from './admin/token';

import { chefOnly, hasChefToken } from "./pages/chef-only";
export interface Shell {
  /** 换一个全新的空 outlet 挂到主区域（旧的摘掉），返回给页面 render 用 */
  newOutlet(): HTMLElement;
  setTitle(text: string): void;
  setActive(route: Route, rest?: string): void;
  /** Same validated publication as main; old one-argument callers retain legacy semantics. null clears unavailable navigation. */
  setBuild(build: BuildManifest | null, kind?: Publication["kind"]): void;
  setPlanSelection(selection:PlanSelection,onChoose:(id:string)=>void):void;
  /** 语言变了 / SW 接管了本页（src/pwa.ts）：重画壳层全部文案与抽屉底部状态 */
  refresh(): void;
  openDrawer(): void;
  closeDrawer(): void;
  isDrawerOpen(): boolean;
}

/** 抽屉条目：设计稿里的方格字 + 文案键 */
const NAV: ReadonlyArray<{ route: Route; icon: string; l1: "drawer.prep" | "drawer.purchase" | "drawer.menu" | "drawer.dishes"; l2: "drawer.prep.role" | "drawer.purchase.role" | "drawer.menu.role" | "drawer.dishes.role" }> = [
  { route: "prep", icon: "П", l1: "drawer.prep", l2: "drawer.prep.role" },
  { route: "purchase", icon: "采", l1: "drawer.purchase", l2: "drawer.purchase.role" },
  { route: "menu", icon: "М", l1: "drawer.menu", l2: "drawer.menu.role" },
  { route: "dishes", icon: "菜", l1: "drawer.dishes", l2: "drawer.dishes.role" },
];

const FOCUSABLE = 'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function cornerGlyph(): HTMLElement[] {
  return [h("i"), h("i"), h("i"), h("i")];
}

export function formatBuiltAt(iso: string | null | undefined, lang: Lang): string {
  if (!iso) return t("foot.updated.unknown");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(LANG_TAG[lang], { dateStyle: "medium", timeStyle: "short" }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

/** 抽屉底部的网络状态：navigator.onLine + 本页是否已由 service worker 接管（#12） */
export type NetState = "online" | "cached" | "offline";
export function netState(): NetState {
  if (navigator.onLine) return "online";
  const sw = navigator.serviceWorker;
  return sw && sw.controller ? "cached" : "offline";
}

export function mountShell(root: HTMLElement, local = import.meta.env?.VITE_LOCAL_MODE === '1'): Shell {
  let active: Route = "prep";
  let activeRest = "";
  let build: BuildManifest | null = null;
  let publicationKind: Publication["kind"] | null = null;
  let selected:PlanSelection|undefined;
  let choosePlan:((id:string)=>void)|undefined;
  let open = false;

  // ---- 顶栏 ----
  const corner = h("button", { class: "corner", type: "button", "aria-expanded": "false", "aria-controls": "drawer" }, ...cornerGlyph());
  const title = h("h1", { class: "t" });
  const select = h("select", { id: "lang" });
  const langLabel = h("span", { class: "sr-only" });
  const dd = h("label", { class: "dd", for: "lang" }, langLabel, select);
  const planImport = h("a", { class: "plan-import", hidden: true });
  const appbar = h("header", { class: "appbar" }, corner, title, planImport, dd);

  // ---- 主内容 ----
  const main = h("main", { id: "main" });
  const planBar=h('div',{class:'plan-selection'});

  // ---- 抽屉 ----
  const scrim = h("div", { class: "scrim", hidden: true });
  const drawer = h("div", { id: "drawer", class: "drawer", role: "dialog", "aria-modal": "true", hidden: true });

  const coreNav = h("nav", {class:"core-nav"});
  if(local){
    root.setAttribute('data-local-app','');
    // Translating individual meal labels can turn the same slot into two different meals.
    root.setAttribute('translate','no');
  }
  root.replaceChildren(appbar,planBar, main, coreNav, scrim, drawer);

  // ---- 语言下拉 ----
  for (const l of LANGS) select.append(h("option", { value: l, title: LANG_NAME[l] }, LANG_CHIP[l]));
  select.addEventListener("change", () => {
    const v = select.value;
    if ((LANGS as readonly string[]).includes(v)) setLang(v as Lang);
  });

  // ---- 抽屉内容 ----
  function isCurrent(href: string): boolean {
    const path = active === 'admin' ? `${hrefOf('admin')}/${activeRest.split('/').filter(Boolean).map(encodeURIComponent).join('/')}` : hrefOf(active);
    const target = href.split('?')[0];
    return target === path || active !== 'admin' && target?.startsWith(`${path}/`) === true;
  }
  const localized=(zh:string,en:string,uk:string)=>({zh,en,uk})[getLang()];
  const currentId=()=>selected?selected.id:build?.plans.at(0)??null;
  const sharedHref=(page:Route,rest='')=>selected?.href(page,rest)??planHref(page,rest,null);
  // The Mac launcher opens the library. Route identities stay intact so that
  // publication refreshes can never replace a live editor with a reader.
  function localNavigation() {
    const editing=hasChefToken();
    const section=active==='admin' ? activeRest.split('/')[0] : active;
    const recipes=active==='dishes'||(editing&&section==='knowledge');
    const menu=active==='menu'||(editing&&(section==='plan'||section==='publish'));
    const cooking=editing&&section==='cooking-log';
    const tools=localized('更多工具','More tools','Інші інструменти');
    const primary=[
      {key:'menu',href:sharedHref('menu'),label:t('page.menu'),current:menu},
      {key:'dishes',href:editing?'#/admin/knowledge':sharedHref('dishes'),
        label:editing?localized('菜谱','Recipes','Рецепти'):t('page.dishes'),current:recipes},
      {key:'prep',href:sharedHref('prep'),label:t('page.prep'),current:active==='prep'},
      {key:'purchase',href:sharedHref('purchase'),label:localized('采购','Shopping','Закупівлі'),current:active==='purchase'},
      {key:'guide',href:hrefOf('guide'),label:t('page.guide'),current:active==='guide'},
    ] as const;
    const id=currentId()??weekPlanId();
    const inbox=activeRest==='knowledge/inbox'||activeRest==='knowledge/drafts';
    const steps=!editing?[]:recipes?[
      {href:'#/admin/knowledge',label:localized('菜谱库','Library','Бібліотека'),current:section==='knowledge'&&!inbox},
      {href:'#/admin/knowledge/drafts',label:localized('待整理','To organize','До опрацювання'),current:activeRest==='knowledge/drafts'},
      {href:sharedHref('dishes'),label:localized('菜单菜品','On the menu','Страви в меню'),current:section==='dishes'},
    ]:menu?[
      {href:sharedHref('menu'),label:localized('看菜单','View menu','Перегляд'),current:active==='menu'},
      {href:planHref('admin',`plan/${id}`,id),label:localized('排菜','Plan meals','Планування'),current:section==='plan'},
      {href:sharedHref('admin','publish'),label:localized('发布','Publish','Публікація'),current:section==='publish'},
    ]:[];
    const heading=active==='admin'&&!editing ? t('app.name')
      : primary.find(item=>item.current)?.label ?? (cooking?localized('实做记录','Cooking log','Журнал приготування') : active==='admin'?tools:t('page.qr'));
    return {primary,steps,heading,tools,editing,showPicker:section!=='knowledge'&&active!=='qr'&&(active!=='admin'||editing)};
  }
  function renderPlanSelection():void {
    if(!selected||active==='guide'){replace(planBar);planBar.hidden=true;return;}
    const nav=local?localNavigation():null;
    const steps=nav?.steps.length ? h('nav',{class:'local-collections','aria-label':nav.heading},
      ...nav.steps.map(step=>step.current
        ? h('span',{'aria-current':'page'},step.label)
        : h('a',{href:step.href},step.label))) : null;
    if(nav&&!nav.showPicker){replace(planBar,steps);planBar.hidden=!steps;return;}
    planBar.hidden=false;
    const id=selected.id,lang=getLang(),control=h('select',{id:'plan-selection','aria-label':localized('所选计划','Selected plan','Вибраний план')});
    const current=weekPlanId(),next=weekPlanId(1),editing=hasChefToken();
    const choices=!editing&&publicationKind==='team-meals' ? selected.publishedChoices??selected.choices : selected.choices;
    control.append(h('option',{value:'',disabled:true},editing
      ?localized('选择或创建计划','Choose or create a plan','Виберіть або створіть план')
      :localized('选择已发布的计划','Choose a published plan','Виберіть опублікований план')));
    if(editing)control.append(h('option',{value:'@current'},localized('本周计划 · 选择或创建','This week · choose or create','Цей тиждень · вибрати або створити')),
      h('option',{value:'@next'},localized('下周计划 · 选择或创建','Next week · choose or create','Наступний тиждень · вибрати або створити')));
    for(const choice of choices){
      const state=choice.pending ? localized(' · 计划中',' · Planned',' · Заплановано')
        : local&&active==='menu'&&editing&&selected.teamPlans&&choice.pending===false
          ? localized(' · 已确定',' · Confirmed',' · Підтверджено') : '';
      control.append(h('option',{value:choice.id},planChoiceLabel(choice,lang)+state));
    }
    if(id&&!choices.some(choice=>choice.id===id)){
      const state=build?.plans.includes(id)?localized('暂时无法读取','Unavailable','Недоступний'):localized('尚未发布','Not published yet','Ще не опубліковано');
      control.append(h('option',{value:id,disabled:!editing},planChoiceLabel({id,start:weekStartOfPlanId(id,localDateIso())??undefined},lang)+' · '+state));
    }
    control.disabled=!editing&&!choices.length;
    control.value=id??'';
    control.addEventListener('change',()=>{
      const target=control.value==='@current'?current:control.value==='@next'?next:control.value;
      const start=weekStartOfPlanId(target,localDateIso()),end=start?new Date(Date.parse(`${start}T12:00:00Z`)+6*86400000).toISOString().slice(0,10):null;
      const existing=control.value.startsWith('@')&&start&&end?choices.find(choice=>choice.start&&choice.end&&choice.start<=start&&choice.end>=end):undefined;
      choosePlan?.(existing?.id??target);
    });
    replace(planBar,steps,h('label',{for:'plan-selection'},h('span',{class:local?'sr-only':null},localized('所选计划','Selected plan','Вибраний план')),control),
      !local&&editing&&h('a',{class:'plan-selection-create',href:planHref('admin',`plan/${id??current}`,id??current)},localized(id?'排菜 / 编辑':'创建本周计划',id?'Plan / edit':'Create this week’s plan',id?'Планувати / редагувати':'Створити план на цей тиждень')),
      local&&!peekToken()&&(active==='dishes'||active==='menu')&&h('p',{class:'local-reader-note'},localized(
        '只读 · 仅显示已发布的菜单。编辑请从 Mac 桌面打开「CanteenOS」。',
        'Read only · Published menus. To edit, open CanteenOS on the Mac desktop.',
        'Лише перегляд опублікованих меню. Для змін відкрийте CanteenOS на робочому столі Mac.')));
  }
  const iconPaths = {
    guide:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    prep:'M4 8h16M6 8v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8M9 4h6M3 12h3m12 0h3',
    menu:'M5 5h14v15H5zM8 3v4m8-4v4M8 11h8m-8 4h5',
    purchase:'M3 4h2l3 12h10l3-9H6M9 20h.01M18 20h.01',
    dishes:'M3 11h18a9 9 0 0 1-18 0zM8 21h8M9 7c0-1.5 1.5-1.5 1.5-3M14 7c0-1.5 1.5-1.5 1.5-3',
    plan:'M5 5h14v15H5zM8 3v4m8-4v4M8 11h2m4 0h2m-8 4h2m4 0h2',
  };
  function renderCoreNav():void {
    const token = hasChefToken();
    const [section,id,action]=activeRest.split('/');
    const onPlan = token && active === 'admin' && (local
      ? section==='plan' && id!=='import' && (!action||action==='select')
      : /^plan\/[^/]+$/.test(activeRest));
    planImport.hidden = !onPlan;
    if (onPlan) planImport.setAttribute('href',planHref('admin',`plan/${id||currentId()||weekPlanId()}/import`));
    else planImport.removeAttribute('href');
    planImport.textContent = localized('导入','Import','Імпорт');
    planImport.setAttribute('aria-label',localized('粘贴导入','Paste import','Імпорт зі вставленого тексту'));
    coreNav.setAttribute('aria-label',localized('主导航','Main navigation','Основна навігація'));
    const planId=currentId();
    const items=local?localNavigation().primary:([
      {key:'prep',href:sharedHref('prep'),label:localized('备料','Prep','Підготовка')},
      {key:'menu',href:sharedHref('menu'),label:localized('菜单','Menu','Меню')},
      {key:'purchase',href:sharedHref('purchase'),label:localized('采购','Shopping','Закупівлі')},
      {key:'dishes',href:sharedHref('dishes'),label:localized('菜品','Dishes','Страви')},
      {key:'plan',href:planId?sharedHref('admin',`plan/${planId}`):selected?planHref('admin',`plan/${weekPlanId()}`,weekPlanId()):null,label:localized('菜单计划','Plan','План')},
    ] as const).filter(item=>token||item.key!=='plan');
    replace(coreNav,...items.map(item=>{
      const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${iconPaths[item.key]}"/></svg>`;
      const glyph=h('span',{class:'nav-glyph','aria-hidden':'true',style:`--nav-icon:url("data:image/svg+xml,${encodeURIComponent(svg)}")`});
      const current='current' in item?item.current:item.href&&isCurrent(item.href);
      return h(item.href?'a':'span',{href:item.href,'aria-disabled':item.href?null:'true','aria-current':current?'page':null},glyph,h('span',{},item.label));
    }));
  }
  function drawerItems() {
    if(local){
      const {primary,editing,tools}=localNavigation();
      return [...primary,...(editing?[{href:'#/admin',label:tools,current:active==='admin'&&!activeRest}]:[])]
        .map(({href,label,current})=>h('a',{class:'di',href,'aria-current':current?'page':null},h('span',{class:'l1'},label)));
    }
    const team = publicationKind === 'team-meals';
    const items: HTMLElement[] = NAV.map(({ route, icon, l1, l2 }) =>
      h(
        "a",
        { class: "di", href: sharedHref(route), "aria-current": route === active ? "page" : null },
        h("span", { class: "ic", "aria-hidden": "true" }, icon),
        h("span", { class: "tx" },
          h("span", { class: "l1" }, t(route === 'menu' && team ? 'page.teamMenu' : l1)),
          h("span", { class: "l2" }, t(route === 'menu' ? (team ? 'drawer.teamMenu.role' : publicationKind === 'legacy' ? l2 : 'drawer.menu.view') : l2))),
      ),
    );
    const inboxHref = `${hrefOf('admin')}/knowledge/inbox`;
    const chefInbox = h(
      "a",
      { class: "di", href: inboxHref, "aria-current": isCurrent(inboxHref) ? "page" : null },
      h("span", { class: "ic", "aria-hidden": "true" }, "厨"),
      h("span", { class: "tx" },
        h("span", { class: "l1" }, t("drawer.chef")),
        h("span", { class: "l2" }, t("drawer.chef.role"))),
    );
    const planId = currentId();
    const planHref = planId ? sharedHref('admin',`plan/${planId}`) : selected?sharedHref('admin',`plan/${weekPlanId()}`):null;
    const plan = h(
      planHref ? "a" : "div",
      { class: planHref ? "di" : "di soon", href: planHref, "aria-disabled": planHref ? null : "true",
        "aria-current": planHref && isCurrent(planHref) ? "page" : null },
      h("span", { class: "ic", "aria-hidden": "true" }, "计"),
      h("span", { class: "tx" },
        h("span", { class: "l1" }, t(team ? "drawer.teamPlan" : "drawer.plan")),
        h("span", { class: "l2" }, t(planHref ? "drawer.plan.role" : build ? "drawer.plan.empty" : "drawer.plan.unavailable"))),
    );

    return [...items,chefInbox,plan];
  }
  function renderDrawer(): void {
    const focused = open && drawer.contains(document.activeElement) ? document.activeElement : null;
    const focusedHref = focused?.getAttribute('href');
    const focusedTheme = focused?.getAttribute('data-theme-value');
    const lang = getLang();
    const themeLabel = h("span", { class: "label", id: "theme-label" }, t("theme.label"));
    const toggle = h("div", { class: "toggle", role: "group", "aria-labelledby": "theme-label" });
    const cur = getTheme();
    for (const th of THEMES) {
      const b = h("button", { type: "button", "aria-pressed": th === cur ? "true" : "false", "data-theme-value": th }, t(`theme.${th}`));
      b.addEventListener("click", () => {
        setTheme(th);
        for (const x of toggle.querySelectorAll<HTMLButtonElement>("button")) {
          x.setAttribute("aria-pressed", x.dataset["themeValue"] === th ? "true" : "false");
        }
      });
      toggle.append(b);
    }

    // 三态（#12）：在线 / 离线但 SW 已接管本页（离线副本可用）/ 离线且没有 SW（第一次打开就断网）
    const state = netState();
    const foot = h(
      "div",
      { class: "foot" },
      h("span", {}, `${t("foot.updated")} `, h("b", {}, formatBuiltAt(build?.builtAt, lang))),
      chefOnly(() => h("span", { class: "app-version" }, `${localized("应用版本", "App version", "Версія застосунку")} ${__APP_VERSION__}`)),
      h(
        "span",
        { class: state === "online" ? "online" : state === "cached" ? "offline cached" : "offline" },
        h("b", {}, state === "online" ? t("foot.online") : state === "cached" ? t("foot.offlineCached") : t("foot.offline")),
      ),
    );

    drawer.setAttribute("aria-label", t("drawer.title"));
    replace(
      drawer,
      h(
        "div",
        { class: "brand" },
        h("span", { class: "corner", "aria-hidden": "true" }, ...cornerGlyph()),
        h("div", {}, h("div", { class: "n" }, t("app.name")), h("div", { class: "s" }, t("app.tagline"))),
      ),
      h("nav", { "aria-label": t("drawer.title") }, ...drawerItems()),
      h("div", { class: "theme" }, themeLabel, toggle),
      foot,
    );
    renderCoreNav();
    if (focused) {
      const equivalent = [...drawer.querySelectorAll<HTMLElement>(FOCUSABLE)].find(el =>
        (focusedHref && el.getAttribute('href') === focusedHref) || (focusedTheme && el.getAttribute('data-theme-value') === focusedTheme));
      (equivalent ?? drawer.querySelector<HTMLElement>('a[aria-current="page"]') ?? drawer.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    }
  }

  function renderChrome(): void {
    const lang = getLang();
    document.documentElement.lang = LANG_TAG[lang];
    select.value = lang;
    langLabel.textContent = t("lang.label");
    corner.setAttribute("aria-label", open ? t("drawer.close") : t("drawer.open"));
    renderDrawer();
    renderPlanSelection();
  }

  // ---- 打开 / 关闭 ----
  function openDrawer(): void {
    if (open) return;
    open = true;
    renderDrawer(); // 刷新在线状态与高亮
    scrim.hidden = false;
    drawer.hidden = false;
    main.setAttribute("inert", "");
    coreNav.setAttribute("inert", "");
    planBar.setAttribute("inert", "");
    corner.setAttribute("aria-expanded", "true");
    corner.setAttribute("aria-label", t("drawer.close"));
    corner.classList.add("open");
    const first = drawer.querySelector<HTMLElement>('a[aria-current="page"]') ?? drawer.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
  }
  function closeDrawer(restoreFocus = true): void {
    if (!open) return;
    open = false;
    scrim.hidden = true;
    drawer.hidden = true;
    main.removeAttribute("inert");
    coreNav.removeAttribute("inert");
    planBar.removeAttribute("inert");
    corner.setAttribute("aria-expanded", "false");
    corner.setAttribute("aria-label", t("drawer.open"));
    corner.classList.remove("open");
    if (restoreFocus) corner.focus();
  }

  corner.addEventListener("click", () => (open ? closeDrawer() : openDrawer()));
  scrim.addEventListener("click", () => closeDrawer());
  drawer.addEventListener("click", (e) => {
    // 点条目：不拦默认跳转（hash 变化由 router 处理），只收起抽屉；焦点回角标，键盘用户不会掉到 body
    if ((e.target as HTMLElement).closest("a.di")) closeDrawer();
  });
  drawer.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeDrawer();
      return;
    }
    if (e.key === "Tab") {
      const els = Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => !x.hasAttribute("aria-disabled"));
      if (els.length === 0) return;
      const first = els[0]!;
      const last = els[els.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  window.addEventListener("online", () => open && renderDrawer());
  window.addEventListener("offline", () => open && renderDrawer());

  renderChrome();

  return {
    newOutlet() {
      const el = h("section", { class: "outlet" });
      main.replaceChildren(el);
      return el;
    },
    setTitle(text) {
      if(local)text=localNavigation().heading;
      else if(active==='admin'&&/^plan\/[^/]+$/.test(activeRest))text=localized('菜单计划','Meal plan','План меню');
      title.textContent = text;
      document.title = text ? `${text} · ${t("app.name")}` : t("app.name");
    },
    setActive(route, rest = "") {
      const guideChanged = (active === 'guide') !== (route === 'guide');
      active = route;
      activeRest = rest;
      if(local){renderPlanSelection();renderDrawer();return;}
      if(guideChanged)renderPlanSelection();
      renderCoreNav();
      for (const a of drawer.querySelectorAll<HTMLAnchorElement>("a.di")) {
        const isActive = isCurrent(a.getAttribute("href") ?? "");
        if (isActive) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      }
    },
    setBuild(b, kind = "legacy") {
      build = b;
      publicationKind = b ? kind : null;
      renderDrawer();
    },
    setPlanSelection(value,onChoose){selected=value;choosePlan=onChoose;renderPlanSelection();renderDrawer();},
    refresh: renderChrome,
    openDrawer,
    closeDrawer: () => closeDrawer(),
    isDrawerOpen: () => open,
  };
}
