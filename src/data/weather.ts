/**
 * 机场实时天气：METAR / TAF
 * ---------------------------------------------------------------------------
 * 数据源：aviationweather.gov 的公开 API（NOAA/NWS，免密钥）。
 *   https://aviationweather.gov/api/data/metar?ids=KJFK&format=json
 *   https://aviationweather.gov/api/data/taf?ids=KJFK&format=json
 *
 * 为什么要它：这是本项目相对 FR24 最自然的差异化能力 —— 站点主体就是
 * 「真实气象 → 航班性能」，而 METAR 里的风向/风速/温度/气压恰好是
 * 风三角与 ISA 计算的**实测输入**，可以和 GFS 预报场直接对照。
 *
 * 上游没有 CORS 头，所以必须经 Pages Function 代理。缓存策略：
 * METAR 每小时更新一次（实际每小时 50 分左右发布），缓存 10 分钟；
 * TAF 每 6 小时，缓存 1 小时。
 */

export type Metar = {
  icaoId: string;
  /** 观测时间（Unix 秒） */
  obsTime: number;
  /** 报文里的原始时间字符串 */
  reportTime: string;
  /** 温度 °C */
  temp: number | null;
  /** 露点 °C */
  dewp: number | null;
  /** 风向（度，气象约定：风的来向）；VRB 时为 null */
  wdir: number | null;
  /** 风速 kt */
  wspd: number | null;
  /** 阵风 kt */
  wgst: number | null;
  /** 能见度（字符串，可能是 "10+" 或 "1/2"） */
  visib: string | null;
  /** 修正海压 hPa */
  altim: number | null;
  /** 天气现象（-RA / TSRA / BR …） */
  wxString: string | null;
  /** 原始报文 */
  rawOb: string;
  /** 是否有 SPECI（特殊观测） */
  metarType?: string;
};

export type Taf = {
  icaoId: string;
  issueTime: string;
  validTimeFrom: number;
  validTimeTo: number;
  rawTAF: string;
};

export type AirportWeather = {
  icao: string;
  metar: Metar | null;
  taf: Taf | null;
  /** 拉取时刻（本地） */
  fetchedAt: number;
  /** 失败原因（部分成功时也可能有） */
  error?: string;
};

type RawMetar = {
  icaoId?: string;
  obsTime?: number;
  reportTime?: string;
  temp?: number;
  dewp?: number;
  wdir?: number | string;
  wspd?: number;
  wgst?: number;
  visib?: string | number;
  altim?: number;
  wxString?: string;
  rawOb?: string;
  metarType?: string;
};

type RawTaf = {
  icaoId?: string;
  issueTime?: string;
  validTimeFrom?: number;
  validTimeTo?: number;
  rawTAF?: string;
};

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function normalizeMetar(m: RawMetar): Metar | null {
  if (!m.icaoId || !m.rawOb) return null;
  // wdir 可能是数字，也可能是字符串 "VRB"
  const wdir = typeof m.wdir === 'number' && Number.isFinite(m.wdir) ? m.wdir : null;
  const visib =
    typeof m.visib === 'string' ? m.visib : typeof m.visib === 'number' ? String(m.visib) : null;
  return {
    icaoId: m.icaoId,
    obsTime: num(m.obsTime) ?? 0,
    reportTime: m.reportTime ?? '',
    temp: num(m.temp),
    dewp: num(m.dewp),
    wdir,
    wspd: num(m.wspd),
    wgst: num(m.wgst),
    visib,
    altim: num(m.altim),
    wxString: m.wxString ?? null,
    rawOb: m.rawOb,
    metarType: m.metarType,
  };
}

function normalizeTaf(t: RawTaf): Taf | null {
  if (!t.icaoId || !t.rawTAF) return null;
  return {
    icaoId: t.icaoId,
    issueTime: t.issueTime ?? '',
    validTimeFrom: num(t.validTimeFrom) ?? 0,
    validTimeTo: num(t.validTimeTo) ?? 0,
    rawTAF: t.rawTAF,
  };
}

/**
 * 客户端短期缓存：同一机场 10 分钟内不重复请求。
 *
 * 目的是主动克制对上游的调用量。用户在同一次会话里反复点开/关闭
 * 同一座机场是很常见的，每次都打两个请求既没必要也不礼貌。
 */
const CLIENT_TTL_MS = 10 * 60 * 1000;
const clientCache = new Map<string, { at: number; data: AirportWeather }>();

/**
 * 拉取一座机场的 METAR + TAF（单机场，按需）。
 * 两个上游请求并行；任一失败不影响另一个。
 */
