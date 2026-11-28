/**
 * AFLW 风场数据加载与采样
 * ---------------------------------------------------------------------------
 * AFLW（AeroFlow Wind）是 scripts/bake_wind.py 生成的紧凑二进制：
 *
 *   magic      4B   "AFLW"
 *   hdrLen     4B   uint32 LE
 *   header     hdrLen B  UTF-8 JSON
 *   payload    float16 RGBA，步长主序：
 *              [step][level][lat asc][lon asc] → (u, v, cat, temp)
 *
 * 采样提供三线性（经度环绕、纬度夹取）+ 时间线性插值，
 * 是航线推演每帧都要调用的热点函数，所以全程用扁平数组避免对象分配。
 */

import type { Wind } from '../core/atmos';

export type GridSpec = {
  nLat: number;
  nLon: number;
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
};

export type LevelSpec = { hPa: number; fl: number };
export type StepSpec = { hour: number; validTime: string };

export type WindHeader = {
  magic: string;
  generated: string;
  source: string;
  cycle: string;
  encoding: string;
  channels: string[];
  units: Record<string, string>;
  grid: GridSpec;
  levels: LevelSpec[];
  steps: StepSpec[];
  layout: string;
  stats: Array<{
    hour: number;
    level: number;
    maxWind: number;
    meanWind: number;
    maxCat: number;
    hotFrac: number;
  }>;
  catMethod: string;
};

export type WeatherLayerFile = {
  hPa: number;
  file: string;
  bytes: number;
  /** 该层包含的时效帧数 */
  frames: number;
};

export type WindManifest = {
  version: number;
  file: string;
  bytes: number;
  /**
   * v2：按气压层切分的独立文件。
   *
   * 单文件 3.34 MB 是首屏最大成本，而首屏只需要当前层。原本想用
   * HTTP Range 只取一帧，但 Cloudflare Pages 静态资源不支持 Range
   * （实测带 Range 仍返回 200 + 全量），所以退到分层文件方案。
   */
  layers?: WeatherLayerFile[];
  header: WindHeader;
};

export type WindField = {
  header: WindHeader;
  /** RGBA 交错，长度 = steps × levels × nLat × nLon × 4 */
  data: Float32Array;
  grid: GridSpec;
  levels: number[];
  steps: number[];
  /** 每个采样点的完整数据，供 GPU 上传 */
  stridePerLevel: number;
  /** 各时效的 Unix 毫秒时间戳，加载时解析一次即可 */
  stepTimestamps: number[];
  /**
   * 尚未加载的气压层（manifest v2 分层文件）。
   * 这些层在 `data` 里当前是全 0，调用 hydrate() 才会补齐。
   */
  pendingLayers?: Array<{ hPa: number; file: string; bytes: number }>;
  /** 后台补齐剩余层；null 表示本来就没有待补层（走了完整文件路径） */
  hydrate: ((onLayer?: (hPa: number) => void) => Promise<void>) | null;
};

/** IEEE 754 half → float32 */
const halfTable = (() => {
  const t = new Float32Array(65536);
  const u32 = new Uint32Array(1);
  const f32 = new Float32Array(u32.buffer);
  for (let i = 0; i < 65536; i++) {
    const sign = (i & 0x8000) >> 15;
    const exp = (i & 0x7c00) >> 10;
    const frac = i & 0x03ff;
    let val: number;
    if (exp === 0) val = frac === 0 ? 0 : frac * Math.pow(2, -24);
    else if (exp === 0x1f) val = frac === 0 ? Infinity : NaN;
    else val = (1 + frac / 1024) * Math.pow(2, exp - 15);
    t[i] = sign ? -val : val;
  }
  void u32; void f32;
  return t;
})();

export function decodeHalf(u16: Uint16Array): Float32Array {
  const out = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) out[i] = halfTable[u16[i]];
  return out;
}


