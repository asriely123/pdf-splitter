# 架构与设计规范

本文档汇总「PDF分页器」的需求边界、技术架构、IPC 契约、`qpdf` 集成细节及 UI 设计规范，作为项目的单一事实来源。

---

## 1. 产品定位与功能边界

### 核心需求
- **目标用户**：Windows 10/11（64 位）普通桌面用户，交付双击即用的便携式单文件 exe，全程中文离线运行。
- **核心能力**：
  - 点击或全窗口拖入导入单本 PDF，自动读取总页数；
  - 自由增删分段（最少 1 段、默认 1 段、最多 10 段），允许部分导出、跳页与区间重叠；
  - 每段手动填写「起始页」「结束页」与可选输出文件名，前端与主进程双重校验；
  - 支持免密码切分受限（禁止复制/打印）PDF 并解除限制，支持带打开密码 PDF 的弹窗验证与解密切分；
  - 默认输出到原 PDF 同目录「原文件名_分页结果」，支持自定义目录与恢复默认；重名自动追加 `_2`、`_3`。

### 明确不做
- 不批量同时处理多本 PDF；
- 不做页面缩略图预览；
- 不保留原 PDF 书签/目录；
- 不做合并、压缩、重新加密或联网功能。

---

## 2. 进程架构与安全基线

```text
渲染进程 (renderer/index.html, style.css, app.js)
  │  单一数据源状态机、表单交互、全窗口拖放、响应式 UI
  │  仅通过 window.pdfTool（contextBridge 白名单）通信
  ▼
preload.js（contextIsolation: true, nodeIntegration: false, sandbox: true）
  ▼
主进程 (main.js)
  │  单实例锁、外部导航/弹窗拦截、窗口控制、文件对话框
  │  切分互斥锁、真实总页数二次校验、输出路径白名单守卫
  ▼
核心纯 Node 模块 (lib/)
  ├── lib/qpdf.js          # qpdf 异步子进程调用、stdin 传密码、错误分类、命名安全化
  ├── lib/segment-rules.js # 分段数量、页码范围与自定义文件名纯函数校验
  └── lib/main-helpers.js  # 打开路径白名单守卫与中文错误映射
  ▼
内置 PDF 引擎 (vendor/qpdf/qpdf.exe)
```

### 安全基线
1. 窗口开启 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，CSP 严格限制 `script-src 'self'`。
2. 拦截 `will-navigate`、`will-redirect` 与 `setWindowOpenHandler`，防止拖入文件到任意区域时发生页面跳转。
3. 开启 `app.requestSingleInstanceLock()`，重复启动时唤醒已有窗口。
4. PDF 密码仅驻留内存，通过 `--password-file=-` 经 `stdin` 传给 `qpdf`，不写入磁盘、日志或进程命令行参数。
5. `shell:open-folder` 与 `shell:open-path` 受 `createOpenPathGuard()` 约束，仅放行最近一次切分记录的输出目录与输出文件。

---

## 3. IPC 通道契约

| 通道 | 方向 | 参数 | 返回 / 负载 |
| --- | --- | --- | --- |
| `window:minimize` | 渲染→主 (`send`) | 无 | 无 |
| `window:toggle-maximize` | 渲染→主 (`send`) | 无 | 无 |
| `window:is-maximized` | 渲染→主 (`invoke`) | 无 | `boolean` |
| `window:maximized-change` | 主→渲染 (事件) | — | `boolean` |
| `window:close` | 渲染→主 (`send`) | 无 | 无 |
| `dialog:select-pdf` | 渲染→主 (`invoke`) | 无 | `{ ok: true, filePath, fileName }` 或 `{ ok: false, canceled: true }` |
| `dialog:choose-output` | 渲染→主 (`invoke`) | 无 | `{ ok: true, dir }` 或 `{ ok: false, canceled: true }` |
| `pdf:inspect` | 渲染→主 (`invoke`) | `{ filePath, password? }` | `{ ok: true, fileName, pageCount }` 或 `{ ok: false, needPassword, error }` |
| `pdf:split` | 渲染→主 (`invoke`) | `{ filePath, password?, outputDir?, segments: [{ start, end, name? }] }` | `{ ok: true, files: [{ path, label }], outputDir }` 或 `{ ok: false, error, index?, needPassword? }` |
| `pdf:split-progress` | 主→渲染 (事件) | — | `{ index, total, label, status }`（`processing` / `done` / `error`） |
| `shell:open-folder` | 渲染→主 (`invoke`) | `dir: string` | `{ ok: boolean, error? }` |
| `shell:open-path` | 渲染→主 (`invoke`) | `target: string` | `{ ok: boolean, error? }` |

---

## 4. qpdf 集成与版本锁定

### 版本锁定
- **Electron**：`43.3.0`
- **electron-builder**：`26.15.3`（portable x64 单文件目标，产物输出到 `release/PDF分页器.exe`）
- **qpdf**：`12.3.2`（mingw64 构建，Apache 2.0 许可），运行文件含 `qpdf.exe` 与 4 个运行时 DLL