export async function fetchAirportWeather(
  icao: string,
  signal?: AbortSignal,
): Promise<AirportWeather> {
  const key = icao.toUpperCase();
  const hit = clientCache.get(key);
  if (hit && Date.now() - hit.at < CLIENT_TTL_MS) {
    return hit.data;
  }

  const base = '/api/weather';
  const q = `ids=${encodeURIComponent(icao)}`;
  const errors: string[] = [];

  const [metarRes, tafRes] = await Promise.allSettled([
    fetch(`${base}?kind=metar&${q}`, { signal, headers: { accept: 'application/json' } }),
    fetch(`${base}?kind=taf&${q}`, { signal, headers: { accept: 'application/json' } }),
  ]);

  let metar: Metar | null = null;
  let taf: Taf | null = null;

  if (metarRes.status === 'fulfilled' && metarRes.value.ok) {
    try {
      const arr = (await metarRes.value.json()) as RawMetar[];
      metar = arr.length ? normalizeMetar(arr[0]) : null;
      if (!metar) errors.push('METAR 无数据');
    } catch {
      errors.push('METAR 解析失败');
    }
  } else if (metarRes.status === 'fulfilled') {
    errors.push(`METAR HTTP ${metarRes.value.status}`);
  } else {
    errors.push('METAR 请求失败');
  }

  if (tafRes.status === 'fulfilled' && tafRes.value.ok) {
    try {
      const arr = (await tafRes.value.json()) as RawTaf[];
      taf = arr.length ? normalizeTaf(arr[0]) : null;
      if (!taf) errors.push('TAF 无数据');
    } catch {
      errors.push('TAF 解析失败');
    }
  } else if (tafRes.status === 'fulfilled') {
    errors.push(`TAF HTTP ${tafRes.value.status}`);
  } else {
    errors.push('TAF 请求失败');
  }

  const result: AirportWeather = {
    icao,
    metar,
    taf,
    fetchedAt: Date.now(),
    error: errors.length ? errors.join('；') : undefined,
  };

  // 只在确实拿到数据时缓存，避免把一次失败钉住 10 分钟
  if (metar || taf) {
    clientCache.set(key, { at: Date.now(), data: result });
    // 简单的容量上限，防止长时间会话里无限增长
    if (clientCache.size > 40) {
      const oldest = [...clientCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) clientCache.delete(oldest[0]);
    }
  }
  return result;
}

/** kt → m/s */
export function ktToMs(kt: number): number {
  return kt * 0.514444;
}

/** 把 METAR 的风向风速转成 (u, v)，与项目坐标约定一致（u 东向，v 北向） */
export function metarWindUV(metar: Metar): { u: number; v: number } | null {
  if (metar.wspd == null || metar.wdir == null) return null;
  const speed = ktToMs(metar.wspd);
  // 气象风向是「来向」：270° 表示风从西吹向东，所以 u = -speed*cos(dir)
  const rad = (metar.wdir * Math.PI) / 180;
  return { u: -speed * Math.sin(rad), v: -speed * Math.cos(rad) };
}

/** 飞行类别（VFR / MVFR / IFR / LIFR），按能见度与云底判定 */
export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR' | 'unknown';

export function flightCategory(rawOb: string): FlightCategory {
  // 从原始报文里找云层：FEW/SCT/BKN/OVC 后跟三位数（百英尺）
  const cloud = /(FEW|SCT|BKN|OVC)(\d{3})/.exec(rawOb);
  const ceilingFt = cloud ? Number(cloud[2]) * 100 : Infinity;

  // 能见度：优先 statute miles 数字，其次分数
  let visSm = Infinity;
  const visInt = /\s(\d{1,2})SM\s/.exec(rawOb);
  const visFrac = /\s(\d)\/(\d)SM\s/.exec(rawOb);
  const visP6 = /\sP6SM\s/.test(rawOb);
  if (visP6) visSm = 10;
  else if (visInt) visSm = Number(visInt[1]);
  else if (visFrac) visSm = Number(visFrac[1]) / Number(visFrac[2]);
  else if (/\s10SM\s/.test(rawOb)) visSm = 10;

  if (visSm < 1 || ceilingFt < 500) return 'LIFR';
  if (visSm < 3 || ceilingFt < 1000) return 'IFR';
  if (visSm <= 5 || ceilingFt <= 3000) return 'MVFR';
  if (Number.isFinite(visSm) || Number.isFinite(ceilingFt)) return 'VFR';
  return 'unknown';
}

export const CATEGORY_COLOR: Record<FlightCategory, string> = {
  VFR: '#5ee7c4',
  MVFR: '#6bccf5',
  IFR: '#f5d95a',
  LIFR: '#ff9f6b',
  unknown: '#6b8398',
};
