/**
 * 场景宿主：three.js 生命周期、相机、交互、昼夜与性能自适应
 * ---------------------------------------------------------------------------
 * 这一层只做「把东西画出来」，不含任何业务判断。
 * 业务数据通过 setter 推入，避免 UI 直接触碰 three 对象。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createEarth, createAtmosphere, createStarfield, createGraticule } from './globe';
import { rasterizeLand, type LandPolygon } from './landTexture';
import { JetParticles, type JetParams } from './JetParticles';
import { createRouteLine, createTurbulenceTubes, createAirportMarker, createAircraftMarker, type RouteVisuals } from './routes';
import { createAirportLayer, type AirportLayer } from './airportLayer';
import type { Airport } from '../state/store';
import { disposeObject3D, disposeScene } from './dispose';
import { detectDevice, type DeviceProfile } from './deviceProfile';
import { createAircraftLayer, type AircraftLayer } from './aircraftLayer';
import { createTrailLayer, type TrailLayer } from './trailLayer';
import type { LiveFlight } from '../data/liveFlights';
import { toVec3, fromVec3, slerp } from '../core/geo';
import type { WindField } from '../data/windField';
import { createWindTexture } from '../render/windTexture';
import type { RouteResult } from '../sim/routeEngine';

export type SceneStats = {
  fps: number;
  drawCalls: number;
  triangles: number;
  particleCount: number;
};

export type SceneCallbacks = {
  onHover?: (lat: number, lon: number) => void;
  onPick?: (lat: number, lon: number) => void;
  /** 点到机场点时触发（优先于 onPick） */
  onPickAirport?: (airport: Airport) => void;
  /** 点到飞机图标时触发 */
  onPickAircraft?: (callsign: string) => void;
  onStats?: (stats: SceneStats) => void;
  onReady?: () => void;
};

export class GlobeScene {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private container: HTMLElement;

  private earth: THREE.Mesh | null = null;
  private atmosphere: THREE.Mesh | null = null;
  private starfield: THREE.Points | null = null;
  private graticule: THREE.LineSegments | null = null;
  private jet: JetParticles | null = null;

  private windTex: ReturnType<typeof createWindTexture> | null = null;

  private routeVisuals: RouteVisuals | null = null;
  private gcVisuals: RouteVisuals | null = null;
  private rhumbVisuals: RouteVisuals | null = null;
  private turbulence: THREE.Group | null = null;
  private markers: THREE.Group = new THREE.Group();
  private aircraftMarker: THREE.Group | null = null;
  private airportLayer: AirportLayer | null = null;
  private aircraftLayer: AircraftLayer | null = null;
  private trailLayer: TrailLayer | null = null;
  private lastFlights: LiveFlight[] = [];
  private rulerGroup: THREE.Group | null = null;

  private clock = new THREE.Clock();
  private raf = 0;
  private running = false;
  /** 用户偏好减弱动效：粒子平流降到 1/8、星空停转 */
  private reducedMotion = false;

  private fpsAccum = 0;
  private fpsFrames = 0;
  private lastStatsAt = 0;

  private quality: 'high' | 'medium' | 'low' = 'high';
  private adaptiveDownscale = 1;

  private cb: SceneCallbacks = {};
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerInside = false;
  private lastHoverAt = 0;
  private dragStart: { x: number; y: number; t: number } | null = null;

  private framesRendered = 0;
  private currentLevelPos = 1;
  private currentStepPos = 0;
  private lastLevelPos = -1;
  private visibleLayers = {
    jet: true,
    gc: true,
    rhumb: false,
    cat: true,
    grid: false,
    airports: true,
    aircraft: true,
    trails: true,
  };

