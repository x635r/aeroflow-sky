import { forwardRef, useEffect, useRef, useState } from 'react';
import { GlobeScene } from '../render/GlobeScene';
import { useStore } from '../state/store';
import { loadWindField } from '../data/windField';
import type { LandPolygon } from '../render/landTexture';
import { ControlPanel } from './panels/ControlPanel';
import { ResultPanel } from './panels/ResultPanel';
import { TimeBar } from './panels/TimeBar';
import { WindLegend } from './panels/WindLegend';
import { LiveFlightsPanel } from './panels/LiveFlightsPanel';
import { TurbulencePanel } from './panels/TurbulencePanel';
import { FlightDetailPanel } from './panels/FlightDetailPanel';
import { RulerPanel } from './panels/RulerPanel';
import { MobileSheet, type MobileTab } from './components/MobileSheet';
import { FilterPanel } from './panels/FilterPanel';
import { GlobalSearch } from './components/GlobalSearch';
import { MapToolbar, AltitudeLegend } from './components/MapToolbar';
import { AirportBoard } from './panels/AirportBoard';
import { applyFilter } from '../data/flightFilter';
import { RouteProfile } from './panels/RouteProfile';
import { LoadingScreen } from './components/LoadingScreen';
import {
  resolveInitialView,
  saveViewToStorage,
  writeViewToUrl,
  savePrefs,
  readPrefs,
  buildShareUrl,
  type PersistedView,
} from '../state/persist';
import { levelPosOf } from '../state/store';
import { metersToFlightLevel, pressureToAltitude } from '../core/atmos';
import { timeToStepPos, pressureToLevelPos, sampleWind } from '../data/windField';

