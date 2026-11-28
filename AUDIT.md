# 审计指南（AUDIT.md）

> 这份文档是给**外部审计者**看的：怎么验证、该怀疑哪里、已知有什么问题。
> 面向使用者的说明在 [README.md](README.md)，数据来源细节在 [DATA.md](DATA.md)。

---

## 0. 一句话概括

一个用 NOAA GFS 真实高空风场驱动的民航跨洋航线推演器：
GPU 粒子显示急流、沿航路用地速积分求"借风最快路线"、给出湍流（CAT）分段与双向时长对比。

**项目的价值在数学与数据链路，不在视觉。** 如果你只有时间审计一部分，
请优先看 `src/core/` 与 `src/sim/`（约 1400 行），那里决定了所有数字对不对。

---

## 1. 快速复现（约 3 分钟，无需联网）

### 方式 A：从 git 克隆

```bash
git clone https://github.com/x635r/aeroflow-sky.git && cd aeroflow-sky
npm ci                 # 依赖已锁定，见 package-lock.json
npm run typecheck      # 期望：0 错误
npm test               # 期望：223 passed，12 文件
npm run build          # 期望：成功，首屏 JS gzip ≈ 250 kB
npm run dev            # http://127.0.0.1:5183
```

### 方式 B：离线审计包（推荐，可校验完整性）

```bash
# 最新审计快照：https://github.com/x635r/aeroflow-sky/releases
# 下载三个附件：.tar.gz + .tar.gz.sha256 + -MANIFEST.txt
sha256sum -c aeroflow-sky-audit-*.tar.gz.sha256     # 先验包体完整性

tar xzf aeroflow-sky-audit-*.tar.gz
cd aeroflow-sky-audit-*/

# 逐文件核对（清单里每个文件都有 sha256）
sha256sum -c <(...)     # 或手工比对 -MANIFEST.txt

npm ci && npm run typecheck && npm test && npm run build
```

自行制作审计包：

```bash
bash scripts/make-audit-bundle.sh       # 输出到 artifacts/
```

包内 90 个文件、约 6.0 MB（含 3.34 MB 风场数据），
**不含 `node_modules` / `dist` / `.cache` / 任何临时文件**
（用 `git archive` 生成，天然只含已提交内容）。

`public/data/` 里已包含烘焙好的风场与地理数据，**不需要联网或重新烘焙**。

> 已实测：解压到干净目录后 `tsc` 0 错误、223 测试全绿、
> 构建产物 hash 与主仓库一致（`index-BX-SbocP.js` / `three-CQEbvvV8.js`），
> 即构建可复现。

### 只想验证数学、不想起服务

```bash
npx vitest run tests/numericalAudit.test.ts    # 51 个对照权威值的断言
npx vitest run tests/extremeWinds.test.ts      # 14 个极端风场行为
npx vitest run tests/oceanicTracks.test.ts     # 12 个洋区判定（8 航线 + 4 航路匹配）
```

---

## 2. 代码地图与审计优先级

| 模块 | 行数 | 审计价值 | 说明 |
| --- | --- | --- | --- |
| `src/core/geo.ts` | 365 | **最高** | 大圆、恒向线、slerp、坐标约定。所有几何的基础 |
| `src/core/atmos.ts` | 314 | **最高** | ISA 大气、音速、Mach、风三角 |
| `src/sim/routeEngine.ts` | 746 | **最高** | 航路积分、风最优 DP、CAT 分段 |
| `src/data/windField.ts` | 512 | 高 | AFLW 二进制解析、三线性采样 |
| `scripts/bake_wind.py` | 550 | 高 | GRIB2 → AFLW 烘焙、CAT 计算 |
| `src/render/*` | 3536 | 中 | three.js 图层。查资源释放与 shader |
| `src/ui/*` | 4435 | 中 | React 面板。查状态与 a11y |
| `functions/api/*` | 457 | 中 | Pages Functions。查输入校验与缓存 |

### 强烈建议的审计路径

```
1. geo.ts 的坐标约定 → 抽 3 个点手算，与页面显示比对
2. atmos.ts 的风三角 → 用 ICAO 标准大气的表值验
3. routeEngine.ts 的 integrateLegs → 验证「距离累加」与「时长积分」是否自洽
4. windField.ts 的 sampleWind → 验证极区、跨 180°、层次插值
5. 最后才看渲染和 UI
```

---

## 3. 关键不变量（可直接写测试验证）

以下都是我实际验证过的。**如果你发现任何一条不成立，就是真 bug。**

### 几何

- `toVec3` / `fromVec3` 往返误差 < 1e-9（任意经纬度）
- 赤道周长 = 2πR = **40030.2 km**（注意不是 WGS84 的 40075）
- 子午线半周 = πR
- 对跖点距离 = πR
- 大圆插值点共线：`d(a,p) + d(p,b) = d(a,b)`

### 大气

- 海平面 1013.25 hPa / 288.15 K
- 11000 m（对流层顶）226.32 hPa / 216.65 K
- 250 hPa 几何高度 ≈ **10363 m**
- 音速：海平面 340.3 m/s，11 km 处 295.1 m/s
- `pressureToAltitude(altitudeToPressure(h))` 往返 < 1 m