  constructor(container: HTMLElement, callbacks: SceneCallbacks = {}) {
    this.container = container;
    this.cb = callbacks;

    // 设备分级：决定像素比、粒子数、拖尾分辨率与装饰层
    this.profile = detectDevice();
    // prefers-reduced-motion：整站主体是持续流动的粒子，对前庭功能障碍
    // 用户是长期眩晕源。这里不彻底关掉（关了就完全看不到急流），
    // 而是把模拟速度降到 1/8，保留信息量、去掉"高速扑面"的观感。
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.quality = this.profile.tier === 'low' ? 'medium' : 'high';

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.profile.pixelRatio));
    this.renderer.setSize(container.clientWidth, container.clientHeight, false);
    this.renderer.setClearColor(0x03060c, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, container.clientWidth / container.clientHeight, 0.01, 200);
    const camStart = toVec3(22, -38, 3.05);
    this.camera.position.set(camStart[0], camStart[1], camStart[2]);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.055;
    this.controls.rotateSpeed = 0.52;
    this.controls.zoomSpeed = 0.75;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.28;
    this.controls.maxDistance = 7.5;
    this.controls.autoRotate = false;

    this.scene.add(this.markers);
    this.buildStaticScene();

    this.attachEvents();
    this.start();
    this.exposeDebugHooks();
  }

  /**
   * 调试钩子：把渲染推进从「等 rAF」变成「可确定性调用」。
   *
   * 存在的理由：在无头/被遮挡的窗格里 Chromium 会把 requestAnimationFrame
   * 节流到接近零帧，自动化验收就无法判断平流与拖尾是否正确。
   * `__aeroStep(n)` 同步推进 n 帧，既用于回归验证，也用于生成审查截图。
   * 生产环境里它不产生任何开销，因为只有被显式调用时才执行。
   */
  private applyAdaptiveQuality(): void {
    const k = this.adaptiveDownscale;
    this.jet?.applyParams({
      pointSize: 1.9 * k,
      intensity: Math.max(0.55, k),
    });
  }

  private exposeDebugHooks(): void {
    const w = window as unknown as Record<string, unknown>;
    w.__aeroStep = (n = 1, dt = 1 / 60) => {
      for (let i = 0; i < n; i++) {
        if (this.jet && this.windTex) {
          this.jet.update(dt, this.windTex.texture, false);
        }
        if (this.starfield && !this.reducedMotion) this.starfield.rotation.y += dt * 0.0022;
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      return { frames: n, jet: !!this.jet };
    };
    w.__aeroState = () => ({
      aircraft: this.lastFlights.length,
      running: this.running,
      raf: this.raf,
      frames: this.framesRendered,
      hasJet: !!this.jet,
      hasEarth: !!this.earth,
      levelPos: this.currentLevelPos,
      stepPos: this.currentStepPos,
      camera: this.camera.position.toArray().map((v) => +v.toFixed(3)),
    });

    /**
     * 经纬度 → 屏幕归一化坐标。
     *
     * 用 camera.project() 而不是自己算点积：投影矩阵是判据的唯一真相。
     * 自己推导基向量时若带着同样的符号错误，就会「验证通过」却依然是错的。
     * x ∈ [-1, 1]，-1 = 屏幕最左，+1 = 最右；z > 1 表示在相机后方。
     */
    w.__aeroProbe = (lat: number, lon: number) => {
      const v = new THREE.Vector3(...toVec3(lat, lon, 1));
      v.project(this.camera);
      return { x: +v.x.toFixed(4), y: +v.y.toFixed(4), z: +v.z.toFixed(4) };
    };

    /** 把相机放到指定经纬度正上方，用于可复现的镜像断言 */
    w.__aeroLookFrom = (lat: number, lon: number, dist = 3.05) => {
      const p = toVec3(lat, lon, dist);
      this.camera.position.set(p[0], p[1], p[2]);
      this.controls.target.set(0, 0, 0);
      // 先同步 controls 的内部状态，否则下一次 update() 会用旧的球坐标把相机拽回去
      this.controls.update();
      this.camera.lookAt(0, 0, 0);
      this.renderer.render(this.scene, this.camera);
      return {
        lat,
        lon,
        dist,
        camera: this.camera.position.toArray().map((v) => +v.toFixed(3)),
      };
    };
  }

  private buildStaticScene(): void {
    // 低端设备省掉星空与大气辉光：它们各自的片元开销不小，
    // 而地球与急流才是产品本体
    if (this.profile.decorativeLayers) {
      this.starfield = createStarfield(this.quality === 'low' ? 1400 : 3000);
      this.scene.add(this.starfield);

      this.atmosphere = createAtmosphere(1.032);
      this.scene.add(this.atmosphere);
    }

    this.graticule = createGraticule(1.0015, 30);
    this.graticule.visible = false;
    this.scene.add(this.graticule);
  }

  async loadLand(polygons: LandPolygon[]): Promise<void> {
    if (this.disposedFlag) return;
    const texW = this.profile.tier === 'low' ? 2048 : this.profile.tier === 'medium' ? 3072 : 4096;
    const tex = rasterizeLand(polygons, {
      width: texW,
      height: texW / 2,
    });
    const texture = new THREE.CanvasTexture(tex);
    // 这张纹理是「遮罩 + 明度」而不是照片，按线性解释才不会被 sRGB 解码压暗
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;

    this.keepTextures.add(texture);
    this.earth = createEarth(texture);
    this.earth.renderOrder = 0;
    this.scene.add(this.earth);
    this.cb.onReady?.();
  }

  /** 装载飞机与尾迹图层 */
  attachAircraft(): void {
    if (this.disposedFlag) return;
    if (!this.aircraftLayer) {
      this.aircraftLayer = createAircraftLayer();
      this.scene.add(this.aircraftLayer.group);
    }
    if (!this.trailLayer) {
      this.trailLayer = createTrailLayer();
      this.scene.add(this.trailLayer.group);
    }
  }

  /** 用最新航班快照更新图标；tracked 为需要保留尾迹的呼号 */
  setFlights(flights: LiveFlight[], tracked: string[] = []): void {
    this.lastFlights = flights;
    this.aircraftLayer?.update(flights);
    this.trailLayer?.push(flights, tracked);
  }

  /** 高亮某架飞机 */
  setSelectedAircraft(callsign: string | null): void {
    this.aircraftLayer?.setSelected(callsign);
  }

  async attachWind(field: WindField): Promise<void> {
    if (this.disposedFlag) return;
    this.windTex = createWindTexture(field);
    this.windTex.update(this.currentLevelPos, this.currentStepPos);

    this.jet = new JetParticles(this.renderer, this.windTex.texture, this.profile);
    this.jet.group.visible = this.visibleLayers.jet;
    // 粒子速度跟着 prefers-reduced-motion 走（1/8 速）
    this.applyMotionPreference();
    this.scene.add(this.jet.group);
  }

  /** 装载机场点图层。可在 loadLand 之后、任意时刻调用。 */
  attachAirports(airports: Airport[]): void {
    if (this.disposedFlag) return;
    if (this.airportLayer) {
      this.scene.remove(this.airportLayer.group);
      this.airportLayer.dispose();
      this.airportLayer = null;
    }
    this.airportLayer = createAirportLayer(airports, { hubCount: 42 });
    this.airportLayer.group.visible = this.visibleLayers.airports;
    this.scene.add(this.airportLayer.group);
  }

  /**
   * 更新测距线：两点之间画一条大圆弧 + 端点标记。
   * 传空数组则清除。
   */
  setRulerPoints(points: Array<{ lat: number; lon: number }>): void {
    if (this.rulerGroup) {
      disposeObject3D(this.rulerGroup);
      this.scene.remove(this.rulerGroup);
      this.rulerGroup = null;
    }
    if (points.length === 0) return;

    const g = new THREE.Group();
    g.name = 'ruler';
    const RULER_R = 1.008;

    if (points.length >= 2) {
      const va = toVec3(points[0].lat, points[0].lon);
      const vb = toVec3(points[1].lat, points[1].lon);
      const pts: THREE.Vector3[] = [];
      const N = 96;
      for (let i = 0; i <= N; i++) {
        const v = slerp(va, vb, i / N);
        pts.push(new THREE.Vector3(v[0] * RULER_R, v[1] * RULER_R, v[2] * RULER_R));
      }
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const lineMat = new THREE.LineBasicMaterial({
        color: 0x8fe0ff,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 5;
      g.add(line);
    }

    // 端点标记
    for (let i = 0; i < points.length; i++) {
      const v = toVec3(points[i].lat, points[i].lon, RULER_R);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.008, 12, 8),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false }),
      );
      dot.position.set(v[0], v[1], v[2]);
      dot.renderOrder = 6;
      g.add(dot);

      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(0.016, 12, 8),
        new THREE.MeshBasicMaterial({
          color: 0x35d0f5,
          transparent: true,
          opacity: 0.25,
          blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor,
          blendDst: THREE.OneFactor,
          blendEquation: THREE.AddEquation,
          depthWrite: false,
        }),
      );
      halo.position.set(v[0], v[1], v[2]);
      halo.renderOrder = 5;
      g.add(halo);
    }

    this.rulerGroup = g;
    this.scene.add(g);
  }

  /** 高亮某个机场（按 IATA），null 取消 */
  highlightAirport(iata: string | null): void {
    this.airportLayer?.setHighlight(iata);
  }

  setWindFrame(levelPos: number, stepPos: number): void {
    this.currentLevelPos = levelPos;
    this.currentStepPos = stepPos;
    if (!this.windTex) return;
    this.windTex.update(levelPos, stepPos);
  }

  setJetParams(p: Partial<JetParams>): void {
    this.jet?.applyParams(p);
  }

  /**
   * 应用/prefers-reduced-motion 的降速。
   * 在 attachWind 之后调用（此时 jet 已存在）。
   */
  applyMotionPreference(): void {
    if (!this.jet) return;
    this.jet.applyParams({ speedMultiplier: this.reducedMotion ? 2000 : 16000 });
  }

  setLayerVisibility(
    layer: 'jet' | 'gc' | 'rhumb' | 'cat' | 'grid' | 'airports' | 'aircraft' | 'trails',
    on: boolean,
  ): void {
    this.visibleLayers[layer] = on;
    if (layer === 'airports') this.airportLayer?.setVisible(on);
    if (layer === 'jet') this.jet?.setVisible(on);
    if (layer === 'gc') this.gcVisuals?.setVisible(on);
    if (layer === 'rhumb') this.rhumbVisuals?.setVisible(on);
    if (layer === 'cat') {
      if (this.turbulence) this.turbulence.visible = on;
      // 湍流叠加层现在是「每个热点一段」的多条线，用 group.name 统一识别，
      // 不再依赖单个 'cat-overlay' 对象。
      const overlays = this.routeVisuals?.group.getObjectsByProperty('name', 'cat-overlay');
      for (const o of overlays ?? []) o.visible = on;
    }
    if (layer === 'grid' && this.graticule) this.graticule.visible = on;
    // aircraft / trails 曾经漏在这里：ControlPanel 有两个开关、
    // App 也把值传下来了，但函数体没有对应分支 —— 点了完全没反应。
    if (layer === 'aircraft') this.aircraftLayer?.setVisible(on);
    if (layer === 'trails') this.trailLayer?.setVisible(on);
  }

  clearRoutes(): void {
    for (const v of [this.routeVisuals, this.gcVisuals, this.rhumbVisuals]) {
      if (!v) continue;
      this.scene.remove(v.group);
      v.dispose();
    }
    this.routeVisuals = null;
    this.gcVisuals = null;
    this.rhumbVisuals = null;

    if (this.turbulence) {
      disposeObject3D(this.turbulence);
      this.scene.remove(this.turbulence);
      this.turbulence = null;
    }

    // Group.clear() 只摘引用，不释放 GPU 资源。
    // 每次重算航线都会新建 2 个机场标记，拖动时间轴时每秒数十次，
    // 不 dispose 会在几分钟内吃光显存导致 context lost。
    for (const child of [...this.markers.children]) {
      disposeObject3D(child);
    }
    this.markers.clear();
  }

  showRoutes(optimal: RouteResult, gc: RouteResult, rhumb?: RouteResult): void {
    this.clearRoutes();
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;

    this.gcVisuals = createRouteLine(gc, 'greatcircle', { w, h });
    this.gcVisuals.setVisible(this.visibleLayers.gc);
    this.scene.add(this.gcVisuals.group);

    this.routeVisuals = createRouteLine(optimal, 'optimal', { w, h });
    this.scene.add(this.routeVisuals.group);

    if (rhumb) {
      this.rhumbVisuals = createRouteLine(rhumb, 'rhumb', { w, h });
      this.rhumbVisuals.setVisible(this.visibleLayers.rhumb);
      this.scene.add(this.rhumbVisuals.group);
    }

    this.turbulence = createTurbulenceTubes(optimal.points);
    this.turbulence.visible = this.visibleLayers.cat;
    this.scene.add(this.turbulence);

    // 起终点标记
    const first = optimal.points[0];
    const last = optimal.points[optimal.points.length - 1];
    this.markers.add(createAirportMarker(first.lat, first.lon, 0x5ee7c4));
    this.markers.add(createAirportMarker(last.lat, last.lon, 0xff9f6b));
  }

  setAircraftMarkerProgress(t: number, points: RouteResult['points']): void {
    if (!points.length) return;
    if (!this.aircraftMarker) {
      this.aircraftMarker = createAircraftMarker();
      this.scene.add(this.aircraftMarker);
    }
    const idx = Math.min(points.length - 1, Math.max(0, Math.round(t * (points.length - 1))));
    const p = points[idx];
    const v = toVec3(p.lat, p.lon, 1.014);
    this.aircraftMarker.position.set(v[0], v[1], v[2]);
    this.aircraftMarker.visible = true;
  }

  hideAircraftMarker(): void {
    if (this.aircraftMarker) this.aircraftMarker.visible = false;
  }

  /** 把相机平滑地转向某个经纬度 */
  flyTo(lat: number, lon: number, distance = 2.4, duration = 1200): void {
    const from = this.camera.position.clone();
    const dir = new THREE.Vector3(...toVec3(lat, lon, 1));
    const to = dir.multiplyScalar(distance);
    const t0 = performance.now();

    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / duration);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.camera.position.lerpVectors(from, to, e);
      this.controls.target.lerp(new THREE.Vector3(0, 0, 0), 0.2);
      this.controls.update();
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  /** 相机方位角（度）：屏幕"上"方向对应的地理方位，用于罗盘 */
  cameraHeadingDeg(): number {
    // three.js 的 camera 在 lookAt 原点后，其本地 up 投影到切平面即为"屏幕上"
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const pos = this.camera.position.clone().normalize();
    // 切平面上的北向
    const north = new THREE.Vector3(0, 1, 0);
    north.sub(pos.clone().multiplyScalar(north.dot(pos))).normalize();
    // 切平面上的东向
    const east = new THREE.Vector3().crossVectors(north, pos).normalize();
    const upN = up.dot(north);
    const upE = up.dot(east);
    return (Math.atan2(upE, upN) * 180) / Math.PI;
  }

  /** 复位到初始视角（默认俯视大西洋） */
  resetView(duration = 600): void {
    const from = this.camera.position.clone();
    const target = toVec3(22, -38, 3.05);
    const to = new THREE.Vector3(target[0], target[1], target[2]);
    const t0 = performance.now();

    const step = () => {
      if (this.disposedFlag) return;
      const k = Math.min(1, (performance.now() - t0) / duration);
      // easeOutCubic
      const e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(from, to, e);
      this.controls.target.set(0, 0, 0);
      this.controls.update();
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  getCameraLatLon(): { lat: number; lon: number; distance: number } {
    const p = this.camera.position;
    const ll = fromVec3([p.x, p.y, p.z]);
    return { ...ll, distance: p.length() };
  }

  private attachEvents(): void {
    const el = this.renderer.domElement;

    this.onCanvasPointerMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      this.pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
      this.pointerInside = true;
    };

    this.onCanvasPointerLeave = (e?: PointerEvent) => {
      if (e) this.activePointers.delete(e.pointerId);
      this.pointerInside = false;
      // 在画布外抬起时 pointerup 不会触发（或触发在外部），清掉残留的按下状态，
      // 否则下一次在别处轻点可能被误判为一次拾取
      this.dragStart = null;
    };

    this.onCanvasPointerDown = (e: PointerEvent) => {
      this.activePointers.add(e.pointerId);
      // 双指手势是缩放/旋转，不该被当成点击
      if (this.activePointers.size > 1) {
        this.dragStart = null;
        return;
      }
      this.dragStart = { x: e.clientX, y: e.clientY, t: performance.now() };
    };

    this.onCanvasPointerUp = (e: PointerEvent) => {
      this.activePointers.delete(e.pointerId);
      const ds = this.dragStart;
      this.dragStart = null;
      if (!ds) return;

      const moved = Math.hypot(e.clientX - ds.x, e.clientY - ds.y);
      const dt = performance.now() - ds.t;

      // 触控与鼠标的容差必须分开：
      // 手指按下时的抖动普遍有 8–12px，用桌面的 6px 阈值会让手机上
      // 几乎无法轻点（每次都被判成拖拽旋转）。
      const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
      const moveTol = isTouch ? 14 : 6;
      const timeTol = isTouch ? 700 : 400;
      if (moved >= moveTol || dt >= timeTol) return;

      // 拾取优先级：飞机 > 机场 > 球面经纬度。
      // 飞机画在机场之上，所以先判——用户点一架停在机场的飞机时
      // 想看的是飞机，不是那座机场。
      const acIdx = this.pickAircraft(e.clientX, e.clientY);
      if (acIdx >= 0 && this.lastFlights[acIdx]) {
        this.cb.onPickAircraft?.(this.lastFlights[acIdx].callsign);
        return;
      }

      const ap = this.pickAirport(e.clientX, e.clientY);
      if (ap) {
        this.cb.onPickAirport?.(ap);
        return;
      }
      const hit = this.pickSphere(e.clientX, e.clientY);
      if (hit) this.cb.onPick?.(hit.lat, hit.lon);
    };

    // WebGL 上下文丢失：移动端常驻大纹理时很容易发生，
    // 不处理就是永久黑屏。这里只负责阻止默认行为并通知上层，
    // 实际恢复由浏览器在 restore 后重建资源。
    this.onContextLost = (e: Event) => {
      e.preventDefault();
      this.running = false;
      cancelAnimationFrame(this.raf);
      console.warn('[globe] WebGL context lost — 等待恢复');
    };

    el.addEventListener('pointermove', this.onCanvasPointerMove);
    el.addEventListener('pointerleave', (e) => this.onCanvasPointerLeave(e));
    el.addEventListener('pointerdown', this.onCanvasPointerDown);
    el.addEventListener('pointerup', this.onCanvasPointerUp);
    el.addEventListener('pointercancel', this.onCanvasPointerLeave);
    el.addEventListener('webglcontextlost', this.onContextLost);

    this.onResize = () => {
      // 容器可能尚未布局完成（宽高为 0），除零会让投影矩阵变成 NaN
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.routeVisuals?.setResolution(w, h);
      this.gcVisuals?.setResolution(w, h);
      this.rhumbVisuals?.setResolution(w, h);
    };
    window.addEventListener('resize', this.onResize);

    // 容器尺寸变化不一定触发 window resize（CSS 变化、侧栏展开等），
    // 用 ResizeObserver 兜住这种情况
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.onResize());
      this.resizeObserver.observe(this.container);
    }

    this.onResize();
  }

  private onCanvasPointerMove: (e: PointerEvent) => void = () => {};
  private onCanvasPointerLeave: (e?: PointerEvent) => void = () => {};
  private onCanvasPointerDown: (e: PointerEvent) => void = () => {};
  private onCanvasPointerUp: (e: PointerEvent) => void = () => {};
  private onContextLost: (e: Event) => void = () => {};
  private onWindowPointerMove: (e: PointerEvent) => void = () => {};
  private onResize: () => void = () => {};
  private resizeObserver: ResizeObserver | null = null;
  private disposedFlag = false;
  readonly profile: DeviceProfile;
  /** 当前按下的指针集合，用于区分单指点击与双指手势 */
  private activePointers = new Set<number>();
  private keepTextures = new Set<THREE.Texture>();
  private aircraftMarkerTrail: Array<{ x: number; y: number; z: number }> = [];

  /** 屏幕坐标 → 最近飞机（返回其在 lastFlights 的下标，-1 未命中） */
  private pickAircraft(clientX: number, clientY: number): number {
    if (!this.aircraftLayer || !this.aircraftLayer.group.visible) return -1;
    const r = this.renderer.domElement.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1;
    const ny = -((clientY - r.top) / r.height) * 2 + 1;
    return this.aircraftLayer.pick(nx, ny, this.camera, this.renderer.domElement.clientHeight);
  }

  /** 屏幕坐标 → 最近机场（若无则 null） */
  private pickAirport(clientX: number, clientY: number): Airport | null {
    if (!this.airportLayer || !this.airportLayer.group.visible) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1;
    const ny = -((clientY - r.top) / r.height) * 2 + 1;
    return this.airportLayer.pick(nx, ny, this.camera, this.renderer.domElement.clientHeight);
  }

  private pickSphere(clientX: number, clientY: number): { lat: number; lon: number } | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
    this.pointer.y = -((clientY - r.top) / r.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1);
    const hit = new THREE.Vector3();
    if (this.raycaster.ray.intersectSphere(sphere, hit)) {
      const ll = fromVec3([hit.x, hit.y, hit.z]);
      return { lat: ll.lat, lon: ll.lon };
    }
    return null;
  }

  private start(): void {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.tick();
    };
    this.raf = requestAnimationFrame(loop);
  }

  private tick(): void {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.controls.update();

    // 悬停采样节流到 ~14Hz，避免每帧打穿 raycast + 风场采样
    const now = performance.now();
    if (this.pointerInside && now - this.lastHoverAt > 70) {
      this.lastHoverAt = now;
      const hit = this.pickSphere(
        this.renderer.domElement.getBoundingClientRect().left +
          ((this.pointer.x + 1) / 2) * this.renderer.domElement.clientWidth,
        this.renderer.domElement.getBoundingClientRect().top +
          ((1 - this.pointer.y) / 2) * this.renderer.domElement.clientHeight,
      );
      if (hit) this.cb.onHover?.(hit.lat, hit.lon);
    }

    if (this.jet && this.windTex) {
      const levelChanged = Math.abs(this.currentLevelPos - this.lastLevelPos) > 0.01;
      this.lastLevelPos = this.currentLevelPos;
      this.jet.update(dt, this.windTex.texture, levelChanged);
    }

    if (this.starfield) {
      // 星空缓慢自转，强化「在轨观察」的感觉
      if (!this.reducedMotion) this.starfield.rotation.y += dt * 0.0022;
    }

    // 机场点大小随相机距离自适应，缩放到近处不会糊成一片
    const camDist = this.camera.position.length();
    this.airportLayer?.update(camDist);
    this.aircraftLayer?.setCameraDistance(camDist);

    this.renderer.render(this.scene, this.camera);

    // 供自动化验收读取的运行时探针：帧计数与上一次 tick 间隔
    const w = window as unknown as { __aero?: { frames: number; lastDt: number; levelPos: number; stepPos: number } };
    if (!w.__aero) w.__aero = { frames: 0, lastDt: 0, levelPos: 0, stepPos: 0 };
    this.framesRendered++;
    w.__aero.frames++;
    w.__aero.lastDt = dt;
    w.__aero.levelPos = this.currentLevelPos;
    w.__aero.stepPos = this.currentStepPos;

    // ---- 统计与自适应 ----
    this.fpsAccum += dt;
    this.fpsFrames++;
    if (now - this.lastStatsAt > 600) {
      const fps = this.fpsAccum > 1e-3 ? this.fpsFrames / this.fpsAccum : 0;
      this.lastStatsAt = now;
      this.fpsAccum = 0;
      this.fpsFrames = 0;

      const info = this.renderer.info;
      this.cb.onStats?.({
        fps: Math.round(fps),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        // 用 JetParticles 的实际配置（移动端 256²，桌面 512²）
        particleCount: this.jet ? this.jet.particleCount : 0,
      });

      // 帧率自适应：低于 26fps 降质，高于 52fps 且还有余量时回升。
      // 早期版本只降不升，一次卡顿后会永久停在最低画质。
      if (fps < 26 && this.adaptiveDownscale > 0.55) {
        this.adaptiveDownscale = Math.max(0.55, this.adaptiveDownscale - 0.1);
        this.applyAdaptiveQuality();
      } else if (fps > 52 && this.adaptiveDownscale < 1) {
        this.adaptiveDownscale = Math.min(1, this.adaptiveDownscale + 0.05);
        this.applyAdaptiveQuality();
      }
    }
  }

  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;

    this.running = false;
    cancelAnimationFrame(this.raf);

    // 具名 handler 才能解绑（匿名函数注册的监听无法移除）
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    const el = this.renderer.domElement;
    el.removeEventListener('pointermove', this.onCanvasPointerMove);
    el.removeEventListener('pointerleave', this.onCanvasPointerLeave);
    el.removeEventListener('pointerdown', this.onCanvasPointerDown);
    el.removeEventListener('pointerup', this.onCanvasPointerUp);
    el.removeEventListener('webglcontextlost', this.onContextLost);

    this.clearRoutes();
    this.aircraftMarkerTrail.length = 0;

    this.jet?.dispose();
    this.airportLayer?.dispose();
    this.aircraftLayer?.dispose();
    this.trailLayer?.dispose();
    this.windTex?.dispose();
    this.controls.dispose();

    // 地表纹理 >40MB（4096×2048 + mipmap），必须显式释放
    disposeObject3D(this.earth);
    disposeObject3D(this.atmosphere);
    disposeObject3D(this.starfield);
    disposeObject3D(this.graticule);
    disposeObject3D(this.aircraftMarker);
    this.earth = null;
    this.atmosphere = null;
    this.starfield = null;
    this.graticule = null;
    this.aircraftMarker = null;

    // 兜底：把场景里剩下的都扫一遍
    disposeScene(this.scene, this.keepTextures);

    // 调试钩子持有整张 renderer 与纹理的闭包引用，不删会阻止 GC
    const w = window as unknown as Record<string, unknown>;
    delete w.__aeroStep;
    delete w.__aeroState;
    delete w.__aeroProbe;
    delete w.__aeroLookFrom;

    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