### 路径解析
- 开发模式：`<项目根>/vendor/qpdf/qpdf.exe`
- 打包模式：`<process.resourcesPath>/vendor/qpdf/qpdf.exe`（经 `extraResources` 随包分发）

### 命令与边界处理
- **读取页数**：`qpdf [--password-file=-] --show-npages <absInputPath>`
- **解密切分**：`qpdf [--password-file=-] --decrypt <absInputPath> --pages . <start>-<end> -- <absOutputPath>`
- **关键防线**：
  - 输入与输出路径统一经 `resolveSafeFilePath()` 转为绝对路径，防止以 `-` 或 `@` 开头的文件名被 `qpdf` 误解析为参数或参数文件；
  - 兼容 `qpdf` 退出码 `0`（完全成功）与 `3`（有警告但成功），并核验输出文件确实落盘；
  - `classifyQpdfError()` 区分 `timeout`、`need-password`、`page-out-of-range`、`file-not-found`、`no-permission`、`file-in-use`、`corrupt-pdf` 与 `qpdf-failed`。

### 输出目录与命名规则
- 默认输出目录：原 PDF 同目录下 `<原文件基础名>_分页结果/`（基础名上限 60 字符）。
- 自定义文件名留空：`<原文件基础名>_第N段_第X-Y页.pdf`。
- 自定义文件名非空：自动清理首尾空白、尾部多余句点及重复 `.pdf` 后缀，将 Windows 非法字符与控制字符替换为 `_`，上限 100 字符；截断后二次清理尾部空格/句点并规避 Windows 设备保留名（如 `CON` → `CON_`，`CON.v1` → `CON_.v1`）。
- 重名保护：目标文件已存在时自动追加 `_2`、`_3` 递增序号，不覆盖已有文件。

---

## 5. UI 设计规范

### 设计关键词
淡粉、可爱、柔和、圆润、轻盈——像草莓牛奶蛋糕般干净不腻，同时保持清晰可读的文字对比度与高效的桌面端信息密度。

### 核心设计 Token（`renderer/style.css` `:root`）

| Token | 色值 | 用途 |
| --- | --- | --- |
| `--pink-bg` | `#FFF5F9` | 窗口底色、固定底栏底色 |
| `--pink-card` | `#FFEAF2` | 拖拽区底色、页数徽章、`.pdf` 后缀底色 |
| `--pink-border` | `#FFD3E3` | 卡片边框、分隔线、输入框边框 |
| `--pink-accent` | `#F4A0C0` | 主按钮渐变起点、段号徽章、虚线边框 |
| `--pink-deep` | `#E57CA6` | 主按钮渐变终点、强调文案、聚焦态 |
| `--ink` | `#6B4557` | 主文字 |
| `--ink-soft` | `#7E5B6C` | 次要说明、标签、占位与图标默认色（粉底满足 WCAG AA 对比度） |
| `--success` / `--success-deep` | `#7FBF9D` / `#3E7F5E` | 完成图标、绿色结果卡片与打开按钮 |
| `--error` | `#E36B8C` | 校验错误、删除悬停、关闭按钮悬停、失败进度 |

所有派生底色、焦点环（`--focus-ring`）与阴影层级均定义于 `:root`，组件内禁止硬编码散落色值。

### 布局与交互规范
- **窗口**：默认 `900×680`，最小 `760×560`，无边框自定义 46px 标题栏（左侧淡粉双页图标 + 应用名，右侧最小化 / 最大化还原 / 关闭三键）。
- **首屏聚焦**：未导入时展示圆角虚线拖拽区（白色圆底上传图标）；导入成功后自动收起拖拽区，顶部置顶紧凑文件信息条，首屏直达分段列表；此时拖入文件弹出全窗口淡粉提示浮层「松开即可更换 PDF」。
- **分段卡片**：
  - 宽屏（`>= 800px`）采用紧凑单行网格：「段号徽章 + 起始页至结束页（等宽数字）+ 可选文件名(.pdf) + 状态 + 垃圾桶删除键」；
  - 窄屏（`< 800px`）自动将文件名输入框折为第二行，确保最小尺寸下无水平溢出；
  - 错误提示紧贴卡片底边左对齐显示；点击「＋ 添加一段」若上一段未到末页自动预填 `上一段结束页 + 1` 并聚焦结束页。
- **固定底部操作栏**：左侧显示分段数与输出位置摘要（切分时平滑切换为圆角粉色渐变进度条与状态文字），右侧放置主按钮「开始切分」。
- **结果卡片**：浅绿底色，标题栏左侧显示「切分完成」与文件数量徽章，右侧放置绿色次按钮「打开输出文件夹」；列表项支持选中复制文件名并提供显式「打开」按钮。
- **弹窗与 Toast**：密码弹窗居中展示，支持眼睛/闭眼切换、回车提交、`Esc` 取消、提交中防连点及红底抖动错误提示；Toast 固定于底栏上方 `bottom: 88px`，采用独立居中动画避免水平跳变，且切分或打开密码框前自动清除残留提示。
- **动效与可访问性**：过渡仅针对明确属性（不使用 `transition: all`），为所有可交互控件提供柔和 `:focus-visible` 外环，并完整遵循 `prefers-reduced-motion: reduce`。
