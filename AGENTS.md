# aeroflow-sky · 项目规范（L3）

> 由 `D:/dev/docs/templates/project-AGENTS.md` 生成。ZCode / dsh / Kimi Code 进入本目录会自动加载。
> 工作区级规范见 `D:/dev/AGENTS.md` —— 进入本目录后**不会**自动加载，所以下面必须能独立看懂。
> 只写这个项目特有、别处查不到的事。

## 这是什么

全球高空急流与跨洋航线借风推演器：用 NOAA GFS 真实风场 + GPU 粒子，演示同机型同航线向东 5h22m、向西 6h32m 的差异。

## 构建与运行

```powershell
# 无外网：依赖已在本机，不要联网重装
npm run dev        # 本地开发
npm run build      # 生产构建
```

## 技术栈与目录

| 路径 | 内容 |
| --- | --- |
| `src/` | 渲染与推演 |
| `functions/` | Cloudflare Functions |
| `scripts/bake_wind.py` | 风场数据烘焙（Python） |
| `scripts/bake_data.mjs` | 数据打包 |
| `tests/` | 测试 |
| `tools/` | 构建脚本 |

## 这个项目的坑

| 症状 | 原因 | 绕行 |
| --- | --- | --- |
| `npm install` 卡住或报 `Connection was reset` | 本机无外网 | 依赖已在 `node_modules/`，**不要删、不要重装** |
| `.ps1` 报语法错误 / 中文乱码 | PowerShell 5.1 把无 BOM 的 UTF-8 当 GBK | 含中文的 `.ps1` 必须存成 UTF-8 **带 BOM** |
| `npm.ps1 cannot be loaded` | 执行策略是 Restricted | 用 `npm.cmd`，或 `-ExecutionPolicy Bypass` |
| 风场数据缺失 / 图上是空的 | 烘焙产物不入库，需重新生成 | `npm run bake:wind` 再 `npm run bake:data`（需原始数据） |

## 跨项目依赖

- 无（本项目不引用其它项目的源码或数据）

## 接力

会话结束前按 `D:/dev/docs/templates/HANDOFF.md` 覆写本项目的 `HANDOFF.md`。
