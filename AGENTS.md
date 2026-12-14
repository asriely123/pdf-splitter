# AGENTS.md — 项目工作指引

本文件是本项目的最高层工作说明，接手或维护本项目的开发者与 AI Agent 应先阅读本文件。

## 项目简介

「PDF分页器」是一款 Windows 免安装单文件桌面工具（Electron + 原生 HTML/CSS/JS + 内置 `qpdf`）。支持拖入或选择 PDF，按手动填写的起止页码自由增删 1–10 段并可选自定义文件名，切分输出无水印 PDF，支持「能看不能复制打印」的受限 PDF 与密码保护 PDF。

## 项目文档

1. [README.md](README.md) — 项目概况、目录结构与常用命令
2. [docs/design-and-architecture.md](docs/design-and-architecture.md) — 需求边界、技术架构、IPC 契约、qpdf 集成与 UI 设计规范
3. [docs/testing.md](docs/testing.md) — 自动化测试与发版手工验收清单
4. [docs/使用说明.md](docs/使用说明.md) — 面向最终用户的中文使用说明
5. [devlog/DEVLOG.md](devlog/DEVLOG.md) — 关键里程碑与重要技术决策日志

## 核心工作约束

- **安全与进程隔离**：渲染进程保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，仅通过 [preload.js](preload.js) 白名单通道通信；主进程继续拦截外部导航/弹窗，并对 `shell:open-folder` / `shell:open-path` 强制路径白名单校验。
- **PDF 引擎与密码安全**：所有 PDF 处理由主进程经 [lib/qpdf.js](lib/qpdf.js) 调用内置 `qpdf` 完成；密码仅驻留内存并通过 `--password-file=-` 经 stdin 传入，严禁写入磁盘、日志、临时文件或命令行明文；切分输出保持 `--decrypt` 解除限制。
- **UI 规范**：界面保持淡粉色可爱风格，颜色与阴影统一复用 [renderer/style.css](renderer/style.css) `:root` 设计 Token，禁止在组件样式中硬编码散落色值。
- **编码与验证**：保持简洁直接（KISS/YAGNI），不引入不必要的前端框架或构建链；涉及逻辑或打包改动后需执行 `node --check`、`npm test` 及必要的实机验证，并同步更新 [devlog/DEVLOG.md](devlog/DEVLOG.md) 与相关文档。
- **文风与 Git 规范**：中文引号统一使用「」和『』；分支使用 `codex/` 前缀；提交信息使用中文，格式为 `类型: 简述`（`feat` / `fix` / `refactor` / `docs` / `chore`）；破坏性文件操作前先确认。
