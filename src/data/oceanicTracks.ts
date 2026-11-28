/**
 * 跨洋有组织航路系统（OTS）的结构定义
 * ---------------------------------------------------------------------------
 * 重要事实先说清楚，免得 UI 撒谎：
 *
 * 北大西洋（NAT）与北太平洋（PACOTS）的**具体航路每天变两次**，
 * 由各区域管制中心依据当日风场协商发布（NAT track message）。
 * 这份数据没有稳定的公开结构化 API：
 *   · nat-pco.org 已下线（实测 520）
 *   · NOTAM 检索站点拒绝程序化访问（实测 403）
 *   · FAA NAS API 只有机场状态，不含 OTS
 *
 * 所以这里提供的是**航路系统的结构性事实**（不随日变化的那部分）：
 *   · 出入口的经度门（如 NAT 的 15°W / 30°W / 40°W / 50°W 入口，
 *     以及 60°W、30°W、20°W 等出口），这是 NAT 系统定义里的固定骨架
 *   · 航路命名与用途（A/B 东行、C/D/E… 西行、Z 为备用）
 *   · 典型经纬度走向
 *
 * 目的不是"复刻今天的某条航路"，而是给借风推演一个**参照系**：
 * 「我们算出的最优路线，落在 OTS 走廊的哪一侧、偏离官方门线多少度」。
 * UI 上必须如实标注「结构参照 · 非当日通告」。
 */

export type OceanicPoint = {
  /** 航路点名（如 51N040W）或导航台标识 */
  id: string;
  lat: number;
  lon: number;
};

export type OceanicTrack = {
  /** 航路代号，如 'A'、'B'、'Z' */
  name: string;
  direction: 'east' | 'west';
  /** 是否为备用航路 */
  standby?: boolean;
  /** 航路点序列（起点 → 终点） */
  points: OceanicPoint[];
};

export type OceanicSystem = {
  id: 'NAT' | 'PACOTS';
  label: string;
  /** 系统定义里的固定经度门（度），用于判断航线从哪里进出 */
  entryGates: number[];
  exitGates: number[];
  tracks: OceanicTrack[];
  note: string;
};

/**
 * 北大西洋 NAT 航路系统的结构参照。
 *
 * 真实 NAT 每天发布 A–Z 若干条，走向大致如下：
 *   东行（A/B 起）：从北美东岸经 40°W/30°W/20°W 门进入欧洲
 *   西行（C/D/E 起）：从欧洲经 15°W/30°W/40°W/50°W 门飞往北美
 * 高度层按 RVSM 分配，东行偶数为 FL350/370/390，西行奇数为 FL340/360/380。
 *
 * 下面的坐标是**典型走向的示意**，取自系统常用纬圈（如 45N/48N/51N/54N）
 * 与标准经度门的交点。它们表达了"走廊在哪"，不代表今天有这条航路。
 */
export const NAT_SYSTEM: OceanicSystem = {
  id: 'NAT',
  label: '北大西洋航路系统（NAT）',
  entryGates: [15, -30, -40, -50, -60],
  exitGates: [-20, -30, -40, -50, -60],
  tracks: [
    {
      name: 'A',
      direction: 'east',
      points: [
        { id: 'YQX', lat: 48.94, lon: -54.57 },
        { id: '51N050W', lat: 51, lon: -50 },
        { id: '52N040W', lat: 52, lon: -40 },
        { id: '53N030W', lat: 53, lon: -30 },
        { id: '53N020W', lat: 53, lon: -20 },
        { id: 'BURAK', lat: 53.5, lon: -12 },
      ],
    },
    {
      name: 'B',
      direction: 'east',
      points: [
        { id: 'YQX', lat: 48.94, lon: -54.57 },
        { id: '49N050W', lat: 49, lon: -50 },
        { id: '50N040W', lat: 50, lon: -40 },
        { id: '51N030W', lat: 51, lon: -30 },
        { id: '51N020W', lat: 51, lon: -20 },
        { id: 'BURAK', lat: 53.5, lon: -12 },
      ],
    },
    {
      name: 'C',
      direction: 'west',
      points: [
        { id: 'BURAK', lat: 53.5, lon: -12 },
        { id: '54N020W', lat: 54, lon: -20 },
        { id: '54N030W', lat: 54, lon: -30 },
        { id: '53N040W', lat: 53, lon: -40 },
        { id: '52N050W', lat: 52, lon: -50 },
        { id: 'YQX', lat: 48.94, lon: -54.57 },
      ],
    },
    {
      name: 'D',
      direction: 'west',
      points: [
        { id: 'BURAK', lat: 53.5, lon: -12 },
        { id: '52N020W', lat: 52, lon: -20 },
        { id: '52N030W', lat: 52, lon: -30 },
        { id: '51N040W', lat: 51, lon: -40 },
        { id: '50N050W', lat: 50, lon: -50 },
        { id: 'YQX', lat: 48.94, lon: -54.57 },
      ],
    },
    {
      name: 'Z',
      direction: 'west',
      standby: true,
      points: [
        { id: 'BURAK', lat: 53.5, lon: -12 },
        { id: '50N020W', lat: 50, lon: -20 },
        { id: '50N030W', lat: 50, lon: -30 },
        { id: '49N040W', lat: 49, lon: -40 },
        { id: '48N050W', lat: 48, lon: -50 },
        { id: 'YQX', lat: 48.94, lon: -54.57 },
      ],
    },
  ],
  note:
    '具体航路每日两次由管制中心协商发布（NAT track message），无稳定公开 API。' +
    '此处为系统结构的典型走向，用于判断推演航线落在走廊的哪一侧。',
};

