/**
 * CanteenOS 核心类型（v2 收窄模型，ADR-0006）。
 *
 * ⚠️ 单一事实源是 schemas/*.schema.json（JSON Schema draft 2020-12）。
 * 本文件是与其逐字段对应的手写 TypeScript 投影；变更顺序硬性规定为
 * schema → types → data → docs（见 CONTRIBUTING.md / ADR-0003）。
 *
 * v2 实体（5 个，目录即知识库 data/，一实体一文件、文件名即 ID）：
 *   Ingredient / Technique（单文件词表）/ Dish / MenuPlan / PurchaseOrder（引擎输出快照）
 * 已删除（git 历史保留）：Supplier、UnitConversionRule、Feedback、DishPack 及 PO 状态机。
 */

// ---------------------------------------------------------------------------
// common.schema.json
// ---------------------------------------------------------------------------

/** 人类可读的稳定 ID，小写 kebab-case（schema: ^[a-z][a-z0-9-]*$）。实体 id = data/ 下的文件名。 */
export type Id = string;

/**
 * 内容级三语字符串。至少提供一种语言；fallback 链 zh → en → uk。
 * 翻译状态（machine/human）不在数据本体，走旁文件 translations.lock.json。
 * 见 docs/i18n.md。
 */
export interface I18nString {
  zh?: string;
  en?: string;
  uk?: string;
}

/**
 * 规范单位（内部统一符号，本地化显示由客户端负责）。
 * g↔kg、ml↔l 为代码常量换算；pcs↔g 只靠 Ingredient.pcsToGram。
 * "to-taste"（适量，G2）：无量配料的诚实表达——此时 Quantity.value 可缺省，
 * 采购推导跳过该行（不进采购行、不进 pending），备料单显示"适量"。
 */
export type Unit =
  | "g"
  | "kg"
  | "ml"
  | "l"
  | "pcs"
  | "pack"
  | "tbsp"
  | "tsp"
  | "pinch"
  | "to-taste";

/** 数量为 { value, unit } 结构；unit = "to-taste" 时 value 可缺省，其余单位必填 */
export interface Quantity {
  value?: number; // > 0；unit = "to-taste" 时缺省
  unit: Unit;
}

/** ISO 4217 */
export type Currency = "CNY" | "USD" | "UAH" | "EUR";

export interface Money {
  amount: number; // >= 0
  currency: Currency;
}

export type ConfidenceSource = "manual" | "video" | "llm-inference";

/**
 * AI 解析结果置信度。低于阈值（默认 0.85）的字段在 PR 审核中必须人工确认，
 * 见 skills/video-recipe-ingest/SKILL.md。
 */
export interface Confidence {
  value: number; // 0..1
  source: ConfidenceSource;
}

/** measured=师傅实称 / specified=师傅指定 / rule=按师傅规则填（ADR-0012 第 3 条） */
export type ValueSourceKind = "measured" | "specified" | "rule";

/**
 * 厨房值的出处（qty、净料率、每个多少克）。实称和指定写 by + date；
 * 按规则填的只写 ruleId，谁、哪天看 data/chef-rules.json 里那条规则。
 * 公开资料里「谁」只写师傅（chef）。和 Confidence（机器解析置信度）不是一回事。
 */
export interface ValueSource {
  kind: ValueSourceKind;
  /** kind=rule 时必填 */
  ruleId?: Id;
  /** measured / specified 时必填 */
  by?: "chef";
  /** measured / specified 时必填，ISO 日期 */
  date?: string;
}

/**
 * 统一图片对象 { src, license, author?, sourceUrl? }（execution-brief §3 v0.1；
 * CC BY-SA 裁决的落实，ADR-0006 裁决 2）。dish.image / prep.image / steps[].image /
 * ingredient.image 均用此类型。Wikidata Commons 食材图约 78% 为 CC BY-SA，必须逐图存许可。
 */
export interface ImageRef {
  /** 仓库内相对路径（如 images/tomato.jpg）或 URL */
  src: string;
  /** 许可短名，如 CC0 / CC BY 4.0 / CC BY-SA 3.0 / Public domain / own（自摄） */
  license: string;
  author?: string;
  /** 图片来源 URL（Commons 文件页等）；自摄/视频截帧（license=own）可省略 */
  sourceUrl?: string;
}

/** 兼容别名：等价于 ImageRef（对应 common.schema.json#/$defs/Image）；新代码请用 ImageRef */
export type Image = ImageRef;

