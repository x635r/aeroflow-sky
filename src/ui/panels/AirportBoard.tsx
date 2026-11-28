import { useEffect, useMemo, useState } from 'react';
import { useStore, type Airport } from '../../state/store';
import { greatCircleDistance, initialBearing } from '../../core/geo';
import { flagEmoji } from '../../data/airlines';
import { CITY_ZH, AIRPORT_ZH } from '../../data/airportNamesZh';
import {
  fetchAirportWeather,
  flightCategory,
  CATEGORY_COLOR,
  ktToMs,
  metarWindUV,
  type AirportWeather,
} from '../../data/weather';
import { pressureToLevelPos, sampleWind } from '../../data/windField';
import { timeToStepPos } from '../../data/windField';

/**
 * 机场看板
 * ---------------------------------------------------------------------------
 * 点地球上的机场（或从搜索里选）后展示这座机场的档案：
 *
 *   · 基本信息：IATA/ICAO、城市、国家、坐标、时区
 *   · 航线网络：从 routes.json 里找出与它有定期航班的城市对，
 *     按航班量排序，给出距离 / 方位角 / 竞争航司数
 *   · 实时：当前飞往/飞离这座机场的飞机（从 ADS-B 快照里按位置邻近筛）
 *
 * 数据边界必须说清楚：OpenFlights 的 routes 是**历史快照**（停更于 2014），
 * 只代表"曾有此航线"，不是今天的时刻表。UI 上明确标注，不能假装实时。
 */

type RouteRow = {
  other: Airport | undefined;
  iata: string;
  city: string;
  country: string;
  distanceKm: number;
  bearing: number;
  airlines: number;
  weekly: number;
  isDeparture: boolean;
};

/** routes.json 的原始行 */
type RawRoute = { a: string; b: string; airlines: number; n: number };