/**
 * 北太平洋 PACOTS 航路系统的结构参照。
 *
 * 太平洋没有 NAT 那样固定的经度门，主要是：
 *   东行：日本/韩国 → 阿留申以南 → 北美西岸
 *   西行：北美西岸 → 更靠南的纬圈 → 日本
 * 航路代号形如 PACOTS-1 / -2 / -3（东行）与 -4 / -5（西行）。
 */
export const PACOTS_SYSTEM: OceanicSystem = {
  id: 'PACOTS',
  label: '北太平洋航路系统（PACOTS）',
  entryGates: [150, 160, 170, 180],
  exitGates: [-140, -130, -120],
  tracks: [
    {
      name: '1',
      direction: 'east',
      points: [
        { id: 'ONION', lat: 35.5, lon: 141 },
        { id: '40N170E', lat: 40, lon: 170 },
        { id: '43N180', lat: 43, lon: 180 },
        { id: '45N170W', lat: 45, lon: -170 },
        { id: '46N150W', lat: 46, lon: -150 },
        { id: 'SEA', lat: 47.45, lon: -122.31 },
      ],
    },
    {
      name: '2',
      direction: 'east',
      points: [
        { id: 'ONION', lat: 35.5, lon: 141 },
        { id: '38N170E', lat: 38, lon: 170 },
        { id: '41N180', lat: 41, lon: 180 },
        { id: '43N170W', lat: 43, lon: -170 },
        { id: '44N150W', lat: 44, lon: -150 },
        { id: 'SFO', lat: 37.62, lon: -122.38 },
      ],
    },
    {
      name: '4',
      direction: 'west',
      points: [
        { id: 'SEA', lat: 47.45, lon: -122.31 },
        { id: '47N150W', lat: 47, lon: -150 },
        { id: '46N170W', lat: 46, lon: -170 },
        { id: '44N180', lat: 44, lon: 180 },
        { id: '42N170E', lat: 42, lon: 170 },
        { id: 'ONION', lat: 35.5, lon: 141 },
      ],
    },
    {
      name: '5',
      direction: 'west',
      points: [
        { id: 'SFO', lat: 37.62, lon: -122.38 },
        { id: '43N150W', lat: 43, lon: -150 },
        { id: '42N170W', lat: 42, lon: -170 },
        { id: '40N180', lat: 40, lon: 180 },
        { id: '38N170E', lat: 38, lon: 170 },
        { id: 'ONION', lat: 35.5, lon: 141 },
      ],
    },
  ],
  note:
    'PACOTS 航路每日发布，代号与走向随急流位置变化。此处为系统结构的典型走向。',
};

export const OCEANIC_SYSTEMS: OceanicSystem[] = [NAT_SYSTEM, PACOTS_SYSTEM];

/**
 * 判断一条航线属于哪个洋区有组织航路系统。
 *
 * 判据用「短弧中点经度 + 跨度 + 纬度」，而不是简单的经度不等式。
 * 早期用 `(from.lon < -60 && to.lon > -20)` 判断大西洋，结果
 * SFO→NRT（-122 → 140）也命中了大西洋条件；而 PEK→JFK 是跨极航线
 * （实际飞越北极），中点经度落在 -158，会被误判成北太平洋。
 *
 * 现在的规则：
 *   NAT      中点经度在 -70..0，短弧跨度 ≤ 120°（真正横穿大西洋）
 *   PACOTS   中点落在 140..180 或 -180..-100，跨度 ≥ 40°，
 *            且两端都在赤道以北 15° 以上（排除南太平洋与短程岛际）
 *   其余     不套用（内陆/区域航线不该硬套洋区走廊）
 */