export type MealType = "breakfast" | "lunch" | "dinner";

// ---------------------------------------------------------------------------
// ingredient.schema.json
// ---------------------------------------------------------------------------

/** 采购规格。缺失 = 该食材还不能算采购（readiness「能采」关卡不过）。 */
export interface PurchaseSpec {
  /** 供应商名字符串（不是实体引用），采购单按它分组（场景 F） */
  supplier: string;
  /** 单包装净含量（packUnit 计），如 5（kg）/ 180（枚/箱） */
  packSize: number; // > 0
  packUnit: Unit;
  /** 最小起订量（包装数），缺省视为 1；packs = max(minPacks, ceil(需求/packSize)) */
  minPacks?: number; // >= 1
  /** 最近一次每包价格；更新时跳过 0 与空值 */
  lastPrice?: Money;
}

/**
 * 食材/调料。一食材一文件：data/ingredients/<id>.json。
 * 字段定义以 docs/research/research-brief-v2.md §0 为准。
 */
export interface Ingredient {
  schemaVersion: "2";
  name: I18nString;
  image?: ImageRef;
  /** Wikidata QID（场景 A 种子数据来源），如 Q23501 */
  externalId?: string;
  /** 库存与采购聚合的基准单位：g（重量）/ ml（体积）/ pcs（个数） */
  baseUnit: Unit;
  /** 一个多少克（pcs→g 的唯一换算依据） */
  pcsToGram?: number; // > 0
  /**
   * 净料率 0–1 单一数字，仅对按重量/体积（g/ml）计的食材有意义；
   * pcs 食材不得设置（pcs 不套 yield；margin 则对所有食材生效，ADR-0006 2026-09-06 修正）。
   */
  yield?: number; // (0, 1]
  /**
   * 主料 / 调料（可选）。备料单噪音控制的依据：seasoning 缺 prep 不提示「无切配规格」，
   * main（或未标注）缺 prep 仍提示（readiness「能教」的文本对应）。
   */
  role?: "main" | "seasoning";
  purchase?: PurchaseSpec;
  /** 是否记现有量：仅耐放品（盐、油、干货）为 true */
  trackStock: boolean;
  /** 现有量（baseUnit 计）；仅 trackStock=true 时有意义 */
  onHand?: number; // >= 0
}

/** Honest kitchen snapshot; absent baseUnit never enters numeric procurement. */
export interface IngredientV3 {
  schemaVersion: '3';
  name: I18nString;
  image?: ImageRef;
  externalId?: string;
  baseUnit?: 'g' | 'ml' | 'pcs';
  pcsToGram?: number;
  /** 每个多少克的出处（ADR-0012 第 3 条） */
  pcsToGramSource?: ValueSource;
  yield?: number;
  /** 净料率的出处（ADR-0012 第 3 条） */
  yieldSource?: ValueSource;
  role?: 'main' | 'seasoning';
  purchase?: PurchaseSpec;
  trackStock: boolean;
  onHand?: number;
  canonicalIngredientId?: string;
  canonicalIngredientVersion?: number;
}
export type AnyIngredient = Ingredient | IngredientV3;

// ---------------------------------------------------------------------------
// techniques.schema.json（单文件词表 data/techniques.json，整体是数组）
// ---------------------------------------------------------------------------

/** cut=刀法与成形规格；heat=加热烹调法；pretreat=预处理与着衣 */
export type TechniqueKind = "cut" | "heat" | "pretreat";

/**
 * 中餐技法受控词表条目（场景 B 四层骨架的首批核心集，逐步补到约 80 项）。
 * 本词表是视频解析 skill 的输出闭集：techniqueRef 只能引用表内 id。
 */
export interface Technique {
  id: Id;
  kind: TechniqueKind;
  name: I18nString;
  image?: Image;
  note?: I18nString;
}

// ---------------------------------------------------------------------------
// dish.schema.json
// ---------------------------------------------------------------------------

/** 缺省视为 draft；只有 active 的菜参与菜单与采购推导 */
export type DishStatus = "draft" | "active" | "archived";

/** example = 设计稿/演示用示例菜：构建（build-data）时排除，不得当真实数据发布（execution-brief §7） */
export type ProvenanceSource = "manual" | "video" | "example";

/**
 * 备料时机：day-before=前一天 / morning=当天早上 / before-service=开餐前。
 * 备料单按它分组，缺省归「早上」（execution-brief §3 v0.1）。
 */