### 风三角

- 顺风：`GS = TAS + W`
- 逆风：`GS = TAS − W`
- 全侧风：`GS = √(TAS² − W²)`
- 侧风 > TAS → 必须标记 `infeasible`，**不能** clamp 蒙混
- `solveTrackFromHeading` 与 `solveWindTriangle` 互为逆运算（误差 < 1e-6°）

### 航路积分

- 末点累计距离 = 总距离
- 相邻点距离之和 = 总距离（误差 < 0.01%）
- 时长 = Σ(段距离 / 段地速)
- **不可行航段必须保留距离**，地速记占位值 1 m/s，并计入 `infeasibleLegs`

### 风场数据

- AFLW magic = `AFLW`
- payload 字节数 = `nLat × nLon × 4 × nLevels × nSteps × 2`
- 极点行（lat = ±90）沿经度的 u/v 极差 = **0**（已修正，见 §5）
- 首列与末列（lon = 0 与 lon = 360）完全相同

### DP

- 所有时效 × 所有层：风最优时长 ≤ 大圆时长
- 走廊宽度 0 时，DP 结果 ≈ 大圆（误差 < 0.05%）
- 路径相邻点必须连通（不能出现跳跃）

---

## 4. 已修的关键缺陷（作为审计示例）

这些是真实发生过、已修复的问题。列出来是为了让你知道**这个项目容易在哪类错误上栽**。

| 曾经的问题 | 症状 | 根因 |
| --- | --- | --- |
| 地球东西镜像 | +90°E 渲染在屏幕左侧 | `z = +sin(lon)` 与 three.js 手性不符 |
| 风矢量东向反向 | 顺风被算成逆风 | `cross(up, +Y)` 得到的是西向 |
| 恒向线不是恒向线 | JFK→LHR 报 7560 km（真值 5758） | 误用大圆初始方位角当 Mercator 方位角 |
| 不可行航段距离缩水 | 6672 km 只积出 6116 km（少 8%） | `continue` 跳过了距离累加 |
| 极点风矢量随经度旋转 | u/v 极差 36–71 m/s | 极点行的局部分量未做矢量平均 |
| **南极风矢量反向 180°** | 模长正确、方向全错 | 极点基底把 `east` 也按半球镜像，导致两基底重合 |
| **顺风方向按经度判定** | SIN↔LHR 三层全部判反 | 用 `dLon` 而非 `duration` 决定"哪边更快" |
| CAT 梯度纬向格距写 1.0° | Ellrod TI1 系统性偏离 | 实际网格 0.25°，纬向梯度被缩小 4 倍 |
| 飞机图层 shader 编译失败 | 地球上一个飞机都不显示 | `void(uTime);` 与 `float x = bool;` 都是非法 GLSL |
| 1366×768 三个面板不可见 | 湍流/测距/航班详情消失 | 媒体查询里 `display:none` |
| 首屏加载全部 15 帧风场 | 3.34 MB | 只需要当前层 1.11 MB |

**共同特征**：界面看起来正常，但数字或图形是错的。审计时请格外怀疑"看起来对"的地方。

---

## 5. 已知缺陷与限制（**未修，请一并审计**）

诚实列出。这些不是"以后会修"的托词，是当前的已知债务。

### 5.1 测试质量

- **`tests/audit-probe.test.ts` 有 6 个 `it()` 但 0 个 `expect()`** —— 只 `console.log`，
  对"212 passed"贡献了 6 个绿点却没有任何断言。同理
  `tests/windFieldIntegrity.test.ts` 里 3 个 `it()` 只有 1 个 `expect()`。
  **实际生效的断言数约 200 而非 212。**

- 性能类测试依赖 JIT 预热（`beforeAll` 里跑几轮）。**移除预热后，首次调用会慢 6–7 倍**，
  这是 V8 冷启动，不是代码退化。请不要把冷启动数字当性能指标。

### 5.2 数据时效

- 风场是**一次快照**（`wind-manifest.json` 的 `cycle` 字段给出起报时间）。
  **没有自动更新机制**（仓库无 `.github/`）。要换新数据必须手工跑：
  ```bash
  python scripts/bake_wind.py --hours 0,6,12,24,36 --levels 200,250,300
  python scripts/extract_layers.py
  ```
- 机场与航线来自 OpenFlights，**停更于约 2014 年**。项目用两张手工表打补丁
  （`scripts/bake_data.mjs` 里的 `RETIRED_IATA` / `SUPPLEMENT`），
  但整体仍是历史快照，不代表今天的航班网络。

### 5.3 风场分辨率

- GFS 原始 0.25°，烘焙后降采样到 **1.5°**（约 167 km）。
  这意味着**急流核心的细节被抹平**：真实急流锋区可能只有几十公里宽。
  风速峰值会被低估，CAT 的空间分布会被平滑。
- CAT 指数用 Ellrod TI1（水平变形 × 垂直风切变），
  归一化到 99.5 分位。这是**大尺度预报场指标**，不是实测颠簸报告。

