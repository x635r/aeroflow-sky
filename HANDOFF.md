# aeroflow-sky · 交接状态（HANDOFF.md）

> 跨会话、跨 Harness 的唯一状态凭据。**提交进 git，不要加进 .gitignore。**
> 会话结束 / 换 Harness / 里程碑完成时**覆写**，全文 40 行以内。
> 模板：`D:/dev/docs/templates/HANDOFF.md`

## 当前进度

线上 https://aeroflow-sky.pages.dev（GitHub `x635r/aeroflow-sky`，main = `20d2940`）。
三轮深审共修 **26 个缺陷**，其中 12 个属于「界面正常但结论错误」。
最近新增：机场 METAR/TAF、NAT/PACOTS 洋区航路走廊对照。

## 已验证通过

| 命令 / 场景 | 结果 |
| --- | --- |
| `npm run typecheck` | 0 错误 |
| `npx vitest run` | 212 passed（11 个文件） |
| `npx vite build` | 成功 |
| CDP 线上 1366×768 JFK→LHR | 5.39h，infeas=0，四面板全可见，**零重叠** |
| CDP 线上 OTS | NAT-B 东行，推演中点 52.2°N vs 走廊 51°N → 偏北 1.2° |
| CDP 线上天气 | VFR，270°/16kt G27，8.3°C，1000.1 hPa，零 console 错误 |
| 风场极点行 | u/v 极差 0.000000 |
| 性能（含 JIT 预热） | 单次 DP 68ms，完整对比 166ms，采样 2.06M/s |

## 阻塞问题

1. **Pages 线上边缘缓存不生效**：`caches` API 与 `cf.cacheTtl` 都无效
   （本地 wrangler 有效，线上同 colo 连打 6 次仍 ~1.0s）。已保留 Cache API
   作尽力而为，主要靠客户端 10 分钟去重缓存兜住调用量。
2. **Cloudflare Pages 不支持 Range**（实测 200 + 全量），风场只能按层切
   （1.11MB/层），无法做到按帧 228KB。
3. 风场无自动烘焙机制（无 `.github/`），需手工 `bake_wind.py` +
   `extract_layers.py`。

## 数据源边界（刻意收紧，勿放宽）

- **METAR/TAF**：aviationweather.gov（NOAA 公共服务）。接口一次只接受
  1 个 ICAO 码，批量请求显式 400。不做预取、不做定时全量拉取、不聚合。
- **NAT/PACOTS**：无稳定公开结构化 API（nat-pco.org 520、NOTAM 403）。
  项目内置的是**航路系统的结构性事实**（经度门、航路命名、典型走向），
  UI 明确标注「非当日通告」。
- **机场/航线**：OpenFlights 停更十余年，靠 `bake_data.mjs` 的
  `RETIRED_IATA` / `SUPPLEMENT` 两张手工表打补丁。

## 下一步（按收益排序）

1. GitHub Actions 每 6h 跑烘焙 + `extract_layers.py` 并自动部署
2. 航迹回放（trailLayer 已积累历史位置，缺播放控制）
3. 风场按「时效」再切一层（5×0.67MB），配合切层可再降首屏
4. 接入真实 NAT/PACOTS 当日通告（需找到合法数据源）

## 上次会话

- 日期：2026-11-28
- Harness / 模型：ZCode · deepseek-v4.1-flash
- 备注：天气功能按「单机场按需、不批量」边界实现；NAT/PACOTS 用内置
  结构数据而非抓取每日通告；修正了「地面风 vs 高空风」被误标为预报偏差
