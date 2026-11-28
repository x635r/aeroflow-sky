/**
 * 视图状态 ↔ URL / localStorage
 * ---------------------------------------------------------------------------
 * 两个诉求：
 *   1. **可分享**：算出一条精彩的借风航线，能直接把链接发给别人。
 *      之前全站零 URLSearchParams / history.pushState，航线无法分享。
 *   2. **可留存**：刷新后不该把机型、高度、图层全丢掉。
 *      之前全站零 localStorage。
 *
 * 设计：
 *   · URL 是唯一权威来源（share 场景），localStorage 是回退（自己用）。
 *   · 只序列化「有意义的选择」，不序列化派生结果（result 一定重算）。
 *   · 图层等 UI 偏好放 localStorage，不进 URL（分享者不该覆盖被分享者的偏好）。
 */

export type PersistedView = {
  from?: string;
  to?: string;
  aircraftId?: string;
  mach?: number;
  pressureHpa?: number;
  /** 相对起报时刻的时效小时，比绝对时间更能跨 data 版本复用 */
  stepHour?: number;
};

export type PersistedPrefs = {
  layers?: Record<string, boolean>;
  showAirports?: boolean;
  introDismissed?: boolean;
};

const VIEW_KEY = 'aeroflow.view.v1';
const PREFS_KEY = 'aeroflow.prefs.v1';

/** 读 URL 查询参数（优先） */
export function readViewFromUrl(): PersistedView | null {
  if (typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  const from = q.get('from') ?? undefined;
  const to = q.get('to') ?? undefined;
  if (!from && !to) return null;

  const num = (k: string): number | undefined => {
    const v = q.get(k);
    if (v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };

  return {
    from,
    to,
    aircraftId: q.get('ac') ?? undefined,
    mach: num('mach'),
    pressureHpa: num('hpa'),
    stepHour: num('h'),
  };
}

export function readViewFromStorage(): PersistedView | null {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    return raw ? (JSON.parse(raw) as PersistedView) : null;
  } catch {
    return null;
  }
}

/** URL 参数 > localStorage > 默认 */
export function resolveInitialView(fallback: { aircraftId: string; mach: number; pressureHpa: number }) {
  const url = readViewFromUrl();
  const store = readViewFromStorage();
  const pick = <K extends keyof PersistedView>(k: K): PersistedView[K] =>
    url?.[k] !== undefined ? url[k] : store?.[k];

  return {
    from: pick('from'),
    to: pick('to'),
    aircraftId: pick('aircraftId') ?? fallback.aircraftId,
    mach: pick('mach') ?? fallback.mach,
    pressureHpa: pick('pressureHpa') ?? fallback.pressureHpa,
    stepHour: pick('stepHour'),
  };
}

export function saveViewToStorage(v: PersistedView): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(v));
  } catch {
    /* 隐私模式 / 配额满：静默降级即可，不该影响主流程 */
  }
}

/**
 * 把当前视图写进 URL。
 * 用 replaceState 而不是 pushState：拖滑块不该产生几十条历史记录。
 */
export function writeViewToUrl(v: PersistedView): void {
  if (typeof window === 'undefined') return;
  const q = new URLSearchParams();
  if (v.from) q.set('from', v.from);
  if (v.to) q.set('to', v.to);
  if (v.aircraftId) q.set('ac', v.aircraftId);
  if (v.mach !== undefined) q.set('mach', v.mach.toFixed(3));
  if (v.pressureHpa !== undefined) q.set('hpa', String(v.pressureHpa));
  if (v.stepHour !== undefined) q.set('h', String(Math.round(v.stepHour)));

  const qs = q.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  if (next === `${window.location.pathname}${window.location.search}`) return;
  window.history.replaceState(null, '', next);
}

/** 生成可分享的绝对链接（不改当前 URL） */
export function buildShareUrl(v: PersistedView): string {
  if (typeof window === 'undefined') return '';
  const q = new URLSearchParams();
  if (v.from) q.set('from', v.from);
  if (v.to) q.set('to', v.to);
  if (v.aircraftId) q.set('ac', v.aircraftId);
  if (v.mach !== undefined) q.set('mach', v.mach.toFixed(3));
  if (v.pressureHpa !== undefined) q.set('hpa', String(v.pressureHpa));
  if (v.stepHour !== undefined) q.set('h', String(Math.round(v.stepHour)));
  return `${window.location.origin}${window.location.pathname}?${q.toString()}`;
}

export function readPrefs(): PersistedPrefs | null {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as PersistedPrefs) : null;
  } catch {
    return null;
  }
}

export function savePrefs(p: PersistedPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* 同上 */
  }
}
