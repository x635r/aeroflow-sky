# aeroflow-sky · 交接状态（HANDOFF.md）

> 跨会话、跨 Harness 的唯一状态凭据。**提交进 git，不要加进 .gitignore。**
> 会话结束 / 换 Harness / 里程碑完成时**覆写**，全文 40 行以内。
> 模板：`D:/dev/docs/templates/HANDOFF.md`

## 当前进度

线上 https://aeroflow-sky.pages.dev（GitHub `x635r/aeroflow-sky`，main = `cfdc666`）。
两轮深审共修 **24 个缺陷**，其中 11 个属于「界面正常但结论错误」。
本轮完成：面板可见性重排、风场重烘焙（2026-11-27 18Z）、分层加载、
推演防抖、ErrorBoundary、URL 深链接、可访问性、数据源修正。

## 已验证通过

| 命令 / 场景 | 结果 |
| --- | --- |
| `npm run typecheck` | 0 错误 |
| `npx vitest run` | 200 passed（含新增 NaN 分带、abort 分流等用例） |
| `npx vite build` | 成功 |
| CDP 1366×768 / 1440×900 / 1024×768 / 1180×800 / 1600×1000 | 四面板全可见，**零重叠** |
| CDP 线上 SFO→NRT A350 250hPa | 10.55h，infeas=0，零 console 错误 |
| 风场极点行 | u/v 极差 **0.000000**；极点平均往返误差 0 |
| 性能（含 JIT 预热） | 单次 DP 68ms，完整对比 166ms，采样 2.06M/s |

## 阻塞问题

1. **Cloudflare Pages 不支持 Range**（实测返回 200 + 全量），
   所以「按帧 228KB 加载」不可行，已退到「按层 1.17MB」方案。
2. 风场无自动烘焙机制（无 `.github/`），需手工跑 `bake_wind.py`。
3. 机场/航线源 OpenFlights 停更十余年，靠 `bake_data.mjs` 里的
   `RETIRED_IATA` / `SUPPLEMENT` 两张手工表打补丁。

## 下一步（按收益排序）

1. GitHub Actions 每 6h 跑 `bake_wind.py` + `extract_layers.py` 并自动部署
2. 航迹回放（trailLayer 已积累历史位置，缺播放控制）
3. 风场按「时效」再切一层（5 个 0.67MB），配合切层可再降首屏
4. 接入真实 NAT/PACOTS 航路做对照
5. 机场 METAR/TAF（aviationweather.gov 免费，与气象主题天然契合）

## 上次会话

- 日期：2026-11-28
- Harness / 模型：ZCode · deepseek-v4.1-flash
- 备注：单子代理深审 + 主代理逐条复现；本轮改造中途引入「2285 小时」
  回归（分层加载首屏层与默认层不一致），已由 CDP 实测当场发现并修复