/** 下载一个 AFLW 文件并解析出 header + Float32 数据（不含层合并） */
async function fetchAflw(
  url: string,
  expectedBytes: number,
  onProgress: ((loaded: number, total: number) => void) | undefined,
  signal: AbortSignal | undefined,
): Promise<{ header: WindHeader; data: Float32Array }> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`风场数据不可用（HTTP ${res.status}）`);

  const total = expectedBytes;
  const reader = res.body?.getReader();
  let buf: Uint8Array;
  if (reader) {
    buf = new Uint8Array(total > 0 ? total : 1024);
    let off = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (off + value.byteLength > buf.byteLength) {
        const grown = new Uint8Array(Math.max(buf.byteLength * 2, off + value.byteLength));
        grown.set(buf.subarray(0, off));
        buf = grown;
      }
      buf.set(value, off);
      off += value.byteLength;
      onProgress?.(off, total);
    }
    if (off !== buf.byteLength) buf = buf.subarray(0, off);
  } else {
    const ab = await res.arrayBuffer();
    buf = new Uint8Array(ab);
    onProgress?.(buf.byteLength, total);
  }

  if (buf.byteLength < 8) throw new Error('风场数据过短，可能下载中断');
  const magic = String.fromCharCode(buf[0], buf[1], buf[2], buf[3]);
  if (magic !== 'AFLW') throw new Error(`风场数据 magic 不匹配：${magic}`);
  const hdrLen = buf[4] | (buf[5] << 8) | (buf[6] << 16) | (buf[7] << 24);
  if (hdrLen <= 0 || 8 + hdrLen > buf.byteLength) {
    throw new Error(`风场 header 长度异常：${hdrLen}（文件 ${buf.byteLength} 字节）`);
  }
  const header = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + hdrLen))) as WindHeader;

  const g = header.grid;
  const expectedFloats = g.nLat * g.nLon * 4 * header.levels.length * header.steps.length;
  const payloadStart = 8 + hdrLen;
  const actualFloats = Math.floor((buf.byteLength - payloadStart) / 2);
  if (actualFloats !== expectedFloats) {
    throw new Error(
      `风场数据长度不符：header 声明 ${expectedFloats} 个 float16，实际 ${actualFloats} 个。` +
        `文件可能被截断或 header 与 payload 不匹配。`,
    );
  }

  const u16 = new Uint16Array(buf.buffer, buf.byteOffset + payloadStart, actualFloats);
  return { header, data: decodeHalf(u16) };
}