export type PrepTiming = "day-before" | "morning" | "before-service";

/** 配料在本菜中的备菜规格（备料单「能教」关卡的依据） */
export interface DishPrep {
  /** 刀工/预处理技法，必须是 data/techniques.json 中的 id（闭集） */
  techniqueRef: Id;
  /** 尺寸/规格补充，如 3mm、2cm 见方 */
  size?: string;
  /** 备料时机（可选） */
  timing?: PrepTiming;
  note?: I18nString;
  /** 该配料「被切的几秒」的截帧（视频导入时由 skill 产出） */
  image?: ImageRef;
}

/**
 * 菜品分量。必须 ingredientRef 引用 data/ingredients/ 下的食材——
 * 采购引擎 BOM 展开的前提。
 */
export interface DishComponent {
  ingredientRef: Id;
  qty: Quantity;
  prep?: DishPrep;
  /** 机器来源的用量置信度；人工录入省略（视为 1.0/manual） */
  confidence?: Confidence;
}

export interface DishStep {
  text: I18nString;
  /** 本步涉及的加热/处理技法，闭集引用 data/techniques.json */
  techniqueRef?: Id;
  image?: ImageRef;
  /** 对应视频片段（秒），便于备料/教学时回放 */
  clip?: { videoUrl: string; start: number; end: number };
}

export interface DishProvenance {
  source: ProvenanceSource;
  videoUrl?: string;
}

/**
 * 菜品。一菜一文件：data/dishes/<id>.json。
 * **允许不完整：除 name 外全部可选**——一道菜只有名字也能导入，
 * 缺什么由 readiness 关卡分级（能教/能排/能采），不拒绝。
 */
export interface Dish {
  schemaVersion?: "2";
  name: I18nString;
  /** 一句话菜品简介（可选），菜单页抽屉展示 */
  description?: I18nString;
  /** 成品图 */
  image?: ImageRef;
  /** 配方基准份数。推荐按每份记 1（ADR-0012 第 2 条）；旧资料如演示菜 50 继续有效。按 plannedServings/baseServings 缩放 */
  baseServings?: number;
  components?: DishComponent[]; // >= 1
  steps?: DishStep[]; // >= 1
  provenance?: DishProvenance;
  status?: DishStatus;
}

// ---------------------------------------------------------------------------
// menu-plan.schema.json
// ---------------------------------------------------------------------------

export interface DateRange {
  start: string; // ISO date
  end: string;
}

export interface MenuPlanMeal {
  date: string; // ISO date
  mealType: MealType;
  /** data/dishes/ 下的菜品 id（文件名） */
  dishRef: Id;
  plannedServings: number; // >= 1
  /** 供餐时段（可选），HH:MM-HH:MM，如 "12:00-14:00"；菜单页餐次 chip 展示 */
  serviceWindow?: string;
}

/** 菜单计划：日期 × 餐次 × 菜品 × 份数 + margin。采购引擎的输入。 */
export interface MenuPlan {
  schemaVersion: "2";
  name?: I18nString;
  dateRange?: DateRange;
  /**
   * 备量系数，默认 1.1：吸收固定尾料/挂壁损耗的防少买系数（ADR-0006）。
   * 作用于净需求聚合之后（净需求 ÷ yield × margin），对**所有**食材生效（含 pcs，
   * 2026-09-06 修正）；只有 yield 不作用于 pcs。
   */
  margin?: number; // > 0
  meals: MenuPlanMeal[]; // >= 1
}

// ---------------------------------------------------------------------------
// purchase-order.schema.json（引擎输出快照，无状态机）
// ---------------------------------------------------------------------------

/** trace 中一条需求来源：哪个菜、哪个餐次、多少份 */
export interface TraceMeal {
  date: string; // ISO date
  mealType: MealType;
  dishRef: Id;
  servings: number; // >= 1
}

/**
 * 单行采购量的完整推导链（ADR-0006：每行必带）。
 * 全部为引擎计算当时的数值快照，事后不随 ingredient 数据变更而变。
 */