export function AirportBoard({ iata }: { iata: string }) {
  const airportsByIata = useStore((s) => s.airportsByIata);
  const selectAirport = useStore((s) => s.selectAirport);
  const setEndpoints = useStore((s) => s.setEndpoints);
  const from = useStore((s) => s.from);
  const to = useStore((s) => s.to);
  const snap = useStore((s) => s.liveSnapshot);

  const airport = airportsByIata.get(iata);

  const [routes, setRoutes] = useState<RawRoute[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [weather, setWeather] = useState<AirportWeather | null>(null);
  const [wxLoading, setWxLoading] = useState(false);

  // 航线数据只在首次打开时拉一次（37KB，全局共享）
  useEffect(() => {
    if (routes) return;
    let cancelled = false;
    setLoading(true);
    fetch('/data/routes.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { routes: RawRoute[] }) => {
        if (!cancelled) setRoutes(d.routes);
      })
      .catch(() => {
        if (!cancelled) setRoutes([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [routes]);

  // 当前机场的 METAR / TAF。切换机场时重新拉，旧请求丢弃。
  useEffect(() => {
    const icao = airport?.icao;
    if (!icao) {
      setWeather(null);
      return;
    }
    let cancelled = false;
    const ctl = new AbortController();
    setWxLoading(true);
    setWeather(null);

    fetchAirportWeather(icao, ctl.signal)
      .then((w) => {
        if (!cancelled) setWeather(w);
      })
      .catch((e) => {
        if (cancelled || (e as Error)?.name === 'AbortError') return;
        setWeather({
          icao,
          metar: null,
          taf: null,
          fetchedAt: Date.now(),
          error: (e as Error).message,
        });
      })
      .finally(() => {
        if (!cancelled) setWxLoading(false);
      });

    return () => {
      cancelled = true;
      ctl.abort();
    };
  }, [airport?.icao]);

  const rows = useMemo<RouteRow[]>(() => {
    if (!airport || !routes) return [];
    const out: RouteRow[] = [];
    for (const r of routes) {
      if (r.a !== iata && r.b !== iata) continue;
      const otherIata = r.a === iata ? r.b : r.a;
      const other = airportsByIata.get(otherIata);
      if (!other) continue;
      out.push({
        other,
        iata: otherIata,
        city: CITY_ZH[otherIata] ?? other.city,
        country: other.country,
        distanceKm: greatCircleDistance(airport, other) / 1000,
        bearing: initialBearing(airport, other),
        airlines: r.airlines,
        weekly: r.n,
        isDeparture: r.a === iata,
      });
    }
    // 按竞争航司数 → 航班量的复合权重排序（枢纽干线优先）
    out.sort((x, y) => y.airlines * 10 + y.weekly - (x.airlines * 10 + x.weekly));
    return out;
  }, [airport, routes, airportsByIata, iata]);

  /** 当前附近（±1.2°）的飞机，粗粒度地当作"本场航班" */
  const nearby = useMemo(() => {
    if (!airport || !snap) return [];
    return snap.flights
      .map((f) => ({
        f,
        d: greatCircleDistance({ lat: f.lat, lon: f.lon }, airport as unknown as { lat: number; lon: number }) / 1000,
      }))
      .filter((x) => x.d < 140)
      .sort((a, b) => a.d - b.d)
      .slice(0, 6);
  }, [airport, snap]);

  if (!airport) return null;

  const isFrom = from?.iata === iata;
  const isTo = to?.iata === iata;

  return (
    <div className="airport-board glass-strong">
      <div className="ab-head">
        <div className="ab-title">
          <span className="ab-flag">{flagEmoji('')}</span>
          <span className="ab-iata mono">{airport.iata}</span>
          <span className="ab-icao mono">{airport.icao}</span>
        </div>
        <button
          className="ab-close"
          onClick={() => selectAirport(null)}
          type="button"
          aria-label="关闭"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="ab-sub">
        <div className="ab-city">
          {CITY_ZH[airport.iata] ?? airport.city}
          {CITY_ZH[airport.iata] && (
            <span className="ab-en">{airport.city}</span>
          )}
        </div>
        <div className="ab-country">
          {AIRPORT_ZH[airport.iata] ? `${AIRPORT_ZH[airport.iata]} · ` : ''}
          {airport.country}
        </div>
      </div>

      <div className="ab-facts">
        <div>
          <dt>坐标</dt>
          <dd className="mono">
            {Math.abs(airport.lat).toFixed(2)}°{airport.lat >= 0 ? 'N' : 'S'}{' '}
            {Math.abs(airport.lon).toFixed(2)}°{airport.lon >= 0 ? 'E' : 'W'}
          </dd>
        </div>
        <div>
          <dt>时区</dt>
          <dd className="mono" style={{ fontSize: 9 }}>{airport.tz || '—'}</dd>
        </div>
        <div>
          <dt>航线数</dt>
          <dd className="mono">{rows.length || '—'}</dd>
        </div>
        <div>
          <dt>连接度</dt>
          <dd className="mono">{airport.degree ?? '—'}</dd>
        </div>
      </div>

      {/* ---- 实时天气：METAR / TAF ---- */}
      <AirportWeatherBlock
        weather={weather}
        loading={wxLoading}
        icao={airport.icao}
        lat={airport.lat}
        lon={airport.lon}
      />

      {/* 快速设为起降点 */}
      <div className="ab-actions">
        <button
          className="ab-action"
          data-on={isFrom}
          onClick={() => setEndpoints(airport, to)}
          type="button"
        >
          {isFrom ? '✓ 出发' : '设为出发'}
        </button>
        <button
          className="ab-action"
          data-on={isTo}
          onClick={() => setEndpoints(from, airport)}
          type="button"
        >
          {isTo ? '✓ 到达' : '设为到达'}
        </button>
      </div>

      {/* 本场飞机 */}
      {nearby.length > 0 && (
        <div className="ab-section">
          <div className="ab-label">
            <span className="caps">本场附近</span>
            <span className="ab-hint">±140 km</span>
          </div>
          {nearby.map(({ f, d }) => (
            <div key={f.callsign} className="ab-flight mono">
              <span className="ab-flight-cs">{f.callsign}</span>
              <span className="ab-flight-type">{f.type || '—'}</span>
              <span className="ab-flight-alt">FL{Math.round(f.altitudeM / 30.48)}</span>
              <span className="ab-flight-d">{d.toFixed(0)} km</span>
            </div>
          ))}
        </div>
      )}

      {/* 航线网络 */}
      {rows.length > 0 && (
        <div className="ab-section">
          <div className="ab-label">
            <span className="caps">航线网络 · Top {Math.min(12, rows.length)}</span>
            <span className="ab-hint">历史数据</span>
          </div>
          <div className="ab-routes">
            {rows.slice(0, 12).map((r) => (
              <button
                key={r.iata + (r.isDeparture ? 'd' : 'a')}
                className="ab-route"
                onClick={() => r.other && selectAirport(r.other.iata)}
                type="button"
                title={`${airport.iata} ↔ ${r.iata}`}
              >
                <span className="ab-route-code mono">{r.iata}</span>
                <span className="ab-route-city">{r.city}</span>
                <span className="ab-route-dist mono">{r.distanceKm.toFixed(0)}</span>
                <span className="ab-route-brg mono">{r.bearing.toFixed(0)}°</span>
                <span className="ab-route-air mono">{r.airlines}</span>
              </button>
            ))}
          </div>
          <div className="ab-note">
            OpenFlights 历史快照（停更于 2014），仅表示曾有此航线，非当前时刻表。
          </div>
        </div>
      )}

      {loading && <div className="ab-loading">载入航线数据…</div>}
    </div>
  );
}

/* ==========================================================================
   实时天气块：METAR / TAF
   --------------------------------------------------------------------------
   这是本站相对普通航班追踪站的差异化能力：METAR 里的风是**实测**，
   而页面主体用的是 GFS **预报**。把两者并排放，用户能直接看到
   「这个点的预报靠不靠谱」——这也是气象产品建立信任的关键。
   ========================================================================== */
function AirportWeatherBlock({
  weather,
  loading,
  icao,
  lat,
  lon,
}: {
  weather: AirportWeather | null;
  loading: boolean;
  icao: string;
  lat: number;
  lon: number;
}) {
  const pressureHpa = useStore((s) => s.pressureHpa);
  const timeMs = useStore((s) => s.timeMs);
  const field = useStore((s) => s.field);
  const [showRaw, setShowRaw] = useState(false);

  if (loading) {
    return (
      <div className="ab-wx ab-wx-loading">
        <span className="caps" style={{ fontSize: 8.5 }}>实时天气</span>
        <span className="ab-wx-hint">正在拉取 {icao} 的 METAR / TAF…</span>
      </div>
    );
  }

  if (!weather || (!weather.metar && !weather.taf)) {
    return (
      <div className="ab-wx ab-wx-empty">
        <span className="caps" style={{ fontSize: 8.5 }}>实时天气</span>
        <span className="ab-wx-hint">
          {weather?.error ? `不可用：${weather.error}` : '该机场暂无 METAR / TAF 数据'}
        </span>
      </div>
    );
  }

  const m = weather.metar;
  const cat = m ? flightCategory(m.rawOb) : 'unknown';
  const catColor = CATEGORY_COLOR[cat];

  // 与 GFS 预报场对照：同一坐标、同一层/时效下的风
  let forecast: { speed: number; direction: number } | null = null;
  if (field) {
    const w = sampleWind(field, lat, lon, {
      levelPos: pressureToLevelPos(field, pressureHpa),
      stepPos: timeToStepPos(field, timeMs),
    });
    forecast = { speed: w.speed, direction: w.direction };
  }

  const metarUV = m ? metarWindUV(m) : null;
  // 仅用于在说明里给出"层差量级"，不作为警示
  let dirDiff: number | null = null;
  if (m && forecast && m.wdir != null) {
    dirDiff = m.wdir - forecast.direction;
    while (dirDiff > 180) dirDiff -= 360;
    while (dirDiff < -180) dirDiff += 360;
  }

  return (
    <div className="ab-wx">
      <div className="ab-wx-head">
        <span className="caps" style={{ fontSize: 8.5 }}>实时天气</span>
        <span
          className="ab-wx-cat"
          style={{ color: catColor, borderColor: `${catColor}55`, background: `${catColor}14` }}
          title="按云底高与能见度判定的飞行类别"
        >
          {cat === 'unknown' ? '—' : cat}
        </span>
      </div>

      {m && (
        <div className="ab-wx-grid">
          <div>
            <dt>地面风</dt>
            <dd className="mono">
              {m.wdir == null ? 'VRB' : `${String(Math.round(m.wdir)).padStart(3, '0')}°`}
              {' / '}
              {m.wspd == null ? '—' : `${Math.round(m.wspd)}kt`}
              {m.wgst ? ` G${Math.round(m.wgst)}` : ''}
            </dd>
          </div>
          <div>
            <dt>温度</dt>
            <dd className="mono">
              {m.temp == null ? '—' : `${m.temp.toFixed(1)}°C`}
              {m.dewp != null && (
                <small style={{ display: 'block', fontSize: 8, color: 'var(--text-faint)' }}>
                  露点 {m.dewp.toFixed(1)}°
                </small>
              )}
            </dd>
          </div>
          <div>
            <dt>修正海压</dt>
            <dd className="mono">{m.altim == null ? '—' : `${m.altim.toFixed(1)} hPa`}</dd>
          </div>
          <div>
            <dt>能见度</dt>
            <dd className="mono">{m.visib ?? '—'}{m.wxString ? ` · ${m.wxString}` : ''}</dd>
          </div>
        </div>
      )}

      {/* METAR 地面风 与 高空预报风 并列。
          不能做数值相减：METAR 是地面 10 m 风，页面预报是 250 hPa
          （约 10.4 km）风，两者本来就不可比。早前这里显示「风速差 -30 m/s」
          并标红，等于把正常的垂直切变报成了"预报严重偏差"。
          正确的表达是并列展示 + 说清层差。 */}
      {metarUV && forecast && (
        <div className="ab-wx-compare">
          <span className="caps" style={{ fontSize: 8 }}>地面实测 vs {pressureHpa} hPa 预报</span>
          <div className="ab-wx-compare-row">
            <span>
              地面风
              <b className="ab-wx-neutral">
                {m!.wspd == null ? '—' : `${ktToMs(m!.wspd).toFixed(1)} m/s`}
                {m!.wdir != null && <small> / {Math.round(m!.wdir)}°</small>}
              </b>
            </span>
            <span>
              {pressureHpa} hPa
              <b className="ab-wx-neutral">
                {forecast.speed.toFixed(1)} m/s
                <small> / {Math.round(forecast.direction)}°</small>
              </b>
            </span>
          </div>
          <div className="ab-wx-compare-note">
            两者相差 {Math.abs((m!.wspd ? ktToMs(m!.wspd) : 0) - forecast.speed).toFixed(1)} m/s、
            {Math.abs(dirDiff ?? 0).toFixed(0)}°，属正常<b>垂直风切变</b>（地面到 10 km 高度差），
            不代表预报偏差。真正的同高度对照需要探空（RAOB），本站暂无该数据。
          </div>
        </div>
      )}

      <button className="ab-wx-toggle" onClick={() => setShowRaw((v) => !v)} type="button">
        {showRaw ? '收起原始报文' : '原始报文 (METAR / TAF)'}
      </button>

      {showRaw && (
        <div className="ab-wx-raw">
          {m && (
            <>
              <div className="ab-wx-raw-label caps">METAR</div>
              <pre className="mono">{m.rawOb}</pre>
            </>
          )}
          {weather.taf && (
            <>
              <div className="ab-wx-raw-label caps" style={{ marginTop: 8 }}>TAF</div>
              <pre className="mono">{weather.taf.rawTAF}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