export async function loadWindField(
  baseUrl = '/data/',
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
  /** 首屏优先加载的气压层（应与 store 的默认 pressureHpa 一致） */
  preferredHpa?: number,
): Promise<WindField> {
  const manifestRes = await fetch(`${baseUrl}wind-manifest.json`, { cache: 'no-cache', signal });
  if (!manifestRes.ok) throw new Error(`风场清单不可用（HTTP ${manifestRes.status}）`);
  const manifest = (await manifestRes.json()) as WindManifest;

  // ---- 分层加载路径（manifest v2）----
  //
  // 完整文件是 3.34 MB，而首屏只需要「当前高度层」那一份（约 1.17 MB）。
  // Cloudflare Pages 不支持 Range 请求（实测带 Range 仍返回 200 + 全量），
  // 所以烘焙阶段就把每层切成独立文件。
  //
  // 这里先只拉「第一层」——调用方 attachWind 之后会立刻用
  // `currentLevelPos` 更新风场纹理，而绝大多数首屏场景用的是默认层。
  // 其余层在后台静默补齐（见 hydrateRemainingLayers）。
  //
  // 关键：无论走哪条路径，返回的 `data` 都必须是**完整的层序布局**，
  // 否则 texelAt 的 level 索引会错位。所以先分配全量 Float32Array，
  // 再把已拿到的层填进去，未拿到的层暂时留 0（会被后台请求覆盖）。
  const g0 = manifest.header.grid;
  const nLevels = manifest.header.levels.length;
  const nSteps = manifest.header.steps.length;
  const stridePerLevel = g0.nLat * g0.nLon * 4;
  const fullLen = stridePerLevel * nLevels * nSteps;

  const layers = manifest.layers;
  if (layers && layers.length === nLevels) {
    // 首屏必须加载**默认使用的那一层**（250 hPa，见 store 的 pressureHpa 初值）。
    // 早前这里取「气压最低」= 200 hPa，结果默认视图读的是 250 hPa 那层——
    // 而它当时还是全 0，于是每条航段都被判「风 > 真空速」不可行，
    // 界面上会显示 2285 小时（= 用 1 m/s 的占位地速飞完全程）。
    // 首选层由调用方通过 preferredHpa 指定，未指定时退回 250。
    const wantHpa = preferredHpa ?? 250;
    const first =
      layers.find((l) => l.hPa === wantHpa) ??
      layers.reduce((a, b) => (Math.abs(b.hPa - wantHpa) < Math.abs(a.hPa - wantHpa) ? b : a));

    const got = await fetchAflw(
      `${baseUrl}${first.file}`,
      first.bytes,
      onProgress,
      signal,
    );

    // 分层文件的布局是 [step][lat][lon]，层内连续；
    // 全量布局是 [step][level][lat][lon]。按 step 逐段 scatter。
    const data = new Float32Array(fullLen);
    const li = manifest.header.levels.findIndex((l) => l.hPa === first.hPa);
    if (li < 0) throw new Error(`分层文件 ${first.file} 的气压层不在清单内`);

    const perStep = stridePerLevel;
    for (let st = 0; st < nSteps; st++) {
      const srcOff = st * perStep;
      const dstOff = (st * nLevels + li) * perStep;
      data.set(got.data.subarray(srcOff, srcOff + perStep), dstOff);
    }

    const field: WindField = {
      header: manifest.header,
      data,
      grid: g0,
      levels: manifest.header.levels.map((l) => l.hPa),
      steps: manifest.header.steps.map((h) => h.hour),
      stridePerLevel,
      stepTimestamps: manifest.header.steps.map((h) => Date.parse(h.validTime)),
      // 后台补齐的句柄，供 attachWind 后触发
      pendingLayers: layers.filter((l) => l.hPa !== first.hPa).map((l) => ({
        hPa: l.hPa,
        file: l.file,
        bytes: l.bytes,
      })),
      hydrate: null,
    };

    // 后台补齐其余层。失败不致命：用户只要不切到那层就感知不到。
    // 可重入：并发调用会跳过已被别人拉走的层（pendingLayers 会被清空）。
    let hydrating: Promise<void> | null = null;
    field.hydrate = async (onLayer?: (hPa: number) => void) => {
      if (hydrating) return hydrating;
      hydrating = (async () => {
      for (const p of field.pendingLayers ?? []) {
        try {
          const r = await fetchAflw(`${baseUrl}${p.file}`, p.bytes, undefined, undefined);
          const idx = manifest.header.levels.findIndex((l) => l.hPa === p.hPa);
          if (idx < 0) continue;
          for (let st = 0; st < nSteps; st++) {
            const srcOff = st * perStep;
            const dstOff = (st * nLevels + idx) * perStep;
            field.data.set(r.data.subarray(srcOff, srcOff + perStep), dstOff);
          }
          onLayer?.(p.hPa);
        } catch {
          // 单层失败就跳过，保留 0 值；UI 会显示该层无数据
        }
      }
      field.pendingLayers = [];
      })();
      try {
        await hydrating;
      } finally {
        hydrating = null;
      }
    };

    return field;
  }

  // ---- 完整文件路径（v1 清单 / 本地开发 / 分层缺失时的兜底）----
  const got = await fetchAflw(`${baseUrl}${manifest.file}`, manifest.bytes, onProgress, signal);
  const header = got.header;

  return {
    header,
    data: got.data,
    grid: header.grid,
    levels: header.levels.map((l) => l.hPa),
    steps: header.steps.map((h) => h.hour),
    stridePerLevel: header.grid.nLat * header.grid.nLon * 4,
    stepTimestamps: header.steps.map((h) => Date.parse(h.validTime)),
    pendingLayers: [],
    hydrate: null,
  };
}