export interface LineTrace {
  meals: TraceMeal[]; // >= 1
  /** Σ plannedServings/baseServings × qty 聚合后的净需求（baseUnit 计） */
  netNeed: Quantity;
  /** ÷ 的净料率；pcs 食材或食材无 yield 时为 null */
  yieldApplied: number | null;
  /** × 的备量系数（menu-plan.margin）；所有食材均为实际所乘值（margin 对 pcs 同样生效） */
  marginApplied: number | null;
  /** 扣减的现有量（baseUnit 计）；trackStock=false 或无 onHand 时为 null */
  onHandDeducted: Quantity | null;
  /** 净需求 ÷ yield × margin − onHand 之后、取整之前（baseUnit 计） */
  grossNeed: Quantity;
  packSize: number; // > 0
  packUnit: Unit;
  /** grossNeed ÷ packSize 的未取整值（g↔kg、ml↔l 常量换算后） */
  packsRaw: number; // > 0
  /** ceil(packsRaw) 是否被 minPacks 抬高 */
  minPacksApplied: boolean;
}

export interface PurchaseOrderLine {
  ingredientRef: Id;
  /** 实际采购总量 = packs × packSize（packUnit 计） */
  qty: Quantity;
  /** max(minPacks, ceil(扣减后需求 ÷ packSize)) */
  packs: number; // >= 1
  /** 下单时 ingredient.purchase.lastPrice 快照（可能未知而缺省） */
  unitPrice?: Money;
  /** 行金额 = packs × unitPrice（unitPrice 缺省时缺省） */
  amount?: Money;
  trace: LineTrace;
}

/**
 * 采购单：引擎输出快照。一单一文件：data/purchase-orders/<id>.json。
 * 无状态机——确认/下单/收货在线下（微信/电话）完成，不进数据模型。
 */
export interface PurchaseOrder {
  schemaVersion: "2";
  /** 供应商名字符串（分组键）；无 purchase 的食材归入「未指定供应商」单 */
  supplier: string;
  /** 来源菜单计划（data/menu-plans/ 文件名 id） */
  menuPlanRef?: Id;
  generatedAt: string; // ISO date-time
  lines: PurchaseOrderLine[]; // >= 1
  totalAmount?: Money;
  notes?: string;
}

// Explicit team-meals formats. Legacy numeric types above remain strict.
export interface MenuPlanMealV3 {
  date: string;
  mealType: MealType;
  dishRef: Id;
  plannedServings?: number;
  serviceWindow?: string;
}
export interface MenuPlanV3 {
  schemaVersion: "3";
  name?: I18nString;
  dateRange?: DateRange;
  margin?: number;
  meals: MenuPlanMealV3[];
}
export type AnyMenuPlan = MenuPlan | MenuPlanV3;

/** 提前时长单位：min=分钟 / h=小时 / d=天 */
export type LeadTimeUnit = 'min' | 'h' | 'd';
/** 要提前多久（腌、泡、卤、醒的时长，ADR-0012 第 8 条） */
export interface LeadTime {
  value: number; // > 0
  unit: LeadTimeUnit;
}
export interface DishPrepV3 {
  techniqueRef?: Id;
  size?: string;
  timing?: PrepTiming;
  leadTime?: LeadTime;
  note?: I18nString;
  image?: ImageRef;
}
export interface DishComponentV3 {
  ingredientRef: Id;
  prepCut?: RecipeCut;
  qty?: Quantity;
  /** qty 的出处；份数为 1 的菜，每个有数的 qty 都必须有（ADR-0012 第 1 条） */
  qtySource?: ValueSource;
  prep?: DishPrepV3;
  role?: 'main' | 'seasoning';
  confidence?: Confidence;
  originalAmount?: string;
  /** 原方结构化的数：只显示，不参与计算（ADR-0012 第 1 条） */
  originalQty?: Quantity;
  /** Legacy frozen records only; strip before any public projection. */
  originalText?: string;
  originalPreparation?: I18nString;
  knowledgeIngredientId?: string;
  canonicalIngredientId?: string;
  canonicalIngredientVersion?: number;
}
/** Legacy frozen evidence is accepted on read, never emitted by new materialization. */
export interface KnowledgeEvidence {
  sourceRecords: Record<string, unknown>[];
  sourceRefs: Record<string, unknown>[];
  media?: Record<string, unknown>[];
  unresolved?: string[];
}
export interface KnowledgeProvenance {
  source: 'knowledge';
  recipeId: string;
  recipeVersion: number;
  candidateId?: string;
  snapshotHash: string;
  approvalHash?: string;
  originKind?: 'favorite' | 'manual' | 'legacy';
  originalRecipeVersion?: number;
  /** Legacy read compatibility only; never expose these fields in public responses. */
  review?: { reviewer: string; note: string; approvedCandidateVersion: number };
  sourceUrl?: string;
  evidence?: KnowledgeEvidence;
  /** 旧字段，ADR-0011 后不再写入；只留给旧资料读取。 */
  sourceGapCount?: number;
  /** Publish-safe status; source media URLs and rights records remain private. */
  coverState?: 'needs-image' | 'rights-pending' | 'external-unpinned' | 'unavailable';
}
/** 视频里没说清的类别（ADR-0012 第 11 条，9 类闭集） */
export type RecipeUnknownKind = 'prep-ahead' | 'amount' | 'net-or-gross' | 'cut-size' | 'identity' | 'heat' | 'duration' | 'doneness' | 'other';
/** prep-ahead 要提前做的事：腌 / 泡 / 卤 / 醒 / 晾凉 / 别的 */
export type PrepAheadAction = 'marinate' | 'soak' | 'brine' | 'rest' | 'cool' | 'other';
/** 一处没说清：只记类别和位置（从 0 起），不记原话；两个位置都不带就是整道菜的 */
export interface RecipeUnknown {
  kind: RecipeUnknownKind;
  /** 只用于 prep-ahead，且 prep-ahead 必填 */
  action?: PrepAheadAction;
  stepIndex?: number;
  componentIndex?: number;
}
export interface DishV3 {
  schemaVersion: "3";
  name: I18nString;
  description?: I18nString;
  image?: ImageRef;
  baseServings?: number;
  components?: DishComponentV3[];
  steps?: DishStep[];
  /** 没有就省略，不写空数组 */
  unknowns?: RecipeUnknown[];
  provenance?: DishProvenance | KnowledgeProvenance;
  status?: DishStatus;
}
export type AnyDish = Dish | DishV3;