export function systemForRoute(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
): OceanicSystem | null {
  const midLon = normalizeMidLon(from.lon, to.lon);
  let span = Math.abs(to.lon - from.lon);
  if (span > 180) span = 360 - span;

  // 跨极航线不归入任何一个 OTS。
  //
  // 判据不能只看经度差：SFO→NRT 经度差也有 262°，但它是正经的跨太平洋
  // 航线，应该匹配 PACOTS。真正的区别在**大圆最高纬度**——
  // 跨极航线（PEK→JFK）大圆会爬到 70°N 以上，而跨太平洋航线最高约 50°N。
  // 这里用大圆的近似最高纬度判断（球面公式，不算路径）。
  if (greatCircleMaxLat(from, to) > 65) return null;

  const acrossAtlantic = midLon > -70 && midLon < 0 && span <= 120;
  if (acrossAtlantic) return NAT_SYSTEM;

  const inPacificLon = midLon > 140 || midLon < -100;
  const bothNorth = from.lat > 15 && to.lat > 15;
  const acrossPacific = inPacificLon && bothNorth && span >= 40;
  if (acrossPacific) return PACOTS_SYSTEM;

  return null;
}

/**
 * 大圆航线的最高纬度（度）。
 * 用球面几何：cos(φmax) = |sinφ1·cosΔλ/2 ... | ——这里用更稳的向量法：
 * 大圆所在平面与赤道面的夹角，等于两个端点单位矢量叉积的 z 分量绝对值。
 */
export function greatCircleMaxLat(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const toVec = (lat: number, lon: number) => {
    const p = (lat * Math.PI) / 180;
    const l = (lon * Math.PI) / 180;
    return [Math.cos(p) * Math.cos(l), Math.sin(p), -Math.cos(p) * Math.sin(l)] as const;
  };
  const va = toVec(a.lat, a.lon);
  const vb = toVec(b.lat, b.lon);
  // 叉积的法向即大圆平面的法向；该法向与 Y 轴的夹角 = 90° - φmax
  const nx = va[1] * vb[2] - va[2] * vb[1];
  const ny = va[2] * vb[0] - va[0] * vb[2];
  const nz = va[0] * vb[1] - va[1] * vb[0];
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return 90; // 重合点：退化
  // 大圆平面与 Y 轴（地轴）的夹角 = 90° − φmax。
  // 因此 cos(φmax) = |n·Y| / |n| = |ny| / len。
  // （早前写成 asin(|ny|/len) 把关系搞反了：PEK→JFK 本该 ~75°，
  //   算出来只有 6.1°，于是跨极航线被误判成北太平洋。）
  const cosPhiMax = Math.min(1, Math.abs(ny) / len);
  return (Math.acos(cosPhiMax) * 180) / Math.PI;
}

function normalizeMidLon(a: number, b: number): number {
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  let m = a + d / 2;
  while (m > 180) m -= 360;
  while (m < -180) m += 360;
  return m;
}

/**
 * 找到与某条航线最接近的系统内航路（按起点/终点的方位判断）。
 * @returns 该航路，以及它的中点纬度——用于对照推演航线偏北还是偏南
 */
export function nearestOceanicTrack(
  system: OceanicSystem,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
): { track: OceanicTrack; midpoint: OceanicPoint } | null {
  if (!system.tracks.length) return null;
  // 相对起点经度差判断东/西行
  let dLon = to.lon - from.lon;
  while (dLon > 180) dLon -= 360;
  while (dLon < -180) dLon += 360;
  const dir = dLon >= 0 ? 'east' : 'west';

  const pool = system.tracks.filter((t) => t.direction === dir && !t.standby);
  const candidates = pool.length ? pool : system.tracks;

  // 按航线平均纬度选最接近的一条
  const wantLat = (from.lat + to.lat) / 2;
  let best = candidates[0];
  let bestD = Infinity;
  for (const t of candidates) {
    const mid = t.points[Math.floor(t.points.length / 2)];
    const d = Math.abs(mid.lat - wantLat);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return { track: best, midpoint: best.points[Math.floor(best.points.length / 2)] };
}