### 5.4 DP 的粒度

- 风最优航路是沿大圆展开的**一维横向走廊**（默认 ±680 km、19 列、34 站），
  不是全二维搜索。因此：
  - 无法表达"先向北绕再折返"这类跨走廊的机动
  - 跨极航线的横向偏移在小圆上会有轻微几何失真
- 平滑是**两阶段**（纯时间最优 DP + 逐站局部重优化），不是全局最优。
  只惩罚方向反转，持续同向绕飞不收费。

### 5.5 实时航班

- ADS-B 经 Pages Function 代理（adsb.lol + OpenSky），
  **只覆盖 6 个 250 nm 圆**（约地球面积 3%），不是全球。
  UI 上有标注覆盖范围，但很容易被忽略。
- 真实航班没有起降机场（ADS-B 不播报），详情面板里是 `—`。
- 真实航班的真空速是从"典型巡航 Mach × 该层音速"估的，不是实测。

### 5.6 洋区航路（NAT/PACOTS）

- `src/data/oceanicTracks.ts` 里是**航路系统的结构性事实**
  （经度门、航路命名、典型走向），**不是当日通告**。
  真实航路每天发布两次，没有稳定的公开结构化 API。
- 代码与 UI 都标注了这一点。如果你把它当成"今天的真实航路"来核，
  会得到错误的结论。

### 5.7 部署层

- **Cloudflare Pages 不支持 HTTP Range**（实测带 Range 仍返回 200 + 全量），
  所以风场无法做到"只取一帧 228 KB"，只能按层切（1.11 MB/层）。
- **边缘 Cache API 在 Pages 线上环境不生效**（本地有效，线上无效）。
  已保留作为尽力而为，主要靠客户端 10 分钟去重缓存。
- 资源缓存靠 `public/_headers`：`/assets/*` 与 `/data/*.bin` 一年 immutable，
  manifest 保持 no-cache。

### 5.8 开发依赖有已知漏洞

```
npm audit --omit=dev   → found 0 vulnerabilities
npm audit              → 2 critical, 1 high, 3 moderate
```

6 个漏洞**全部在开发工具链**（`tinypool` / `vitest` / `esbuild` / `vite` 的传递依赖），
**不进生产 bundle**（生产只有 react / react-dom / three / zustand 四个依赖）。
修复需要跨大版本升级（vitest 4 → 5、vite 5 → 8），当前未做。

### 5.9 可访问性

- 主体是持续动画（GPU 粒子 + 星空自转）。已加 `prefers-reduced-motion`
  （粒子降到 1/8 速、星空停转），但不是完全停止。
- 部分小字用 8–9.5px。`--text-faint` 已从 3.87:1 提到 4.85:1（WCAG AA 门槛 4.5），
  但仍有大量 8px 文本未逐一核对比度。

---

## 6. 审计时可以重点怀疑的地方

按"最可能出错"排序：

1. **坐标手性**。这个项目在东西镜像上栽过一次。检查
   `geo.ts` 的 `z = -cosφ·sinλ`，以及 `createEquirectSphere` 的三角形绕序。
2. **风向的来向 / 去向**。气象风向是**来向**（270° = 风从西吹来）。
   `sampleWind` 的 `direction = atan2(-u, -v)` 需要复核。
3. **极点与跨 180° 经线**的插值。`sampleWind` 里 `x0 = ((x0 % nLonWrap) + nLonWrap) % nLonWrap`。
4. **DP 的边界条件**：`legTime` 里 `if (dist < 1) return INF` 会丢弃 1 米以下的段。
5. **NaN 传播**。项目有多处显式 NaN 防护（`catLevelOf`、`clamp`、`altitudeBandOf`），
   但也有些路径没有。检查 `sampleWind` 只对 `cat` 做了消毒，`u`/`v`/`tempK` 没有。
6. **React 状态竞态**。`LiveFlightsPanel` 用 `requestIdRef` 防旧响应覆盖，
   检查是否有遗漏的分支。
7. **WebGL 资源释放**。`disposeObject3D` 递归处理 geometry/material/texture，
   但 `GlobeScene` 里有两处匿名监听器（`pointerleave` / `pointercancel`）无法解绑。

---

## 7. 如何报告问题

如果发现 bug，最有用的形式是：

```
文件:行号
现象（可复现的最小输入）
期望 vs 实际
你用的验证方法（手算 / 对照权威值 / 浏览器观测）
```

这个项目已经有一批"用权威值对照"的测试（`numericalAudit.test.ts`），
新问题的测试最好也用同样的形式——**对照公开的权威数值，而不是对照上一次跑出来的结果**。

---

## 8. 版本与可复现性

| 项 | 值 |
| --- | --- |
| 提交 | 见 `git log -1` |
| 数据 cycle | 见 `public/data/wind-manifest.json` 的 `cycle` |
| 数据校验 | manifest 里有 `bytes`，可与文件大小比对 |
| Node | 18+（开发和 CI 用 24） |
| 浏览器 | 需要 WebGL2 + `EXT_color_buffer_half_float`（缺失时自动降级到 byte 纹理） |