// ---------------------------------------------------------------------------
// translation-pack.schema.json（data/translations/<dishRef>.json，ADR-0013 §3）
// ---------------------------------------------------------------------------

/** 固定菜谱内一处可译文字：source 是所译中文，逐字等于固定文件里的显示文字 */
export interface TranslationPackEntry {
  path: string;
  source: string;
  en?: string;
  uk?: string;
}
/** 一道固定菜谱版本的同版只读译文包；snapshotHash 不等于该菜 provenance.snapshotHash 就整包不用 */
export interface TranslationPack {
  schemaVersion: "1";
  dishRef: string;
  snapshotHash: string;
  recipeId: string;
  recipeVersion: number;
  entries: TranslationPackEntry[];
}

// ---------------------------------------------------------------------------
// chef-rules.schema.json（单文件 data/chef-rules.json，整体是数组）
// ---------------------------------------------------------------------------

/** per-serving=每份净料用量 / yield=净料率 / pcs-to-gram=每个多少克 */
export type ChefRuleKind = 'per-serving' | 'yield' | 'pcs-to-gram';
/** 师傅规则（ADR-0012 第 3 条）。定下后不改；改规则就加新 id。 */
export interface ChefRule {
  id: Id;
  kind: ChefRuleKind;
  value: number; // > 0；yield ≤ 1
  /** 只用于 per-serving，跟标准食材的基准单位一致 */
  unit?: 'g' | 'ml' | 'pcs';
  /** 适用范围，人话 */
  scope: I18nString;
  canonicalIngredientIds?: string[];
  note?: I18nString;
  /** 公开资料里只写师傅 */
  by: 'chef';
  date: string; // ISO date
}

export interface ShoppingSelection { menuPlanRef: Id; date: string; mealType: MealType }
export interface ShoppingBasis { sourceRevision: string; selection: ShoppingSelection[] }
export type ShoppingDecision = "check" | "buy" | "available";
export interface ShoppingPrevious { basis: ShoppingBasis; decision: ShoppingDecision; bought?: boolean }
/**
 * This list's own reference quantity for one row (ADR-0013 §4), saved beside the purchase decisions.
 * Keyed by the full basis: a basis change or a split/merged row does not carry it over.
 * No quantity means the row was cleared; the revision keeps counting. The requestId names the confirm that wrote
 * it last. A retry of a confirmed request is answered from the list's referenceReceipts, and nothing is written twice.
 */
export interface ShoppingReference {
  revision: number;
  requestId: string;
  quantity?: Quantity;
}
/**
 * What one confirmed reference request carried, kept with the list rather than on its rows: its key and the
 * digest of the whole request, nothing else. A row keeps only the last request that wrote it, so a retry whose
 * answer was lost could not be answered once the row had been edited again, cleared or moved to another basis.
 * The same key repeats only what is recorded here. The rows are not kept, so the list does not grow with the
 * confirms it has seen.
 */
