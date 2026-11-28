import type { Comparison } from '../../sim/routeEngine';
import { formatHm, msToKmh } from '../../core/atmos';
import { WIND_RAMP, sampleRamp, toCss } from '../../render/palette';
import { CAT_FRACTION_WARN, CAT_FRACTION_BAD } from '../../sim/routeEngine';
import { useStore } from '../../state/store';
import { systemForRoute, nearestOceanicTrack } from '../../data/oceanicTracks';

type Props = {
  result: Comparison | null;
  fromCode: string;
  toCode: string;
};

/**
 * 判断正向（from→to）是东行还是西行。
 *
 * 注意：这只描述**几何走向**，不等于顺风/逆风。
 * 早前把这个值直接当成"顺风方向"，是错误的：
 * 实测 SIN↔LHR 在 200/250/300 hPa 三个层上都是「正向（西行）更快」，
 * 也就是说西行才是顺风方向。按经度判定会把它标反，
 * 而这恰恰是产品最核心的那句结论。
 */
function dirLabel(fromLon: number, toLon: number): 'east' | 'west' {
  let d = toLon - fromLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d >= 0 ? 'east' : 'west';
}

export function ResultPanel({ result, fromCode, toCode }: Props) {
  // planning 之前是只写不读的死状态：推演要 85 ms（拖滑块时连续多次），
  // 期间界面完全没有反馈，用户会以为卡住了。
  const planning = useStore((s) => s.planning);

  if (!result) {
    return (
      <div className="panel-right glass-strong">
        <div className="panel-head">
          <span className="caps">推演结果</span>
        </div>
        <div className="panel-body" style={{ padding: '34px 20px', textAlign: 'center' }}>
          <div style={{ color: 'var(--text-faint)', fontSize: 11.5, lineHeight: 1.9 }}>
            选择出发与到达机场
            <br />
            开始计算借风航线
          </div>
        </div>
      </div>
    );
  }

  const { optimal, gc, reverse, timeSaved } = result;
  const fwdTime = optimal.duration;
  const backTime = reverse.duration;

  // 顺风方向必须由**时长**判定，不能由经度判定。
  // 经度只说明"往哪边飞"，而顺风说的是"哪边更快"——两者在
  // 西向长途航线上经常相反（SIN→LHR 实测三层全部如此）。
  const forwardIsFaster = fwdTime <= backTime;
  const tailTime = forwardIsFaster ? fwdTime : backTime;
  const headTime = forwardIsFaster ? backTime : fwdTime;
  const deltaMin = Math.abs(headTime - tailTime) / 60;

  // 仍然需要知道"更快的那个方向朝哪边飞"，用于文案
  const forwardDir = dirLabel(optimal.points[0].lon, optimal.points[optimal.points.length - 1].lon);
  const tailDir = forwardIsFaster ? forwardDir : forwardDir === 'east' ? 'west' : 'east';

  const fwdKmh = msToKmh(optimal.avgGroundSpeed);
  const revKmh = msToKmh(reverse.avgGroundSpeed);
  const gcKmh = msToKmh(gc.avgGroundSpeed);

  // 任一方向存在飞不出来的航段时，时长不可当作真实航班时间
  const infeasibleLegs = Math.max(optimal.infeasibleLegs ?? 0, reverse.infeasibleLegs ?? 0);
  const hasInfeasible = infeasibleLegs > 0;

  const saved = timeSaved / 60;
  const extraKm = optimal.extraDistance / 1000;

  return (
    <div className="panel-right glass-strong">
      <div className="panel-head">
        <span className="caps">
          推演结果 · {fromCode} → {toCode}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {planning && <span className="plan-spinner" aria-hidden />}
          <span
            className="mono"
            style={{ fontSize: 10, color: 'var(--text-faint)', letterSpacing: '0.02em' }}
          >
            {Math.round(optimal.distance / 1000).toLocaleString('en-US')} km
          </span>
        </span>
      </div>

      {hasInfeasible && (
        <div className="rp-warn">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 8v5M12 17h.01" strokeLinecap="round" />
            <circle cx="12" cy="12" r="9" />
          </svg>
          <span>
            有 {infeasibleLegs} 段航路的风超过真空速，物理上飞不出来。
            下方时长包含这些航段的极限代价，<b>不是可执行航班</b>。
          </span>
        </div>
      )}

      <div className="versus">
        <div className="versus-cell">
          <div className="dir" data-tone="east">
            <span aria-hidden>→</span> 顺风方向
            <span className="dir-hint">
              {tailDir === 'east' ? '东行' : '西行'}
            </span>
          </div>
          <div className="time">{formatHm(tailTime)}</div>
          <div className="sub">{Math.round(forwardIsFaster ? fwdKmh : revKmh)} km/h</div>
        </div>
        <div className="versus-mid">
          <div className="versus-delta">Δ {deltaMin.toFixed(0)}′</div>
          <span style={{ fontSize: 8, color: 'var(--text-faint)' }}>时间差</span>
        </div>
        <div className="versus-cell">
          <div className="dir" data-tone="west">
            <span aria-hidden>←</span> 逆风方向
            <span className="dir-hint">
              {tailDir === 'east' ? '西行' : '东行'}
            </span>
          </div>
          <div className="time">{formatHm(headTime)}</div>
          <div className="sub">{Math.round(forwardIsFaster ? revKmh : fwdKmh)} km/h</div>
        </div>
      </div>

      <div className="panel-body" style={{ padding: '2px 0 0' }}>
        <div className="metrics">
          <div className="metric-row">
            <span className="metric-label">借风航线平均地速</span>
            <span className="metric-value" data-tone="good">
              {fwdKmh.toFixed(0)}
              <small>km/h</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">大圆航线平均地速</span>
            <span className="metric-value">
              {gcKmh.toFixed(0)}
              <small>km/h</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">
              {Math.abs(saved) < 0.5 ? '借风收益' : saved > 0 ? '借风提速' : '借风损失'}
            </span>
            <span className="metric-value" data-tone={saved > 0.5 ? 'good' : saved < -0.5 ? 'warn' : undefined}>
              {Math.abs(saved) < 0.5 ? '≈' : saved > 0 ? '−' : '+'}
              {Math.abs(saved) < 0.5 ? '0' : Math.abs(saved).toFixed(0)}
              <small>分钟</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">相对大圆绕飞</span>
            <span className="metric-value" data-tone={extraKm > 120 ? 'warn' : undefined}>
              +{extraKm.toFixed(0)}
              <small>km</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">平均顺风分量</span>
            <span
              className="metric-value"
              data-tone={optimal.avgWindAlong > 5 ? 'good' : optimal.avgWindAlong < -5 ? 'bad' : undefined}
            >
              {optimal.avgWindAlong >= 0 ? '+' : ''}
              {optimal.avgWindAlong.toFixed(0)}
              <small>m/s</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">航路最大风速</span>
            <span
              className="metric-value"
              style={{ color: toCss(sampleRamp(WIND_RAMP, Math.min(1, optimal.maxWind / 110))) }}
            >
              {msToKmh(optimal.maxWind).toFixed(0)}
              <small>km/h</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">湍流航段占比</span>
            <span
              className="metric-value"
              data-tone={
                optimal.catFraction > CAT_FRACTION_BAD
                  ? 'bad'
                  : optimal.catFraction > CAT_FRACTION_WARN
                    ? 'warn'
                    : undefined
              }
            >
              {(optimal.catFraction * 100).toFixed(0)}
              <small>%</small>
            </span>
          </div>
          <div className="metric-row">
            <span className="metric-label">最大偏离大圆</span>
            <span className="metric-value">
              {optimal.deviationDeg.toFixed(1)}
              <small>°</small>
            </span>
          </div>
        </div>

        <OtsCompareBlock result={result} fromCode={fromCode} toCode={toCode} />
      </div>
    </div>
  );
}

