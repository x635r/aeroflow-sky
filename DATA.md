# 数据来源、许可与已知偏差（DATA.md）

> 这份文档回答一个问题：**页面上的每个数字从哪来、有多可信、有什么许可约束。**
> 审计指南见 [AUDIT.md](AUDIT.md)。

---

## 1. 数据清单

| 数据 | 文件 | 来源 | 许可 | 更新方式 |
| --- | --- | --- | --- | --- |
| 高空风场（u/v/温度/CAT） | `public/data/wind-*.bin` | NOAA/NCEP GFS 0.25° via NOMADS | 美国政府作品，公有领域 | **手工**烘焙 |
| 机场档案 | `public/data/airports.json` | OpenFlights `airports.dat` | ODbL | 手工（含补丁表） |
| 航线对 | `public/data/routes.json` | OpenFlights `routes.dat` | ODbL | 手工（含补丁表） |
| 陆地多边形 | `public/data/land-50m.json` | Natural Earth 1:50m land | Public domain | 手工 |
| 实时航班 | 运行时拉取 | adsb.lol / OpenSky（经 Pages Function） | 各自服务条款 | 每 2 分钟轮询 |
| 机场天气 | 运行时拉取 | aviationweather.gov（NOAA/NWS） | 美国政府作品 | 按需（单机场） |
| 洋区航路结构 | 内置代码 | 公开的 NAT/PACOTS 系统定义 | 事实性数据 | 静态 |

---

## 2. 高空风场（核心数据）

### 2.1 来源与获取

```
NOAA/NCEP GFS 0.25° 全球预报
  ↓ NOMADS filter_gfs_0p25.pl 子集下载（UGRD / VGRD / TMP，指定气压层与时次）
  ↓ eccodes / cfgrib 解析 GRIB2
  ↓ 计算 Ellrod TI1 湍流指数（在 0.25° 原始网格上算梯度）
  ↓ 双线性降采样到 1.5°
  ↓ 打包成自定义 AFLW 二进制（float16 RGBA）
```

下载脚本：`scripts/bake_wind.py`。
`NOMADS` 的公开接口无需密钥。

### 2.2 AFLW 格式

```
偏移  内容
0     魔数 "AFLW"（4 字节）
4     header 长度（uint32 小端）
8     header（JSON，UTF-8）
8+H   payload：float16 RGBA，按 step → level → lat(升) → lon(升) 排列
      R = u (m/s)  G = v (m/s)  B = CAT (0..1)  A = temp (K)
```

长度必须严格等于 `nLat × nLon × 4 × nLevels × nSteps × 2`。
加载器会校验这个值，不匹配直接抛错（早期版本只校验魔数，
截断的文件会被静默接受并把后半段读成 NaN）。

### 2.3 当前数据状态

以 `public/data/wind-manifest.json` 为准，不要相信这份文档里的快照数字。
写文档时的状态：

```
cycle     2026-11-27T18:00Z
generated 2026-11-28T02:21:41Z
steps     0 / 6 / 12 / 24 / 36 小时
levels    200 / 250 / 300 hPa（约 FL387 / FL340 / FL301）
grid      121 × 241（1.5°）
文件      完整 3.34 MB + 3 个分层文件（各 1.11 MB）
```

`header.stats` 里逐时次逐层给出 `maxWind / meanWind / maxCat / hotFrac`，
可用于快速判断某次烘焙是否异常。

### 2.4 CAT（晴空湍流）指数的口径

```
TI1 = 水平总变形 DEF × 垂直风切变 VWS
DEF = √(DST² + DSH²)
  DST = ∂u/∂x − ∂v/∂y   （拉伸变形）
  DSH = ∂v/∂x + ∂u/∂y   （切变变形）
VWS = |Δ(u,v)| / Δz      （相邻气压层之间的矢量差 / 标准大气高度差）
归一化：TI1 的绝对值除以该场 99.5 分位，再取 0.65 次幂，clamp 到 [0,1]
```

**必须理解的三点：**

1. 这是**大尺度预报场指标**，不是实测颠簸报告。真实 CAT 由重力波、
   对流、锋面等多种机制触发，Ellrod TI1 只覆盖"变形 + 切变"这一条路径。
2. 归一化用的是**该场自身**的 99.5 分位，所以 CAT 是**相对值**。
   换一个风场周期，同样的 0.6 不代表同样的绝对强度。
3. 降采样到 1.5° 后，几十公里宽的急流锋区会被平滑，CAT 的空间分布偏"胖"、
   峰值偏低。