export interface ShoppingReferenceReceipt {
  requestId: string;
  /** SHA-256 of the request's canonical text: list, version, basis, blob, key, preview digest and rows. */
  requestDigest: string;
}
export interface ShoppingItem {
  ingredientRef: Id;
  decision: ShoppingDecision;
  bought?: boolean;
  previous?: ShoppingPrevious;
  /** List2 only: all immutable dependency files behind the stable grouping key. */
  snapshotRefs?: Id[];
  reference?: ShoppingReference;
}
export interface ShoppingList {
  shoppingListVersion: "1" | "2";
  id: Id;
  basis: ShoppingBasis;
  items: ShoppingItem[];
  /** The most recent confirmed reference requests, oldest first. Only the reference confirm writes it. */
  referenceReceipts?: ShoppingReferenceReceipt[];
}
/** 实做记录（ADR-0013 §5）：done=那一次做过；undone=撤销了之前的确认。没有记录即未确认。 */
export type CookingStatus = "done" | "undone";
/** 确认时这一格指向菜谱文件的一个固定引用：文件 id 和它的版本。旧菜没有版本，为 null。 */
export interface CookingRef {
  dishRef: Id;
  recipeVersion: number | null;
}
/** 一格一次：本地日期 + 餐次 + 菜谱稳定身份最多一条。不含菜名、凭据、来源或个人说明。 */
export interface CookingRecord {
  date: string; // ISO date，计划里的本地日期
  mealType: MealType;
  /** recipe:<recipeId>（知识库菜，跨版本不变）或 dish:<dishRef>（缺身份的旧菜）。 */
  recipeKey: string;
  /** 确认时这一餐里指向同一道菜的各个固定引用（同餐重复行、同一菜谱的几个版本），只计一次。撤销不改它。 */
  refs: CookingRef[];
  /** 确认时读到的计划提交（40 位）。撤销不改它。 */
  planRevision: string;
  status: CookingStatus;
  /** 这一格最近一次改动的时间（ISO 瞬时）。 */
  updatedAt: string;
  /** 这一格的改动序号，从 1 起，每次改动加 1。 */
  revision: number;
}
export interface CookingLog {
  cookingLogVersion: "1";
  planId: Id;
  records: CookingRecord[];
}

// prep-board.schema.json. These are per-meal instructions, never recipe or purchase quantities.
export type PrepOwner = "chef" | "helper" | "ask";
export type PrepForm = "fresh" | "dried";
export type PrepAction =
  "whole" | "wash-whole" | "peel-whole" | "slice" | "shred" | "strips" | "dice" | "chunks" | "large-chunks"
  | "peel-large" | "skin-chunks" | "segments" | "skin-segments" | "mince" | "split" | "split-deseed" | "slit" | "roll-cut"
  | "peel-slice" | "peel-dice" | "peel-shred" | "florets" | "against-grain" | "along-grain"
  | "thin-slice" | "thick-slice" | "diagonal-slice" | "fine-shred" | "coarse-shred" | "small-dice" | "small-chunks"
  | "rings" | "half-rings" | "score" | "crush" | "chop" | "paste" | "grate"
  | "butterfly" | "wedges" | "diagonal-segments" | "split-lengthwise" | "tear";
/** Absent stage means ordinary advance prep. Neither stage below is a helper task. */
export type RecipeCutStage = 'after-cooking' | 'chef-only';
export interface RecipeCut {
  action: PrepAction;
  sizeMm?: number;
  stage?: RecipeCutStage;
}
export type PrepUnit = "g" | "kg" | "pcs" | "pack";
export interface PrepQuantity extends Quantity { unit: PrepUnit; value: number }
export interface PrepTask {
  mealIndex: number;
  componentIndex: number;
  dishRef: Id;
  ingredientRef: Id;
  owner: PrepOwner;
  action?: PrepAction;
  timing?: PrepTiming;
  quantity?: PrepQuantity;
  sizeMm?: number;
  form?: PrepForm;
}
export interface PrepBinding {
  dishBlobSha: string;
  ingredientBlobSha: string;
  task: PrepTask;
}
export interface PrepBoard {
  prepVersion: "1";
  planId: Id;
  planBlobSha: string;
  rows: PrepBinding[];
}
