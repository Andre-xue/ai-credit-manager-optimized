# AI 魔方（AI Cube）

AI 魔方是一款本地优先的 **AI 资源管家 + 本机 Agent 工作台**。它管好你在各家 AI 平台的账户、额度、用量和 API Key，并把任务派给本机 Agent 执行；免费优先，费用可见，Key 不出本机明文。

它适合有多个 AI 平台账号和 Key、经常切换模型、想优先消耗免费额度，又希望本机 Agent 能真正干活的人。AI 助手与 AI 工坊是使用层，手机派活、屏幕远程和 Telegram 是延伸层；产品主线始终是“管资源、派 Agent”。

> **仓库**：https://github.com/Andre-xue/ai-credit-manager-optimized
> **下载**：https://github.com/Andre-xue/ai-credit-manager-optimized/releases/latest
> **Docker 版**：`docker compose up -d` → http://localhost:8081

## Docker 版（容器运行）

本项目 Web 版可完全运行在 Docker 容器中，镜像仅约 78 MB（多阶段构建 + nginx）。

```bash
# 方式一：docker compose（推荐）
docker compose up -d --build
# 访问 http://localhost:8081

# 方式二：纯 docker 命令
docker build -t ai-credit-manager:latest .
docker run -d --name ai-credit-manager -p 8081:80 --restart unless-stopped ai-credit-manager:latest
```