/* ==========================================================================
   与官方洋区航路走廊对照
   --------------------------------------------------------------------------
   目的不是"复刻今天的航路"（NAT/PACOTS 每日发布，没有稳定公开 API），
   而是给推演结果一个参照系：我们算出的最优路线落在官方走廊的哪一侧、
   偏北还是偏南多少度。UI 必须如实标注这是结构参照。
   ========================================================================== */
function OtsCompareBlock({
  result,
  fromCode,
  toCode,
}: {
  result: Comparison;
  fromCode: string;
  toCode: string;
}) {
  const airportsByIata = useStore((s) => s.airportsByIata);
  const from = airportsByIata.get(fromCode);
  const to = airportsByIata.get(toCode);
  if (!from || !to) return null;

  const system = systemForRoute(from, to);
  if (!system) return null;

  const match = nearestOceanicTrack(system, from, to);
  if (!match) return null;

  // 推演航线的中点纬度
  const pts = result.optimal.points;
  const mid = pts[Math.floor(pts.length / 2)];
  const latDiff = mid.lat - match.midpoint.lat;

  const tone = Math.abs(latDiff) < 3 ? 'good' : Math.abs(latDiff) < 8 ? 'warn' : undefined;

  return (
    <div className="ots-block">
      <div className="ots-head">
        <span className="caps" style={{ fontSize: 8.5 }}>洋区航路对照</span>
        <span className="ots-sys mono">{system.id}</span>
      </div>
      <div className="ots-row">
        <span className="ots-label">走廊航路</span>
        <span className="mono">
          {system.id}-{match.track.name}
          <small style={{ marginLeft: 5, color: 'var(--text-faint)' }}>
            {match.track.direction === 'east' ? '东行' : '西行'}
          </small>
        </span>
      </div>
      <div className="ots-row">
        <span className="ots-label">偏离走廊纬向</span>
        <span className="mono" data-tone={tone}>
          {latDiff >= 0 ? '偏北 ' : '偏南 '}
          {Math.abs(latDiff).toFixed(1)}°
        </span>
      </div>
      <div className="ots-note">
        走廊参照点 {match.midpoint.id}（{match.midpoint.lat.toFixed(0)}°N）
        · 推演航路中点 {mid.lat.toFixed(1)}°N。
        <br />
        {system.note}
      </div>
    </div>
  );
}