export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<GlobeScene | null>(null);
  const [sceneReady, setSceneReady] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [bootDone, setBootDone] = useState(false);
  const cursorRef = useRef<HTMLDivElement>(null);
  /** 启动阶段的所有请求共用一个 controller，卸载时一并取消 */
  const abortRef = useRef<AbortController | null>(null);
  /** 启动失败后点「重试」就 +1，触发启动 effect 重跑 */
  const [bootAttempt, setBootAttempt] = useState(0);
  // 移动端抽屉的当前标签（桌面端不生效）
  const [mobileTab, setMobileTab] = useState<MobileTab>('result');
  const [cameraHeading, setCameraHeading] = useState(0);

  // 罗盘方位角：4Hz 足够，没必要每帧 setState
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = performance.now();
      if (now - last < 250) return;
      last = now;
      const scene = sceneRef.current;
      if (scene) setCameraHeading(scene.cameraHeadingDeg());
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const [isMobile, setIsMobile] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia(
        '(max-width: 760px), ((hover: none) and (pointer: coarse) and (max-width: 1024px))',
      ).matches,
  );
  const [profileCursor, setProfileCursor] = useState<number | null>(null);

  const loading = useStore((s) => s.loading);
  const setLoad = useStore((s) => s.setLoad);
  const initData = useStore((s) => s.initData);
  const field = useStore((s) => s.field);
  const result = useStore((s) => s.result);
  const from = useStore((s) => s.from);
  const to = useStore((s) => s.to);
  const pressureHpa = useStore((s) => s.pressureHpa);
  const timeMs = useStore((s) => s.timeMs);
  const layers = useStore((s) => s.layers);
  const setHover = useStore((s) => s.setHover);
  const setFps = useStore((s) => s.setFps);
  const fps = useStore((s) => s.fps);
  const hover = useStore((s) => s.hover);
  const showAirports = useStore((s) => s.showAirports);
  const selectedFlight = useStore((s) => s.selectedFlight);
  const rulerPoints = useStore((s) => s.rulerPoints);
  const liveSnapshot = useStore((s) => s.liveSnapshot);
  const flightFilter = useStore((s) => s.flightFilter);
  const filterOpen = useStore((s) => s.filterOpen);
  const toggleFilterPanel = useStore((s) => s.toggleFilterPanel);
  const selectedAirport = useStore((s) => s.selectedAirport);
  const searchOpen = useStore((s) => s.searchOpen);
  const setSearchOpen = useStore((s) => s.setSearchOpen);
  const showIntro = useStore((s) => s.showIntro);
  const dismissIntro = useStore((s) => s.dismissIntro);
  const recompute = useStore((s) => s.recompute);

  // ---------- 启动 ----------
  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;

    const scene = new GlobeScene(host, {
      onHover: (lat, lon) => setHover({ lat, lon }),
      onPickAircraft: (callsign) => {
        // 点飞机：直接从地球选中该航班
        useStore.getState().selectFlight(callsign);
      },
      onPickAirport: (ap) => {
        const s = useStore.getState();
        // 测距模式优先：围着枢纽点测距时，点到的全是机场，
        // 若这里不判断 rulerMode，测距就永远拿不到点
        if (s.rulerMode) {
          s.addRulerPoint({ lat: ap.lat, lon: ap.lon, label: ap.iata });
          return;
        }
        // 点机场：打开看板（FR24 式交互），起降点由看板里的按钮设置。
        // 直接改起降点太"重"——用户多半只是想看这座机场。
        s.selectAirport(ap.iata);
        s.selectFlight(null);
      },
      onPick: (lat, lon) => {
        const st = useStore.getState();
        // 测距模式：把点击点交给测距工具
        if (st.rulerMode) {
          st.addRulerPoint({ lat, lon });
          return;
        }
        // 点击地球：移动最近的机场作为到达点
        const { airports: list } = st;
        if (!list.length) return;
        let best = list[0];
        let bestD = Infinity;
        for (const a of list) {
          const dLat = a.lat - lat;
          let dLon = a.lon - lon;
          while (dLon > 180) dLon -= 360;
          while (dLon < -180) dLon += 360;
          const d = dLat * dLat + dLon * dLon * Math.cos((lat * Math.PI) / 180) ** 2;
          if (d < bestD) {
            bestD = d;
            best = a;
          }
        }
        const s = useStore.getState();
        if (!s.from) s.setEndpoints(best, s.to);
        else if (!s.to) s.setEndpoints(s.from, best);
        else s.setEndpoints(s.from, best);
      },
      onStats: (st) => setFps(st.fps),
      onReady: () => setSceneReady(true),
    });
    sceneRef.current = scene;

    (async () => {
      try {
        setLoad({ stage: 'static', progress: 0.02 });

        // StrictMode 会把 mount 跑两遍。光靠 cancelled 标志只能挡住
        // state 写入，请求本身照发——开发环境每次启动都会下载两份 3.3MB
        // 风场。用 AbortController 真正掐掉前一次的下载。
        const ctl = new AbortController();
        abortRef.current = ctl;

        // 并行：风场二进制 + 静态地理数据
        const windPromise = loadWindField(
          '/data/',
          (loaded, total) => {
            setLoadProgress(Math.min(0.92, loaded / Math.max(total, 1)) * 0.82);
            setLoad({ stage: 'wind', progress: Math.min(1, loaded / Math.max(total, 1)) });
          },
          ctl.signal,
          // 首屏优先加载默认层（与 store 的 pressureHpa 初值一致），
          // 否则默认视图会读到尚未补齐的全 0 层。
          useStore.getState().pressureHpa,
        );

        const [landRes, apRes, wind] = await Promise.all([
          fetch('/data/land-50m.json', { signal: ctl.signal }),
          fetch('/data/airports.json', { signal: ctl.signal }),
          windPromise,
        ]);
        if (!landRes.ok) throw new Error(`陆地数据 HTTP ${landRes.status}`);
        if (!apRes.ok) throw new Error(`机场数据 HTTP ${apRes.status}`);

        const land = (await landRes.json()) as { polygons: LandPolygon[] };
        const ap = (await apRes.json()) as { airports: ReturnType<typeof useStore.getState>['airports'] };

        // StrictMode 下会「挂载 → 卸载 → 再挂载」：第一次 cleanup 已 dispose，
        // 但第一次的异步 boot 仍在跑。必须在每个 await 后重新检查，
        // 否则会把整套 GPU 资源（jet 拖尾 ≈134MB）建到已销毁的 renderer 上。
        if (cancelled) return;

        setLoad({ stage: 'static', progress: 0.9 });
        await scene.loadLand(land.polygons);
        if (cancelled) return;

        await scene.attachWind(wind);
        if (cancelled) return;

        // 首屏只加载了当前层（约 1.17 MB，而非完整 3.34 MB）。
        // 其余层在后台补齐；每补完一层就通知场景刷新风场纹理，
        // 这样用户切到该层时不会看到全 0 的空场。
        if (wind.hydrate) {
          void wind.hydrate(() => {
            if (cancelled) return;
            const st = useStore.getState();
            if (!st.field) return;
            scene.setWindFrame(levelPosOf(st.field, st.pressureHpa), timeToStepPos(st.field, st.timeMs));
          });
        }

        setLoadProgress(1);
        const manifest = {
          version: 1,
          file: '',
          bytes: 0,
          header: wind.header,
        };
        initData(wind, manifest as never, ap.airports);
        scene.attachAirports(ap.airports);
        scene.attachAircraft();

        // 起降点优先级：URL（分享链接）> localStorage（上次的选择）> JFK→LHR
        // 用 SFO→NRT 作最后的兜底更利于叙事（这条航线实测能省 21 分钟，
        // 而 JFK→LHR 在当前风场下经常是 0 收益，首页会显得"什么都没发生"）。
        const byIata = new Map(ap.airports.map((a) => [a.iata, a]));
        const saved = resolveInitialView({
          aircraftId: useStore.getState().aircraftId,
          mach: useStore.getState().mach,
          pressureHpa: useStore.getState().pressureHpa,
        });

        // 机型/马赫/高度也要恢复（否则分享链接只带航线，参数还是自己的）
        const st = useStore.getState();
        const ac = saved.aircraftId && saved.aircraftId !== st.aircraftId ? saved.aircraftId : null;
        if (saved.mach !== st.mach) st.setMach(saved.mach);
        if (saved.pressureHpa !== st.pressureHpa) st.setPressure(saved.pressureHpa);

        const pickAirport = (code?: string) => (code ? byIata.get(code.toUpperCase()) : undefined);
        let fromAp = pickAirport(saved.from);
        let toAp = pickAirport(saved.to);
        if (!fromAp || !toAp) {
          const jfk = byIata.get('JFK');
          const lhr = byIata.get('LHR');
          const sfo = byIata.get('SFO');
          const nrt = byIata.get('NRT');
          if (jfk && lhr) {
            fromAp = fromAp ?? jfk;
            toAp = toAp ?? lhr;
          } else if (sfo && nrt) {
            fromAp = fromAp ?? sfo;
            toAp = toAp ?? nrt;
          }
        }
        // 起降点设定会触发 recompute。如果此时其余层还没加载，
        // 而用户选的层恰好不是首屏层，就会算出「全部航段不可行」。
        // 所以先把其余层补齐（约 2.3 MB，通常 < 1s），再设起降点。
        if (wind.hydrate) {
          await wind.hydrate();
          if (cancelled) return;
        }

        if (fromAp && toAp) {
          st.setEndpoints(fromAp, toAp);
        }

        // 恢复上次的图层可见性与机场开关（纯 UI 偏好，不进 URL）
        const prefs = readPrefs();
        if (prefs?.layers) {
          const cur = useStore.getState().layers;
          for (const k of Object.keys(cur) as Array<keyof typeof cur>) {
            const v = prefs.layers[k];
            if (typeof v === 'boolean' && cur[k] !== v) {
              useStore.getState().toggleLayer(k);
            }
          }
        }
        if (prefs?.introDismissed) useStore.getState().dismissIntro();
        if (ac) useStore.getState().setAircraft(ac);
        setBootDone(true);
      } catch (e) {
        if (cancelled) return;
        console.error('[boot] 失败', e);
        setLoad({ stage: 'error', message: (e as Error).message });
      }
    })();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
      abortRef.current = null;
      scene.dispose();
      sceneRef.current = null;
    };
  }, [setLoad, initData, setHover, setFps, bootAttempt]);

  // 暴露 store 供自动化验收 / 线上排障（只读引用，不改变业务行为）
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__aeroStore = useStore;
    // 采样探针：供自动化验收核对「某个坐标在当前层/时效下的风」，
    // 也是线上排障时确认「风场是否真的加载了」的最快手段。
    w.__aeroSample = (lat: number, lon: number) => {
      const st = useStore.getState();
      const f = st.field;
      if (!f) return null;
      const lp = pressureToLevelPos(f, st.pressureHpa);
      const sp = timeToStepPos(f, st.timeMs);
      const wv = sampleWind(f, lat, lon, { levelPos: lp, stepPos: sp });
      return { lp, sp, u: wv.u, v: wv.v, speed: wv.speed, tempK: wv.tempK, cat: wv.cat };
    };
  }, []);

  // ---------- 视图持久化：URL + localStorage ----------
  // 拖滑块或换机型时把当前视图写回，这样：
  //   · 刷新浏览器不会丢掉赛道（localStorage）
  //   · 复制地址栏就能分享给同事（URL，replaceState 不产生历史记录）
  useEffect(() => {
    if (!from || !to || !field) return;
    // 时效用「相对起报的小时数」而不是绝对毫秒：
    // 重新烘焙数据后起报时间会变，绝对时间戳会失效。
    const cycleMs = field.stepTimestamps[0] ?? timeMs;
    const view: PersistedView = {
      from: from.iata,
      to: to.iata,
      aircraftId: useStore.getState().aircraftId,
      mach: useStore.getState().mach,
      pressureHpa,
      stepHour: (timeMs - cycleMs) / 3_600_000,
    };
    saveViewToStorage(view);
    writeViewToUrl(view);
  }, [from, to, pressureHpa, timeMs, field]);

  // ---------- 图层偏好持久化 ----------
  useEffect(() => {
    savePrefs({ layers, showAirports, introDismissed: !showIntro });
  }, [layers, showAirports, showIntro]);

  // ---------- 风场帧更新 ----------
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !field) return;
    const levelPos = levelPosOf(field, pressureHpa);
    const stepPos = timeToStepPos(field, timeMs);
    scene.setWindFrame(levelPos, stepPos);
    // 换层时重算航线（风变了，最优航线也变）
    recompute();
  }, [field, pressureHpa, timeMs, recompute]);

  // ---------- 航线渲染 ----------
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !sceneReady) return;
    if (!result) {
      scene.clearRoutes();
      return;
    }
    scene.showRoutes(result.optimal, result.gc, layers.rhumb ? result.rhumb : undefined);
  }, [result, sceneReady, layers.rhumb]);

  // ---------- 选中航班：高亮其起降机场 ----------
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (!selectedFlight) {
      scene.highlightAirport(null);
      return;
    }
    const snap = useStore.getState().liveSnapshot;
    const f = snap?.flights.find((x) => x.callsign === selectedFlight);
    scene.highlightAirport(f?.origin && f.origin !== '—' ? f.origin : null);
  }, [selectedFlight]);

  // ---------- 图层开关 ----------
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.setLayerVisibility('jet', layers.jet);
    scene.setLayerVisibility('gc', layers.gc);
    scene.setLayerVisibility('rhumb', layers.rhumb);
    scene.setLayerVisibility('cat', layers.cat);
    scene.setLayerVisibility('grid', layers.grid);
    scene.setLayerVisibility('airports', showAirports);
    scene.setLayerVisibility('aircraft', layers.aircraft);
    scene.setLayerVisibility('trails', layers.trails);
    scene.setJetParams({ showCat: layers.cat });
  }, [layers, showAirports]);

  // ---------- 航班快照 → 地球上的飞机图标 ----------
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !liveSnapshot) return;
    // 选中那架保留尾迹，避免给全部 4000 架存历史
    const tracked = selectedFlight ? [selectedFlight] : [];
    // 3D 图层也要遵守筛选：否则列表显示 3 架而地球上画着 800 架，
    // 用户会以为是显示 bug
    const visible = applyFilter(liveSnapshot.flights, flightFilter);
    scene.setFlights(visible, tracked);
    scene.setSelectedAircraft(selectedFlight);
  }, [liveSnapshot, selectedFlight, flightFilter]);

  // ---------- 测距线 ----------
  useEffect(() => {
    sceneRef.current?.setRulerPoints(rulerPoints);
  }, [rulerPoints]);

  // ---------- 窄屏检测 ----------
  // reactive：既覆盖首帧（可能已经窄屏），也覆盖后续旋转/分屏。
  // 用 syncIsMobile() 在挂载时立刻读一次，避免首帧按桌面渲染后闪一下。
  useEffect(() => {
    // 与 deviceProfile 保持一致：窄屏 **或** 触控优先的平板/横屏手机。
    // 纯看宽度会让 iPad 竖屏（768）落进桌面布局，那里 7 个固定面板必然挤压。
    const mq = window.matchMedia('(max-width: 760px), ((hover: none) and (pointer: coarse) and (max-width: 1024px))');
    const apply = () => setIsMobile(mq.matches);
    apply();

    // 老 Safari 只支持 addListener；两者都试，避免一处失败导致整个 effect 中断
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
    mq.addListener(apply);
    return () => mq.removeListener(apply);
  }, []);

  // ---------- 键盘快捷键 ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // 输入框里不劫持按键
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;

      if (e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === 'Escape') {
        const s = useStore.getState();
        if (s.searchOpen) s.setSearchOpen(false);
        else if (s.filterOpen) s.toggleFilterPanel();
        else if (s.selectedAirport) s.selectAirport(null);
        else if (s.selectedFlight) s.selectFlight(null);
      } else if (e.key === 'r' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        sceneRef.current?.resetView();
      } else if (e.key === 'f' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        useStore.getState().toggleFilterPanel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSearchOpen]);

  // ---------- 指针跟随 ----------
  // 用 ref 直接改 transform，不走 React state：指针每次移动都 setState
  // 会让整棵 UI 树（7 个面板）每帧重渲染。
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const el = cursorRef.current;
      if (!el) return;
      el.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      el.style.opacity = '1';
    };
    const onLeave = () => {
      const el = cursorRef.current;
      if (el) el.style.opacity = '0';
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  // ---------- 剖面游标：跟随相机前进进度 ----------
  useEffect(() => {
    if (!result) {
      setProfileCursor(null);
      return;
    }
    // 用「离相机最近的航路点」作为游标，让剖面与地球视角联动。
    let raf = 0;
    let lastSet = -1;
    let lastAt = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const scene = sceneRef.current;
      if (!scene || !result.optimal.points.length) return;

      // 12Hz 足以表达「相机在航路哪一段」。每帧扫 100+ 点纯属浪费，
      // 而且 cursorIndex 一变 RouteProfile 就要重算 36 段 bandData 与两条 path。
      const now = performance.now();
      if (now - lastAt < 80) return;
      lastAt = now;

      const cam = scene.getCameraLatLon();
      const pts = result.optimal.points;
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < pts.length; i += 1) {
        const dLat = pts[i].lat - cam.lat;
        let dLon = pts[i].lon - cam.lon;
        while (dLon > 180) dLon -= 360;
        while (dLon < -180) dLon += 360;
        const d = dLat * dLat + dLon * dLon * Math.cos((pts[i].lat * Math.PI) / 180) ** 2;
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      // 索引没变就不 setState
      if (bestI !== lastSet) {
        lastSet = bestI;
        setProfileCursor(bestI);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [result]);



  return (
    <div
      className="app"
      data-mobile={isMobile}
      data-sheet-open={isMobile && mobileTab !== null}
      data-filter={filterOpen}
      data-board={Boolean(selectedAirport)}
    >
      <div className="globe-host" ref={hostRef} />

      <div className="ui-layer">
        {/* 顶部品牌 */}
        <div className="topbar">
          <div className="brand">
            <div className="brand-mark">
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden>
                <circle cx="12" cy="12" r="9.2" stroke="rgba(53,208,245,0.55)" strokeWidth="1.1" />
                <ellipse cx="12" cy="12" rx="4.2" ry="9.2" stroke="rgba(53,208,245,0.32)" strokeWidth="0.9" />
                <path d="M2.8 12h18.4" stroke="rgba(53,208,245,0.32)" strokeWidth="0.9" />
                <path
                  d="M5.5 16.4c3.4-2.2 6.6-2.9 9-2.1 2 .7 2.6 2 2.2 3.2"
                  stroke="#7ff0d2"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <circle cx="8.6" cy="8.4" r="1.5" fill="#ffc86b" />
              </svg>
            </div>
            <div className="brand-text">
              <h1>AeroFlow Sky</h1>
              <p>全球高空急流 · 跨洋航线借风推演</p>
            </div>
          </div>

          <div className="topbar-right">
            <button
              className="search-trigger"
              onClick={() => setSearchOpen(true)}
              type="button"
              aria-label="搜索航班、机场或航司"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="11" cy="11" r="7" />
                <path d="M16.5 16.5L21 21" strokeLinecap="round" />
              </svg>
              <span>搜索</span>
              <kbd>/</kbd>
            </button>
            <span className="status-pill">
              <span className="status-dot" data-tone={loading.stage === 'ready' ? undefined : 'busy'} />
              {loading.stage === 'ready'
                ? `GFS ${field?.header.cycle?.slice(0, 10) ?? ''}`
                : '载入中'}
            </span>
            <span className="status-pill">
              <span className="caps" style={{ fontSize: 8.5 }}>
                FL
              </span>
              <span className="mono" style={{ fontSize: 10.5 }}>
                {/* 必须与左栏用同一套换算。早前这里是三目硬编码
                    （387/340/300），而 ControlPanel 用 metersToFlightLevel
                    算出 387/340/301 —— 同一个状态下两个面板显示不同 FL。 */}
                {metersToFlightLevel(pressureToAltitude(pressureHpa))}
              </span>
            </span>
            <span className="status-pill mono" style={{ fontSize: 10 }}>
              {fps} FPS
            </span>
          </div>
        </div>

        {/* ---------- 桌面布局：面板绝对定位在四角 ---------- */}
        {!isMobile && (
          <>
            <ControlPanel />
            <ResultPanel
              result={result}
              fromCode={from?.iata ?? '—'}
              toCode={to?.iata ?? '—'}
            />
            <WindLegend />
            <LiveFlightsPanel />
            <TurbulencePanel />
            <RulerPanel />
            {filterOpen && <FilterPanel onClose={toggleFilterPanel} />}
            {selectedAirport && <AirportBoard iata={selectedAirport} />}
            {selectedFlight && <FlightDetailPanel />}
            <TimeBar />
            <ProfileDock cursorIndex={profileCursor} />
            <MapToolbar
              cameraHeading={cameraHeading}
              onReset={() => sceneRef.current?.resetView()}
              onShare={async () => {
                const st = useStore.getState();
                if (!st.from || !st.to || !st.field) return;
                const cycleMs = st.field.stepTimestamps[0] ?? st.timeMs;
                const url = buildShareUrl({
                  from: st.from.iata,
                  to: st.to.iata,
                  aircraftId: st.aircraftId,
                  mach: st.mach,
                  pressureHpa: st.pressureHpa,
                  stepHour: (st.timeMs - cycleMs) / 3_600_000,
                });
                try {
                  await navigator.clipboard.writeText(url);
                } catch {
                  // clipboard 在非安全上下文/无权限时抛错：退回 prompt
                  window.prompt('复制这个链接：', url);
                }
              }}
            />
            <AltitudeLegend />
          </>
        )}

        {/* ---------- 移动端：底部抽屉 + 标签页 ---------- */}
        {isMobile && (
          <MobileSheet active={mobileTab} onChange={setMobileTab}>
            {mobileTab === 'route' && (
              <>
                <ControlPanel />
                <RulerPanel />
              </>
            )}
            {mobileTab === 'flights' && filterOpen && (
              <FilterPanel onClose={toggleFilterPanel} />
            )}
            {mobileTab === 'result' && (
              <>
                <ResultPanel
                  result={result}
                  fromCode={from?.iata ?? '—'}
                  toCode={to?.iata ?? '—'}
                />
                <ProfileDock cursorIndex={profileCursor} inline />
              </>
            )}
            {mobileTab === 'flights' && (
              <>
                <LiveFlightsPanel />
                {selectedFlight && <FlightDetailPanel />}
              </>
            )}
            {mobileTab === 'weather' && (
              <>
                <TurbulencePanel />
                <WindLegend />
              </>
            )}
          </MobileSheet>
        )}

        {/* 时间轴在两种布局下都需要 */}
        {isMobile && <TimeBar />}
        {isMobile && (
          <MapToolbar
            cameraHeading={cameraHeading}
            onReset={() => sceneRef.current?.resetView()}
          />
        )}

        {hover && <CursorCross ref={cursorRef} />}

        {searchOpen && <GlobalSearch onClose={() => setSearchOpen(false)} />}

        {showIntro && <IntroOverlay onDismiss={dismissIntro} />}
      </div>

      <LoadingScreen
        stage={loading}
        progress={loading.stage === 'ready' ? 1 : loadProgress}
        done={bootDone}
        onRetry={() => {
          setBootDone(false);
          setLoadProgress(0);
          setBootAttempt((n) => n + 1);
        }}
      />
    </div>
  );
}

/** 剖面图：桌面贴在右侧面板下方，移动端内联在「结果」标签里 */
function ProfileDock({ cursorIndex, inline }: { cursorIndex: number | null; inline?: boolean }) {
  const result = useStore((s) => s.result);
  if (!result) return null;
  // 桌面端的位置交给 CSS：窄桌面（761–1400px）需要把它和湍流面板
  // 竖向排开，而内联 bottom 会盖过任何 CSS 规则 —— 早前写死 bottom:22
  // 导致湍流面板与剖面图在 1366×768 上直接重叠 142px。
  return (
    <div
      className={inline ? 'profile-dock profile-dock-inline' : 'profile-dock glass'}
      style={inline ? undefined : { position: 'absolute', right: 22, width: 344, overflow: 'hidden' }}
    >
      <RouteProfile points={result.optimal.points} cursorIndex={cursorIndex} />
    </div>
  );
}

const CursorCross = forwardRef<HTMLDivElement>(function CursorCross(_props, ref) {
  // 位置由父组件的指针监听直接写 transform，这里既不收 props 也不触发渲染
  return (
    <div
      ref={ref}
      style={{
        position: 'fixed',
        left: 0,
        top: 0,
        width: 18,
        height: 18,
        marginLeft: -9,
        marginTop: -9,
        pointerEvents: 'none',
        zIndex: 55,
        opacity: 0,
        transition: 'opacity 0.15s',
        willChange: 'transform',
      }}
      aria-hidden
    >
      <svg width="18" height="18" viewBox="0 0 18 18">
        <circle cx="9" cy="9" r="6.5" fill="none" stroke="rgba(53,208,245,0.7)" strokeWidth="0.9" />
        <circle cx="9" cy="9" r="1.5" fill="rgba(200,240,255,0.9)" />
      </svg>
    </div>
  );
});

function IntroOverlay({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        background: 'radial-gradient(circle at 50% 50%, rgba(3,6,12,0.35), rgba(3,6,12,0.82))',
        backdropFilter: 'blur(3px)',
        zIndex: 70,
        padding: 24,
      }}
      onClick={onDismiss}
      role="dialog"
      aria-label="产品介绍"
    >
      <div
        className="glass-strong"
        style={{
          maxWidth: 470,
          padding: '28px 30px 24px',
          animation: 'rise 0.5s ease',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="caps" style={{ marginBottom: 10 }}>
          数据驱动的航空气象推演
        </div>
        <h2
          style={{
            margin: '0 0 12px',
            fontSize: 21,
            fontWeight: 650,
            letterSpacing: '-0.02em',
            lineHeight: 1.35,
            background: 'linear-gradient(100deg,#fff,#a8e3f5 55%,#7ff0d2)',
            WebkitBackgroundClip: 'text',
            backgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}
        >
          万米高空的同一架飞机，
          <br />
          为什么东西向能差一小时？
        </h2>
        <p style={{ margin: '0 0 14px', color: 'var(--text-dim)', fontSize: 12, lineHeight: 1.85 }}>
          本工具读取 <b style={{ color: 'var(--text)' }}>NOAA GFS</b> 的真实高空风场，
          在 GPU 上把 FL300–FL390 的急流画成流线。选一对机场，它会同时解出
          <b style={{ color: 'var(--jet-warm)' }}> 理论最短大圆</b> 与
          <b style={{ color: 'var(--hot)' }}> 借风最快航线</b>，
          并给出顺风、逆风两个方向的地速与时间差。
        </p>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 8,
            marginBottom: 18,
          }}
        >
          {[
            ['GFS 0.25°', '官方 GRIB2'],
            ['AFLW float16', 'GPU 直读'],
            ['Ellrod TI1', '湍流指数'],
          ].map(([a, b]) => (
            <div
              key={a}
              style={{
                padding: '9px 10px',
                borderRadius: 9,
                background: 'rgba(53,208,245,0.06)',
                border: '1px solid rgba(53,208,245,0.16)',
              }}
            >
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--jet)', fontWeight: 600 }}>
                {a}
              </div>
              <div style={{ fontSize: 9, color: 'var(--text-faint)', marginTop: 2 }}>{b}</div>
            </div>
          ))}
        </div>
        <button
          onClick={onDismiss}
          type="button"
          style={{
            width: '100%',
            padding: '11px 0',
            borderRadius: 10,
            background: 'linear-gradient(100deg, rgba(53,208,245,0.22), rgba(127,240,210,0.18))',
            border: '1px solid rgba(53,208,245,0.4)',
            color: '#cdf3ff',
            fontSize: 12.5,
            fontWeight: 600,
            letterSpacing: '0.02em',
            transition: 'all 0.18s',
          }}
        >
          开始推演
        </button>
        <div style={{ textAlign: 'center', marginTop: 10, fontSize: 9, color: 'var(--text-faint)' }}>
          气象：NOAA NCEP GFS · 机场与航路：OpenFlights · 海岸线：Natural Earth
        </div>
      </div>
    </div>
  );
}