代码里的等级门槛（`src/sim/routeEngine.ts`）：

```
light    0.42
moderate 0.55
severe   0.72
```

### 2.5 已知偏差（重要）

| 偏差 | 量级 | 原因 |
| --- | --- | --- |
| 风速峰值低估 | 可能 10–20% | 1.5° 降采样抹平急流核心 |
| CAT 空间分布平滑 | 定性 | 同上 |
| 极点附近风矢量 | 已修正 | 见下 |
| 温度场 | 未验证 | 只用于算音速，未与探空对照 |

**极点处理**：GFS 在极点给一圈网格，同一风矢量在不同经度被分解成不同 (u,v)
局部分量。直接插值会让极点风随查询经度旋转（实测 u/v 极差 36–71 m/s）。
烘焙时对极点行做**矢量平均**（先还原三维矢量、平均、再投影回经度 0 的本地系）。

这个平均的基底必须是正交右手系。早期版本把 `east` 也按半球镜像，
导致南极处 `east·north = -sin(2λ)`，在 45°/135°/225°/315° 等于 ∓1，
**两基底完全重合、南极风矢量整体反向 180°**（模长不变，所以只看幅值的
检查发现不了）。当前版本已修正，并在 `scripts/bake_wind.py` 与
`scripts/fix_poles.py` 里用同一份公式。

验证方法：极点行 u/v 沿经度的极差应为 **0**；
极点平均的往返误差应为 **0**（用合成场测）。

---

## 3. 机场与航线

### 3.1 来源与停更事实

**OpenFlights 的 `airports.dat` / `routes.dat` 约 2014 年后停止更新。**
项目直接使用这份快照，因此：

- 已关闭的机场仍在原始数据里
- 2014 年后开航的机场缺失
- 航线网络反映的是十多年前的格局

`scripts/bake_data.mjs` 里有两张手工维护的补丁表：

```js
RETIRED_IATA   // 剔除已关闭：NAY(2019) HFE(2013) TXL(2020) SXF(2020)
SUPPLEMENT     // 补入缺失：PKX(大兴) TFU(天府) XSP(实里达)
```

补丁表只覆盖中国与少数知名机场，**不是系统性的数据更新**。
如果你需要准确的当代机场/航线，应换用 OurAirports 或商业数据源。

### 3.2 规模

```
机场   519 个（从 6069 条原始记录里按航线连接度取前 520，再打补丁）
航线   900 条（按"航司数 × 航班量"排序取前 900）
国家   140 个
```

### 3.3 许可

OpenFlights 数据以 **ODbL** 发布。这意味着：

- 可以自由使用、修改、分发
- 如果基于它做衍生数据库并公开，需以同等许可开放
- 需保留署名

本项目在 `airports.json` / `routes.json` 的 `source` 字段里保留了署名。
**如果你要基于本项目的数据做商业产品，需要单独评估 ODbL 的传染性条款。**

---

## 4. 陆地多边形

Natural Earth 1:50m land，**public domain**（无使用限制）。

烘焙时做了简化：1373 个多边形、60669 个顶点 → 22751 个顶点。
简化会影响小岛与海岸线细节，但不影响任何数值计算（只用于绘制）。

---

## 5. 实时航班（运行时）

### 5.1 来源与覆盖

经 Cloudflare Pages Function（`functions/api/flights.ts`）代理两个上游：

```
adsb.lol      免密钥，point 查询
OpenSky       可选 OAuth2（配置 OPENSKY_CLIENT_ID/SECRET 后提高配额）
```

**覆盖范围**：6 个 250 nm 圆的并集，约地球面积 **3%**：

```
北大西洋 (51N, 30W)   北美东岸 (40N, 60W)   西欧 (48N, 2E)
美西 (40N, 120W)      日本 (35N, 140E)      东南亚 (1N, 104E)
```

这不是全球覆盖。UI 上有标注，但容易被误读成"全球实时航班"。
**如果你看到某个区域的航班很少，先确认它在不在上述 6 个圆里。**

### 5.2 数据字段的可信度

| 字段 | 来源 | 可信度 |
| --- | --- | --- |
| 位置 / 高度 / 地速 / 航迹 | ADS-B 实测 | 高 |
| 呼号 | ADS-B 播报 | 中（可能缺、可能错） |
| 机型 | ADS-B 的 `t` 字段 | 中（部分航班不播） |
| 起降机场 | **无** | ADS-B 不播报，UI 显示 `—` |
| 真空速 | 估算（典型 Mach × 该层音速） | 低 |
| 顺风分量 | 由上面的估算 TAS 解风三角得出 | 低 |