/** 在某一层上按行列取 RGBA */
export function texelAt(field: WindField, stepIdx: number, levelIdx: number, iLat: number, iLon: number, out: Float32Array): void {
  const g = field.grid;
  const base =
    ((stepIdx * field.levels.length + levelIdx) * g.nLat + iLat) * g.nLon * 4 + iLon * 4;
  out[0] = field.data[base];
  out[1] = field.data[base + 1];
  out[2] = field.data[base + 2];
  out[3] = field.data[base + 3];
}

export type SampleOptions = {
  /** 气压层索引（可为小数，线性插值） */
  levelPos: number;
  /** 时间位置（预报步索引，可为小数） */
  stepPos: number;
};

export type WindSample = Wind & {
  /** 0..1 晴空湍流指数 */
  cat: number;
  /** 静温 K */
  tempK: number;
  /** 风速 m/s */
  speed: number;
  /** 风向（度，气象约定：风的来向） */
  direction: number;
};

const scratchA = new Float32Array(4);
const scratchB = new Float32Array(4);

/**
 * 双线性 + 层间 + 时间线性插值。这是一个热路径，不分配对象。
 */
export function sampleWind(
  field: WindField,
  lat: number,
  lon: number,
  opts: SampleOptions,
  out: WindSample = { u: 0, v: 0, cat: 0, tempK: 216, speed: 0, direction: 0 },
): WindSample {
  // NaN 进不来：`((x0 % nL) + nL) % nL` 对 NaN 得 NaN，
  // 之后 data[NaN] 是 undefined，会静默污染整条航线（地速、时长、湍流全变 NaN）。
  // 这里直接拒绝，让问题尽早暴露而不是传播成"看起来正常"的数字。
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error(`sampleWind 收到非有限坐标: lat=${lat} lon=${lon}`);
  }

  const g = field.grid;
  const dLat = (g.latMax - g.latMin) / (g.nLat - 1);
  const dLon = (g.lonMax - g.lonMin) / (g.nLon - 1);

  // 经度归一到 [lonMin, lonMin+360)
  let lo = (lon - g.lonMin) % 360;
  if (lo < 0) lo += 360;
  let x = lo / dLon;
  let y = (lat - g.latMin) / dLat;

  const nLonWrap = g.nLon - 1; // 末列 = 首列（360°）
  let x0 = Math.floor(x);
  const fx = x - x0;
  x0 = ((x0 % nLonWrap) + nLonWrap) % nLonWrap;
  const x1 = (x0 + 1) % nLonWrap;

  y = Math.max(0, Math.min(g.nLat - 1, y));
  let y0 = Math.floor(y);
  if (y0 > g.nLat - 2) y0 = g.nLat - 2;
  const fy = y - y0;
  const y1 = y0 + 1;

  const nLevels = field.levels.length;
  const nSteps = field.steps.length;
  const lp = Math.max(0, Math.min(nLevels - 1, opts.levelPos));
  const l0 = Math.floor(lp);
  const l1 = Math.min(nLevels - 1, l0 + 1);
  const fl = lp - l0;

  const sp = Math.max(0, Math.min(nSteps - 1, opts.stepPos));
  const s0 = Math.floor(sp);
  const s1 = Math.min(nSteps - 1, s0 + 1);
  const fs = sp - s0;

  let u = 0, v = 0, cat = 0, temp = 0;

  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy, w11 = fx * fy;

  // 用标量而不是数组：sampleWind 是航路推演的热路径
  // （单次 DP 约 1.1 万次调用），每次分配 4 个数组纯属浪费。
  const ws0 = 1 - fs;
  const ws1 = fs;
  const wl0 = 1 - fl;
  const wl1 = fl;

  for (let a = 0; a < 2; a++) {
    const ws = a === 0 ? ws0 : ws1;
    if (ws <= 0.0001) continue;
    for (let b = 0; b < 2; b++) {
      const wl = b === 0 ? wl0 : wl1;
      if (wl <= 0.0001) continue;
      const w = ws * wl;
      const s = a === 0 ? s0 : s1;
      const l = b === 0 ? l0 : l1;

      texelAt(field, s, l, y0, x0, scratchA);
      texelAt(field, s, l, y0, x1, scratchB);
      let uu = scratchA[0] * w00 + scratchB[0] * w10;
      let vv = scratchA[1] * w00 + scratchB[1] * w10;
      let cc = scratchA[2] * w00 + scratchB[2] * w10;
      let tt = scratchA[3] * w00 + scratchB[3] * w10;

      texelAt(field, s, l, y1, x0, scratchA);
      texelAt(field, s, l, y1, x1, scratchB);
      uu += scratchA[0] * w01 + scratchB[0] * w11;
      vv += scratchA[1] * w01 + scratchB[1] * w11;
      cc += scratchA[2] * w01 + scratchB[2] * w11;
      tt += scratchA[3] * w01 + scratchB[3] * w11;

      u += uu * w;
      v += vv * w;
      cat += cc * w;
      temp += tt * w;
    }
  }

  out.u = u;
  out.v = v;
  // Float16 里存在 NaN 编码；NaN 比较恒为 false，Math.min/max 挡不住它。
  out.cat = Number.isFinite(cat) ? Math.max(0, Math.min(1, cat)) : 0;
  out.tempK = temp;
  out.speed = Math.hypot(u, v);
  out.direction = (Math.atan2(-u, -v) * 180) / Math.PI;
  if (out.direction < 0) out.direction += 360;
  return out;
}

