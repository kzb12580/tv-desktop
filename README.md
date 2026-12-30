# TV Desktop

基于 **Tauri 2 + Rust + React** 重构的 **Windows 本地桌面端影视聚合播放器**（原名 `VPSMoonTV Desktop`），彻底脱离 VPS、Docker 与 Redis，开箱即用。

> [!IMPORTANT]
> **免责声明**：本项目仅提供聚合检索与本地播放框架，**不内置、不提供、不存储任何受版权保护的第三方视频资源**。所有视频源订阅链接与接口均由用户自行导入或配置，请遵守当地法律法规。

---

## 核心特性

- **纯本地 Rust 引擎（零 VPS / 零 Docker / 零 Redis）**
  - `tokio` + `reqwest`（`rustls`）多源并发流式聚合搜索，搜索结果实时推送到界面，支持随时停止并自动取消过期请求。
  - **SQLite 本地持久化**（`rusqlite` bundled，零外部 DLL 依赖）：自动保存观看进度、收藏片单、搜索历史、片头片尾跳过设置与视频源列表。
- **智能代理与自动检测**
  - 拉取订阅源、豆瓣、Bangumi 与海报时支持三种模式：**自动检测代理（推荐）** / **强制直连** / **自定义代理（HTTP / SOCKS5）**。
  - 自动检测顺序：Windows 系统代理（注册表） → 环境变量（`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`） → 常见本地代理端口（`7890` / `7897` / `10809` / `10808` 等）。
  - 自动模式下采用「**直连优先，超时/失败自动回退代理**」；视频播放默认直连（不浪费代理流量），也可按需开启「视频流也走代理」。
- **内置本地安全转发（`axum`）**
  - 软件启动时自动在 `127.0.0.1` 随机端口启动轻量转发服务，仅允许本机 WebView 来源与随机会话 token 访问。
  - 自动代理并改写 `m3u8` / `#EXT-X-MAP` / `#EXT-X-KEY` / 分片（支持 `Range` 拖动）与豆瓣/Bangumi 海报 `Referer`，解决浏览器 CORS 与防盗链问题；内建 SSRF 内网地址与 DNS TTL 缓存拦截。
- **源健康监控与脏源清理**
  - 内置源健康度熔断器（连续失败 3 次自动冷却 `5 → 15 → 30` 分钟，不删源）。
  - 支持订阅 URL（兼容 LunaTV / MoonTV / VPSMoonTV `api_site` JSON 格式）、本地 `.json` 导入、手动增删改，合并更新时保留已有禁用状态。
  - 内置 **假搜索源检测（`wd=` 随机词验证）**，一键识别并批量禁用忽略搜索关键词、乱吐全库数据的脏源。
- **默认开启成人内容过滤**
  - 默认屏蔽显式 `is_adult: true` 及常见成人源命名/域名，同时对分类名执行大小写不敏感过滤；可在设置页一键切换。
- **无直播分类**
  - 已彻底移除卡顿且难维护的电视直播分类。

---

## 下载与使用

前往 [GitHub Releases](https://github.com/kzb12580/tv-desktop/releases) 下载最新 Windows 安装包：

- `TV Desktop_*_x64-setup.exe`（NSIS 安装器，推荐，支持简体中文，默认当前用户安装）
- `TV Desktop_*_x64_en-US.msi`（MSI 安装包）

> 若系统提示缺少 WebView2 Runtime（Win10 早期版本），安装器会自动引导或可前往微软官网下载 Evergreen Runtime；Windows 11 已自带。

首次打开后：
1. 进入左侧「**设置与源**」；
2. 粘贴兼容 `api_site` 格式的订阅 JSON 地址点击「**拉取并合并**」（或点击「**导入 JSON**」导入本地文件）；
3. 推荐点击一次「**检测假搜索源 (wd=)**」与「**一键测活**」；
4. 返回首页或搜索页即可开始流式聚合检索与播放。

---

## 本地开发与构建

### 环境要求
- Node.js 20+
- Rust stable（MSVC toolchain）
- Visual Studio 2022 Build Tools（C++ 桌面开发）
- Microsoft Edge WebView2 Runtime

### 常用命令

```bash
# 安装前端依赖
npm install

# 前端类型检查与构建
npm run build

# 运行 Rust 后端单元测试
cd src-tauri && cargo test

# 启动桌面端开发模式
npm run tauri dev

# 构建 Windows 安装包（NSIS + MSI）
npm run tauri build
```

---

## 原作者致谢与开源协议

本项目基于以下开源项目衍生与重构，特此向原作者致谢：

- **上游原始项目**：[MoonTechLab/LunaTV (MoonTV)](https://github.com/MoonTechLab/LunaTV)
- **VPS 加固衍生版本**：`VPSMoonTV`（优化了源健康熔断、SSRF 防护、成人源过滤与假搜索源拦截）
- **本仓库主要改造**：使用 Tauri 2 + Rust 全面重构后端与本地存储（SQLite），引入智能代理自动检测与回退、内置 `axum` 安全中转、移除 Docker/Redis/多用户登录/电视直播模块，并配置 GitHub Actions 自动构建 Windows 安装包。

本仓库继续遵循 **[CC BY-NC-SA 4.0](./LICENSE)** 开源协议（署名-非商业性使用-相同方式共享 4.0 国际）。