### 5.3 服务条款

adsb.lol 与 OpenSky 各有自己的使用条款与速率限制。
本项目的代理做了：
- 6 个中心并发查询 + 去重
- 边缘缓存（实测在 Pages 线上不生效，见 AUDIT.md §5.7）
- 每请求最多返回 60 条巡航航班
- `?debug=1` 诊断模式（并行探测两个上游）

**如果你要大规模使用，请直接联系上游申请配额，不要经由本项目代理。**

---

## 6. 机场天气（运行时）

### 6.1 来源

`aviationweather.gov`（NOAA/NWS）的公开 API，免密钥。

### 6.2 使用边界（刻意收紧）

这是**公共服务**，所以接口设计成：

- **一次只接受 1 个 ICAO 码**，批量请求返回 400（不是静默截断）
- 不做批量预取
- 不做定时全量拉取
- 不聚合进任何缓存/分析层
- 客户端 10 分钟去重缓存 + 40 条容量上限

代码位置：`functions/api/weather.ts`、`src/data/weather.ts`。

### 6.3 一处刻意的表述修正

早期版本把「METAR 地面风」与「250 hPa 预报风」的差值标红成"预报偏差"。
实测显示差值常达 −30 m/s / +45° —— 那是**正常的垂直风切变**
（地面 10 m 到 10.4 km 的高度差），不是预报错误。

现在改为并列展示 + 明确说明不可比，并注明同高度对照需要探空（RAOB）数据。
**本项目没有 RAOB 数据，所以不做真正的风场精度评估。**

---

## 7. 洋区航路结构（内置）

`src/data/oceanicTracks.ts` 里是 NAT / PACOTS 系统的**结构性事实**：

- 经度门（NAT 的 15/30/40/50/60°W 等）
- 航路命名与用途（A/B 东行、C/D/E 西行、Z 备用）
- 典型走向（在标准纬圈与经度门交点上的示意坐标）

**这不是当日通告。** 真实航路每天由管制中心协商发布两次（NAT track message），
没有稳定的公开结构化 API：

```
nat-pco.org                 → 实测 520（已下线）
NOTAM 检索（aim.faa.gov）    → 实测 403（拒绝程序化访问）
FAA NAS API                 → 200，但只有机场状态，不含 OTS
```

所以 UI 上明确标注「结构参照 · 非当日通告」。
如果你把它当成"今天的真实航路"来核对，会得出错误结论。

---

## 8. 许可汇总

| 内容 | 许可 | 商用注意 |
| --- | --- | --- |
| 本项目代码 | 未声明 LICENSE（默认保留所有权利） | **商用前需联系作者** |
| GFS 风场 | 美国政府作品，公有领域 | 无限制 |
| OpenFlights 机场/航线 | ODbL | **衍生数据库需同等开放** |
| Natural Earth | Public domain | 无限制 |
| METAR/TAF | 美国政府作品 | 无限制 |
| 实时航班 | 各上游服务条款 | 需自行评估 |

**代码没有 LICENSE 文件**。这是当前状态，不是疏忽——
如果要用于商业场景，需要作者显式选择许可。

---

## 9. 数据新鲜度自查

任何一个数字可疑时，先跑这三条：

```bash
# 1. 风场是什么时候的？
node -e "const m=require('./public/data/wind-manifest.json');
console.log(m.header.cycle, '→', ((Date.now()-Date.parse(m.header.cycle))/86400000).toFixed(1), '天前')"

# 2. 文件完整性（manifest 声明的字节数 vs 实际）
node -e "const fs=require('fs'),m=require('./public/data/wind-manifest.json');
const n=f=>fs.statSync('public/data/'+f).size;
console.log('full:', n(m.file)===m.bytes, 'layers:', (m.layers||[]).every(l=>n(l.file)===l.bytes))"

# 3. 各层各时效的风速范围（异常烘焙会在这里露馅）
node -e "const m=require('./public/data/wind-manifest.json');
m.header.stats.forEach(s=>console.log('+'+s.hour+'h '+s.level+'hPa max='+s.maxWind+' mean='+s.meanWind+' hot='+(s.hotFrac*100).toFixed(1)+'%'))"
```

正常的 GFS 高空场大致是：`maxWind` 60–110 m/s，`meanWind` 18–25 m/s，
`hotFrac` 2–4%。任何一项大幅偏离都说明烘焙或下载出了问题。
