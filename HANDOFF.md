# aeroflow-sky · 交接状态（HANDOFF.md）

> 跨会话、跨 Harness 的唯一状态凭据。**提交进 git，不要加进 .gitignore。**
> 会话结束 / 换 Harness / 里程碑完成时**覆写**，全文 40 行以内。
> 模板：`D:/dev/docs/templates/HANDOFF.md`

## 当前进度

线上 https://aeroflow-sky.pages.dev（GitHub `x635r/aeroflow-sky`，main = `2f6fb7c`）。
最近一轮深审共修 **11 个缺陷**，其中 8 个属于「界面正常但结论错误」——
包括飞机图层着色器从未编译成功、顺风方向判反、南极极点风矢量反向 180°。

## 已验证通过

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 0 错误（脚本已修，此前 `--noEmit false` 会向 src/ 吐 .js） |
| `npx vitest run` | 199 passed（但 `audit-probe` 6 个 / `windFieldIntegrity` 2 个 it() 零断言） |
| `npx vite build` | 1.66s；JS gzip 239 kB + 风场 3.34 MB |
| CDP 1440×900 实测 | 零 console 错误；剖面风分量带 `bandInsideClip=true` |
| CDP 1366×768 实测 | **湍流面板与测距面板 `display:none`（未修）** |

## 阻塞问题

1. **CAT 口径未重烘焙**：`bake_wind.py` 的极点基底与梯度格距已修，但
   `public/data/wind-*.bin` 仍是旧口径。重烘焙后 `dataQuality.test.ts`
   里若干硬编码期望值需同步更新。
2. **风场 27 天未更新**（cycle 2026-10-31），无任何自动烘焙机制。
3. **机场/航线数据源 OpenFlights 已停更十余年**：PKX / TFU 缺失，
   NAY / HFE / TXL 已关闭仍在库。

## 下一步（按收益排序）

1. 修 761–1400px 区间 `.turb-panel` / `.ruler-panel` 被 `display:none`
   （1366×768 笔记本首当其冲，CAT 预警完全不可达）
2. 重烘焙风场，并验证极点行与 88.5° 行矢量夹角 < 5°
3. 风场按帧 Range 加载（定长 233,288 B/帧，首屏可从 3.34 MB 降到 228 KB）
4. `planning` 状态只写不读，推演 85 ms 期间无任何加载反馈
5. 无 ErrorBoundary / 无 URL 深链接 / 无 localStorage / 无 favicon

## 上次会话

- 日期：2026-11-28
- Harness / 模型：ZCode · deepseek-v4.1-flash
- 备注：单子代理深审 + 主代理独立验证；子代理 6 条关键指控全部复现并修复