- 健康检查：`curl http://localhost:8081/health` 返回 `ok`
- 更新：[见下方"GitHub 实时更新"](#github-实时更新)

> **数据说明**：AI 魔方是本地优先架构。Web/Docker 版的数据保存在浏览器本地存储中，容器本身无状态；桌面端和安卓端使用各自的本地存储与保险箱。启用同步后，同步的是 AppState 与 Key 密文，主密码不会上传到服务器。

## GitHub 实时更新

推送到 `main` 分支后，GitHub Actions 会自动运行构建与单元测试；打 `v*` 标签时会构建桌面安装包、安卓 APK 与更新清单，并发布到 GitHub Releases。

## 一、在我的电脑上运行（最简单）

**前置条件**：安装 Node.js 20 或以上（[https://nodejs.org](https://nodejs.org)，选 LTS 版，一路下一步即可）。只需安装一次。

**Mac 用户**：打开 Finder，进入 `ai-credit-manager` 文件夹，**双击 `start-mac.command`**。
- 首次运行会自动安装依赖（约 1 分钟），随后自动打开浏览器，地址是 `http://localhost:5173`。
- 若提示"无法打开，因为来自身份不明的开发者"：右键该文件 →「打开」→ 弹窗点「打开」即可（仅需一次）。
- 使用完毕后，关闭弹出的终端窗口即停止服务。

**Windows 用户**：进入 `ai-credit-manager` 文件夹，**双击 `start-windows.bat`**，浏览器会自动打开 `http://localhost:5173`。

**手动命令方式**（任意系统，在项目目录打开终端）：

```bash
npm install     # 首次运行需要
npm run dev     # 启动，然后浏览器访问 http://localhost:5173
```

> Web 版数据保存在浏览器本地存储中，同一个浏览器地址访问即可看到之前的数据。清除浏览器站点数据会清空 Web 版记录，重要数据请定期导出备份。

**其他端**：桌面 App、安卓、网页版与微信小程序的构建方式见下方「快速开始」。

### 各平台安装包下载（GitHub Releases）

访问 https://github.com/Andre-xue/ai-credit-manager-optimized/releases/latest 下载最新版本：

| 平台 | 文件格式 | 说明 |
|------|----------|------|
| macOS Apple Silicon | `.dmg` | M1/M2/M3/M4 |
| macOS Intel | `.dmg` | Intel 芯片 |
| Windows | `.msi` / `.exe` | 64 位 |
| Linux | `.AppImage` / `.deb` | 64 位 |
| Android | `.apk` | 发布版 APK，安装时按系统提示允许安装 |

这些包由 GitHub Actions 在多平台 runner 上自动编译，打 `v*` 标签时触发。

**关于 iOS**：Apple 要求所有 iOS 应用必须签名才能在真机安装，签名需要加入 Apple Developer 计划（$99/年）。因此无法提供可直接安装的 IPA。可选方案：
1. **自行编译**（免费）：在有 Xcode 的 Mac 上 `cd android && npx cap add ios && npx cap sync ios && npx cap open ios`，用免费开发者账号签名后安装到自己的设备
2. **TestFlight 分发**：加入开发者计划后走 App Store Connect 分发给测试者
3. **使用 Web 版**：把 `http://localhost:8081`（Docker）或 Pages 线上地址添加到 iPhone 主屏幕，体验接近原生 App


> **定位说明**：AI 魔方管理的是你**自己账户**的资源，并调度你本机已安装的 Agent。它不共享凭证、不绕过平台限额；签到、登录和 Agent 操作以你的授权与各平台规则为准，付费调用默认需要人工放行。

## 核心能力

### 双核一：AI 资源管家

- **Key 管理**：按平台类型管理账户与 API Key；Key 由主密码保险箱加密，查看明文和删除 Key 数据需要验证。邮箱、语音、账号会话等运营凭据使用本机密钥加密，默认不进同步和备份。
- **额度与用量**：额度看板、用量费用和额度日历集中展示剩余额度、消耗速度、重置时间和耗尽提醒。有公开接口的平台自动查询；没有公开接口的平台支持手动录入，或明确标注为本机估算。
- **免费路线与模型探测**：优先使用免费模型和免费额度，失败切换时说明原因；模型能力以真实探测、健康检查和错误原文为准，不把接口错误误报成额度不足。
- **签到中心**：汇总可签到平台、状态和开关，自动签到可逐项关闭；具体规则以各平台实时页面为准。

### 双核二：本机 Agent 工作台

- **检测、安装与启用**：识别 DSH、Antigravity、Codex、Pi、OpenCode、Qwen Code、Kimi Code、Claude Code 等本机 Agent；一键安装只走官方路线，执行前展示命令，安装过程显示已用时、阶段和真实输出。
- **派活与接力**：在任务板把任务派给指定 Agent，可指定执行者与核实者；额度耗尽时按接力链换人续跑。Agent 是通用执行者，可以处理 App 以外的修 bug、调研、整理文件等任务。
- **护栏与结算**：只走免费路线默认开启，绑定付费账户时需要人工放行；文件保险箱会为破坏性改动保留可还原副本；任务结果、耗时、Token 与费用归因可见。
- **远程延伸**：手机工作台可远程派活、看结果和放行；Telegram 机器人可派活和查结果；屏幕远程只走局域网或 Tailscale 直连。

### 使用层：AI 助手与 AI 工坊

- **AI 助手**：默认打开页，支持多会话对话、附件、模型选择、推理等级和语音朗读；选中自有账户时用该账户的 Key 调用，免费路线失败时明示切换原因。
- **AI 工坊**：生图、视频、翻译、文档问答、图库、文件和邮箱等工具按场景组织；桌面专属工具只在桌面端出现，不把桌面模块硬搬到手机端。
- **本地服务**：Ollama、ComfyUI 等本地服务遵循“开关即权威”：打开才启动并进入模型选择，关闭则停止服务，不在后台常驻冒充可用。

### 多端与数据边界

- **桌面端**是完整版；**安卓端**保留核心功能，并承担远程派活与屏幕远程控制；**网页版**主要用于账号登录与 Passkey；**小程序**是成长计划资源包通道，不是完整客户端。
- **本地优先**：主密码不上服务器；云同步只同步 AppState 与 Key 密文。本地模型账户、邮箱凭据、工作台账本、设备级设置等本机数据默认不同步。
- **失败可见**：长操作显示阶段和已用时，不编造百分比；自动切换、降档和协议不兼容都会写明原因，原始错误可查看。

## 项目结构

```
ai-credit-manager/
├── src/                 # 核心应用（React + TS + Vite）
│   ├── core/            # 共享核心：数据模型 / 加密 / 存储 / 适配器 / Agent 调度
│   └── data/providers.ts# 平台与端点目录（官方链接、接口地址、能力标记）
├── miniapp/             # 微信小程序（成长计划资源包通道）
├── desktop/src-tauri/   # 桌面端 Tauri（本地服务、Agent 进程、远程与翻译助手）
└── android/             # 安卓端 Capacitor 工程
```

## 快速开始

### Web 版（可立即运行）

```bash
cd ai-credit-manager
npm install
npm run dev        # 开发预览 http://localhost:5173
npm run build      # 生产构建，产物在 dist/
npm test           # 运行单元测试
```

> 测试覆盖核心逻辑、加密与存储、模型分类与探测、Agent 调度与护栏、远程与屏幕缩放等纯逻辑；桌面 Rust 能力由 CI 构建验证。

### 桌面端（Mac / Windows）

前置：安装 [Rust](https://rustup.rs) 与系统构建工具（macOS: Xcode CLT；Windows: VS Build Tools + WebView2）。

```bash
cd ai-credit-manager/desktop
npm install
npm run tauri dev    # 开发（热更新）
npm run tauri build  # 生成 .dmg / .msi
```

Tauri 配置在 `desktop/src-tauri/tauri.conf.json`，`beforeBuildCommand` 会自动构建前端，无需手动执行。产物位置：

- **macOS**：`desktop/src-tauri/target/release/bundle/macos/*.app`；dmg 在 `bundle/dmg/`（若 Tauri 的 `hdiutil` 脚本在新版 macOS 报错，可手动执行：
  ```bash
  cd desktop/src-tauri/target/release/bundle
  STAGE=/tmp/acm-stage && rm -rf $STAGE && mkdir -p $STAGE
  cp -R "macos/AI Cube.app" "$STAGE/" && ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "AI 魔方" -srcfolder "$STAGE" -ov -format UDZO "AI Cube_aarch64.dmg"
  ```
  ）
- **Windows**：`desktop/src-tauri/target/release/bundle/msi/*.msi`

> **macOS 首次打开提示"无法验证开发者"**：右键 .app →「打开」→ 弹窗点「打开」即可。要彻底消除提示需加入 Apple Developer 计划做签名与公证（可选，不影响本地使用）。
>
> 本机已内置完整图标集（`desktop/src-tauri/icons/`），CSP 已放行内联样式与官方 API 域名；如修改 `tauri.conf.json` 的 `csp`，注意保留 `ipc:` 与 `'unsafe-inline'`，否则界面会白屏或代理失效。

### 安卓端

前置：Android Studio + JDK 17 + Android SDK。

```bash
cd ai-credit-manager/android
npm install
npm run sync         # 构建 Web 并同步到原生工程
npm run open         # 在 Android Studio 打开
npm run build        # 构建 APK
```

### iOS 端

在同一 `android/` 目录的 `package.json` 中追加 `@capacitor/ios`，然后：

```bash
npx cap add ios
npx cap sync ios
npx cap open ios      # 用 Xcode 打开，配置签名后 Archive
```

### 微信小程序

1. 打开微信开发者工具 → 「导入项目」 → 选择 `miniapp/` 目录。
2. 填入你自己的 AppID（或使用测试号）。
3. 编译预览；上传前在 `project.config.json` 中替换为真实 AppID。

> 小程序定位为**成长计划资源包通道**：只承载与 AI 助手和资源包抵扣直接相关的能力，不是桌面/安卓的完整客户端，也不保存 API Key 保险箱。

## 数据来源与边界

| 方式 | 说明 | 适用 |
|------|------|------|
| 官方接口 | 使用你自己的 API Key 调用平台公开接口；余额和用量以平台返回为准 | 支持公开接口的平台 |
| 本机探测 | 桌面端探测本机服务、Agent 命令和模型能力；探测不到就如实显示未检测到 | Ollama、ComfyUI、本机 Agent |
| 手动录入 | 无公开接口时由你查看官方控制台后录入，或使用本机调用估算并明确标注 | 无余额接口的平台 |
| 导入导出 | 支持备份与 CSV 导入导出；导出文件不包含 Key 明文 | 迁移、备份、账单整理 |

边界：AI 魔方只管理你自己的账户、Key 和本机 Agent；不共享凭证、不绕过平台限额、不把付费调用伪装成免费。签到、登录、派活和文件操作都应以你的授权与各平台规则为准；涉及付费账户或破坏性文件操作时，魔方会先停下来让你确认。

## 桌面端本地能力

桌面端通过 Tauri/Rust 提供 Web 版没有的本地能力：

- **本地服务管理**：启动、停止和探测 Ollama、ComfyUI 等本机服务；开关状态与服务实际运行状态保持一致。
- **Agent 进程调度**：解析本机 Agent 命令，注入绑定账户的环境变量，启动无头任务并回传输出；Key 只进入子进程环境，不写入界面和日志。
- **远程与屏幕远程**：配对手机后提供任务远程通道；屏幕远程走局域网或 Tailscale 直连，不经公共中转转发画面。
- **翻译助手**：桌面端提供划词、截图和输入翻译；截图文字由本机 OCR 识别，翻译走你选定的模型或免费路线。
- **网络与更新**：桌面端处理跨域、本地代理、应用更新和系统通知；失败时显示真实原因，不静默降级。

## 用量录入

- **手动录入**：用量与费用页点「手动添加记录」，填写账户、日期、Tokens、估算费用、模型。
- **CSV 导入**：支持表头 `date, account, inputTokens, outputTokens, cost, model`（兼容中文表头），按账户名称自动匹配已有账户；可下载模板。
- **额度录入**：看板卡片点刷新图标，填写总额度、已用、单位与重置日期，带实时进度预览。
- **多格式导入导出**（均在「API Key 管理」页）：
  - **导出**：点「导出」弹窗选择 4 种格式 —— `JSON 完整备份`（可完整导回）、`账户 CSV`、`额度 CSV`、`用量 CSV`。CSV 带 BOM、Excel 可直接打开，文件名带格式与日期。注意区分：`JSON 完整备份`含 Key 加密密文与保险箱盐/校验记录（不含明文、不含主密码），可被离线猜测主密码，须妥善保管；账户/额度/用量 CSV 等普通导出不含密钥材料。
  - **导入**：点「导入」选择文件，自动识别格式（扩展名 + 表头 + 内容，兼容中英文列名）：
    - JSON 备份 → 「合并/覆盖」确认
    - 账户 / 额度 / 用量 CSV → 预览弹窗，确认后追加（不删除已有内容）
    - **第三方 API 服务清单**（数组格式，字段 `name/api/apiBase/note/model/modelCategory/quota/kid`）→ 专用预览弹窗：自动映射平台、`modelCategory` 归一层 `[分类]`、同名多用途自动区分；**密钥用主密码 AES-256-GCM 加密后仅存本机**，明文绝不落盘；空密钥（本地服务）与重名项自动跳过
    - **导出什么格式就能导回什么格式**。

## 安全说明

- API Key 使用主密码派生密钥加密保存；查看明文和删除 Key 数据需要主密码或指纹验证，不使用系统登录密码。
- 主密码不会上传到服务器；启用同步时，服务器保存的是 AppState 与 Key 密文，换设备仍需同一主密码解锁。
- 邮箱凭据、语音配置、账号会话等运营凭据使用本机密钥加密，默认不进同步和备份。
- 完整备份与云同步含 Key 密文、保险箱盐与校验记录（不含明文、主密码不上传），拿到的人可离线猜测主密码：新设/改主密码最短 12 位并有强度提示（存量短密码照常解锁，不强制改），建议用长短语。普通 CSV 导出不含密钥材料。主密码遗忘后无法恢复原保险箱中的 Key，请妥善保存并定期备份。
- 「在这台设备上保持解锁」新用户默认关闭，须在设置里明确打开（存量已在用者升级后保留开启）。保持解锁不等于主密码保护：能以你的本机用户身份读取设备文件的人可恢复 Key 使用能力（看明文/删 Key 仍当场再验）。桌面端托管副本与设备密钥存本机文件（Unix 0600、目录 0700；Windows 靠用户目录 ACL），不使用系统钥匙串以避免自签证书更新后弹系统密码窗；网页版设备密钥在浏览器 localStorage、移动端在应用沙盒存储，边界同理。
- 本机数据恢复镜像（桌面 0600 文件、安卓应用私有存储）含设备密钥与保险箱材料，与密文同级保护：WebView 存储被清后靠镜像恢复运营凭据解密能力；能以你的本机用户身份读取镜像的人可解开本机运营凭据，请勿把镜像文件外发。设备密钥与镜像都丢失时存量登录凭据无法解密，应用会明示重新登录，不会静默生成新密钥。本机状态损坏时自动保存暂停并保留原始副本，可导出、从镜像恢复或确认后重建，不会被空数据覆盖。
- 远程设备令牌、随身桌面密码、本地网关令牌与邮件缓存使用本机设备密钥加密保存（存量明文升级后自动迁移）；账号服务器地址只接受 https（本机回环调试除外），保存前展示完整主机。桌面端写文件只许写你在系统选择框亲自选定的目录、iCloud 同步目录与应用数据目录，旧版选定的保存目录升级后需重新选择一次登记；余额插件拿不到 Key 本体，由宿主代发请求注入。MCP 本地命令首次启动须确认完整命令，每次启动记本机审计日志。
- 生产部署请使用 HTTPS；本地开发使用 localhost。

## 平台目录

平台目录在 `src/data/providers.ts`，覆盖文本、编程、图像、视频、语音、搜索、设计、嵌入、本地服务与自定义端点等类型。新增平台时优先使用官方文档和公开接口；没有公开余额接口的平台应明确标注为手动录入或本机估算。

---

**免责声明**：AI 魔方是个人资源管理与本机 Agent 调度工具，不替代任何平台的官方服务，不承诺获取任何平台奖励。使用时应遵守各平台服务条款，并对自己的账户、Key、付费放行和文件操作负责。
