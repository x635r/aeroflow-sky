/**
 * 高度分带：单一事实来源
 * ---------------------------------------------------------------------------
 * 之前有**三套互不相同**的分带定义，而且注释还声称"保持一致"：
 *
 *   flightFilter.ts      5 档，边界 500 / 3000 / 7600 / 10000
 *   aircraftLayer.ts     6 档，边界 1000 / 3000 / 7000 / 10000 / 12000
 *   MapToolbar 图例      6 档，边界同 aircraftLayer 但只用于计数
 *
 * 后果：筛选面板按 7600 分带、飞机图标按 7000 上色、图例按第三套数——
 * 同一架飞机在三个地方被归进不同档，用户看到"筛选了巡航却少了 3 架"。
 *
 * 这里统一。选取原则：优先对齐真实运行阶段（地面 / 低空 / 爬升 /
 * 中高 / 巡航 / 高空），因为这是用户理解航班的自然切口。
 */

export type AltitudeBand = {
  id: string;
  /** 下界（含），米 */
  minM: number;
  /** 上界（不含），米；Infinity 表示无上界 */
  maxM: number;
  label: string;
  color: string;
};

/** 统一的 6 档。顺序即从地面到高空。 */
export const ALTITUDE_BANDS: AltitudeBand[] = [
  { id: 'ground', minM: 0, maxM: 1000, label: '地面', color: '#f05148' },
  { id: 'low', minM: 1000, maxM: 3000, label: '低空', color: '#fa9e3d' },
  { id: 'climb', minM: 3000, maxM: 7000, label: '爬升', color: '#f5d95a' },
  { id: 'mid', minM: 7000, maxM: 10000, label: '中高', color: '#73e6b8' },
  { id: 'cruise', minM: 10000, maxM: 12000, label: '巡航', color: '#6bccf5' },
  { id: 'high', minM: 12000, maxM: Infinity, label: '高空', color: '#9e9eff' },
];

/**
 * 按高度取所属档。
 *
 * NaN 的处理很关键：`NaN >= x` 与 `NaN < x` 都是 false，一路落空之后
 * 会返回 last（最高档），即"未知高度被当成正在巡航"——这与项目在
 * routeEngine.catLevelOf / geo.clamp 里建立的"NaN 不得落到危险档"
 * 原则直接矛盾。这里显式返回 null，由调用方决定怎么兜。
 */
export function altitudeBandOf(altM: number): AltitudeBand | null {
  if (!Number.isFinite(altM)) return null;
  for (const b of ALTITUDE_BANDS) {
    if (altM >= b.minM && altM < b.maxM) return b;
  }
  // 负高度（数据异常）归到地面档
  return altM < 0 ? ALTITUDE_BANDS[0] : ALTITUDE_BANDS[ALTITUDE_BANDS.length - 1];
}

/** 统计每个档的航班数，供图例/筛选面板共用 */
export function countByAltitudeBand(flights: ReadonlyArray<{ altitudeM: number }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of flights) {
    const b = altitudeBandOf(f.altitudeM);
    if (!b) continue;
    out.set(b.id, (out.get(b.id) ?? 0) + 1);
  }
  return out;
}