/** 找出场中最大风速，供色标自适应 */
export function fieldMaxWind(field: WindField, stepIdx: number, levelIdx: number): number {
  const g = field.grid;
  let max = 0;
  const base = (stepIdx * field.levels.length + levelIdx) * g.nLat * g.nLon * 4;
  const n = g.nLat * g.nLon * 4;
  for (let i = 0; i < n; i += 4) {
    const s = Math.hypot(field.data[base + i], field.data[base + i + 1]);
    if (s > max) max = s;
  }
  return max;
}

/** 把某步某层取出成 RGBA 交错数组（供 GPU 上传），可顺带归一化 */
export function extractLevelRGBA(
  field: WindField,
  stepIdx: number,
  levelIdx: number,
): Float32Array {
  const g = field.grid;
  const n = g.nLat * g.nLon * 4;
  const base = (stepIdx * field.levels.length + levelIdx) * n;
  return field.data.subarray(base, base + n);
}

/**
 * 气压 → 层索引（可为小数）。层序按气压降序排列（200 → 250 → 300 hPa），
 * 也就是从高空到低空；气压值越大高度越低。
 */
export function pressureToLevelPos(field: WindField, hPa: number): number {
  const lv = field.levels;
  if (!lv.length) return 0;
  if (hPa <= lv[0]) return 0; // 高于最高层，夹取
  if (hPa >= lv[lv.length - 1]) return lv.length - 1; // 低于最低层，夹取
  for (let i = 0; i < lv.length - 1; i++) {
    const a = lv[i];
    const b = lv[i + 1];
    if (hPa >= Math.min(a, b) && hPa <= Math.max(a, b)) {
      const t = (hPa - a) / (b - a); // a → b 的线性插值参数
      return i + t;
    }
  }
  return 0;
}

/** 时间（Unix 毫秒）→ 步索引（可为小数） */
export function timeToStepPos(field: WindField, timeMs: number): number {
  // 用加载时预解析好的时间戳：这个函数在 UI 的依赖链里每次渲染都会调用，
  // 早期版本每次都重新 Date.parse 整张表并分配新数组。
  const times = field.stepTimestamps;
  if (!times.length) return 0;
  if (timeMs <= times[0]) return 0;
  if (timeMs >= times[times.length - 1]) return times.length - 1;
  for (let i = 0; i < times.length - 1; i++) {
    if (timeMs >= times[i] && timeMs <= times[i + 1]) {
      const span = times[i + 1] - times[i] || 1;
      return i + (timeMs - times[i]) / span;
    }
  }
  return 0;
}

export function stepTimes(field: WindField): number[] {
  return field.stepTimestamps;
}
