# Oris — Xime 云端语音识别插件（多引擎）

**Oris** 是一款**非官方第三方 Xime 语音识别插件**（`.xipk`），与宿主项目 [`ximeiorg/Xime`](https://github.com/ximeiorg/Xime) 官方无任何关联。内置 **豆包、千问、讯飞、百度** 四种云端语音识别引擎，**无需用户自行申请或填写商业 API 密钥（插件内置第三方客户端接入参数，以非官方方式调用云端语音接口）**，可在插件设置页一键切换。

> **重要合规与风险提示**
>
> 本项目为**非官方第三方插件**，采用非官方通信协议与内置第三方客户端接入参数，**可能违反对应云服务提供方的服务条款，存在随时失效、限流或限制风险，请自行评估后仅用于个人学习与非商业自用**。严禁用于任何商业用途，详见 [LICENSE](LICENSE) 与 [SECURITY.md](SECURITY.md)。

---

## 功能特点

- **开箱即用**：无需用户自行申请或填写商业 API 密钥，安装并在宿主内完成网络域名授权后即可使用。
- **4 大云端引擎自由切换**：
  - **豆包（云端 API，默认）**：WSS + Protobuf，原生 16kHz PCM 实时流式传输，支持实时预览（partial）、二遍精修与标点，自动匿名设备注册与缓存；握手阶段连接异常时自动更换设备标识并保留预缓冲重连一次。
  - **千问（云端 API）**：WSS + Protobuf + AES-128-CBC + HMAC-SHA1，原生 16kHz PCM 实时流式识别。
  - **讯飞（云端 API）**：IAT WebSocket + HMAC-SHA256 + RFC 1123 GMT，原生 16kHz PCM 实时流式识别，支持 `wpgs` 动态修正。
  - **百度（云端 API）**：HTTP 并发双 POST（`/v2/down` + `/v2/up`）+ `0x05` 纯 PCM 帧 + gzip `u{` 首包，**松手后一次性批处理提交识别**（约 0.5–1.5s 返回）；单次录音缓冲上限约 **30 秒**（超出时将从开头自动截断较早音频）。
- **文字格式与后处理（可选，默认保持原样）**：
  - 标点展示：`保留所有标点` / `句末不加句号`（只去掉结尾句号，保留问号、感叹号）/ `句末不加标点`
  - 短句去标点：默认 `0` 不启用；设为正整数 `n` 时整句 `≤ n` 字自动去掉句末标点（适合“好的。”“收到。”等短回复）
  - 豆包智能文字整理（默认关闭，HTTPS 超时 2000ms，失败静默回退原文）
  - 热词替换：`原文 -> 替换为`（每行一条，支持 `\s`、`\t`、`\n`、`\0` 转义与忽略词间标点匹配）
  - > **Xime 宿主配合说明（Xime `v3.6.0+`）**：若启用「句末不加句号 / 句末不加标点 / 短句去标点」，请先在 Xime **设置 → 语音转文本** 中关闭 **「语音结尾自动补标点」**（该开关默认开启），否则宿主会在上屏前重新补回句末标点。
- **防竞态与短语音保护**：支持握手前音频预缓冲（`prebuffer`）与快速松手延迟结束（`stopPending`），以及基于 `sessionToken` 的迟到回调隔离。

---

## 数据流向与隐私说明

启用本插件后，您的语音音频与必要的会话/设备参数会通过 Xime 宿主网络能力直接发送至所选云服务提供方：

| 引擎 / 功能 | 发送内容 | 目标域名 | 协议与说明 |
| :--- | :--- | :--- | :--- |
| 豆包设备注册 | 模拟 Android 设备画像与随机 UUID | `log-klink.zijieapi.com` | HTTPS（用于匿名注册与缓存 `did`） |
| 豆包语音识别 | 16kHz PCM 麦克风录音流 + 注册 `did` | `frontier-audio-ime-ws.doubao.com` | WSS（实时流式识别） |
| 千问语音识别 | 16kHz PCM 麦克风录音流 + 本地生成 `XM...` 设备标识 | `voice-input.qianwen.com` | WSS（实时流式识别） |
| 讯飞语音识别 | 16kHz PCM 麦克风录音流 | `100ime-iat-api.xfyun.cn` | WSS（实时流式识别） |
| 百度语音识别 | 16kHz PCM 麦克风录音流 + 本地生成 `cuid` + 固定客户端遥测帧（`realtime-log`） | `vse.baidu.com` | HTTPS（松手后批处理上传，单次上限约 30 秒） |
| 豆包智能文字整理（默认关闭，可选） | **识别结果文本二次上传** | `ime.oceancloudapi.com` | HTTPS（超时 2000ms，失败回退原文） |

- **隐私与留存提示**：各云服务提供方对上传音频与文本的留存、处理策略不受本插件控制；**不建议在录入密码、隐私密钥或高度机密信息时使用云端语音识别**。
- **设备标识采集边界**：上述 `did`、`utdid`（`XM...`）与 `cuid` 均为匿名注册或本地随机生成，**不采集**用户的真实系统 IMEI 或硬件序列号。

---

## 安装、兼容性与域名授权

### 兼容性说明

- **最低宿主版本**：`minHostVersion: 3.0.0`
- **已验证目标平台与宿主版本**：**Android Xime `v3.6.0`**（桌面端宿主平台尚未实测，故 `manifest.json` 仅声明 `["android"]`）。

### 安装与授权步骤

1. 从 GitHub [Releases](https://github.com/gurglegift/oris-xime-cloud-voice-asr/releases) 下载 `cloud-voice-asr-<version>.xipk`（Release 页面随 `.xipk` 一并附带 `LICENSE` 全文；亦可在本地构建生成）并传至设备。
2. 打开 Xime（`v3.0.0+`），进入 **设置 → 插件管理 → 从文件安装插件**，选择 `.xipk` 文件导入并启用。
3. 进入 **设置 → 语音转文本**，关闭「使用本地识别」，选择 **「Oris」**。
4. 在插件详情页完成 **网络域名授权**（插件在 `manifest.json` 中声明了以下 6 个白名单域名）：
   - `log-klink.zijieapi.com`（豆包匿名设备注册）
   - `frontier-audio-ime-ws.doubao.com`（豆包语音识别 WSS）
   - `voice-input.qianwen.com`（千问语音识别 WSS）
   - `100ime-iat-api.xfyun.cn`（讯飞语音识别 WSS）
   - `vse.baidu.com`（百度语音识别 HTTPS）
   - `ime.oceancloudapi.com`（可选：豆包智能文字整理 HTTPS）

### 项目沿革与旧插件 ID 废弃说明

- 本项目早期 `1.0.x` 版本曾于本仓库以插件 ID `com.xime.plugin.cloud_voice_asr` 发布。
- 因该 ID 含有受保护的品牌词 `xime`，容易与官方命名空间产生混淆，自 `2.0.0` 起插件更名为 **Oris** 并全面迁移至独立第三方插件 ID `oris.cloud_voice_asr`，同时**正式声明旧 ID `com.xime.plugin.cloud_voice_asr` 已废弃且不再复用**。
- 从 `1.0.x` 升级的用户，Xime 会将新版识别为独立插件，请先手动卸载旧版，再安装新版并重新授予上述 6 个域名权限与配置选项。

---

## 设备标识缓存与重置说明

豆包（`did`）、千问（`utdid`）与百度（`cuid`）会自动生成或注册匿名设备标识并持久化缓存在插件配置中：

- **查看当前设备标识**：在插件设置页「故障排查」分组点击 **「查看当前设备标识」**，同时该按钮下方的 `helpText` 也会直接展示脱敏摘要及最近一次变更记录——即使未来 Xime 宿主调整按钮返回值提示方式，仍可在设置页直接查看。
- **手动重置设备标识**：如遇某引擎连接或会话初始化异常，可在设置页点击 **「重置缓存设备标识」**（带二次确认弹窗），确认后插件会清除旧标识，下次开始录音时自动分配新标识。
- **豆包握手异常自动重连**：若豆包在建立会话握手阶段连接异常，插件会自动清除旧 `did`、重新注册新 `did` 并保留预缓冲音频重连一次，同时在日志、设置页摘要与「识别引擎」说明文本中留痕记录。
- **风险提示**：**频繁重置或自动更换设备标识可能违反对应云服务提供方的服务条款，并导致限流、限制或封禁风险**，请仅在确实遇到连接或初始化异常时谨慎使用。

---

## 本地构建、跨平台支持与测试

本项目支持 **Windows / macOS / Linux** 跨平台本地构建与验证（Node.js 脚本 `scripts/setup-xipm.mjs` 与 `scripts/build-and-pack.mjs`，Windows 亦保留 `scripts/*.ps1` 包装脚本），并配有覆盖 **Ubuntu / Windows / macOS** 三平台的 GitHub Actions 跨平台 CI（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）。

### 工具链来源、校验与许可边界

- `scripts/setup-xipm.mjs` 从 [`ximeiorg/Xime`](https://github.com/ximeiorg/Xime) 正式版 `v3.6.0` Release 下载 `xipm-0.2.0` CLI，并内置 5 个平台归档的官方 GitHub Release SHA-256 校验值：
  - `x86_64-pc-windows-msvc` / `x86_64-unknown-linux-gnu` / `aarch64-unknown-linux-gnu` / `x86_64-apple-darwin` / `aarch64-apple-darwin`
- **本地自编译回退路径**：若官方二进制不可用或需在非预编译架构上运行，可自行克隆 `ximeiorg/Xime` 仓库源码，在 `tools/xime-plugin` 目录执行 `cargo build --release`，并将生成的 `xipm` 可执行文件放入 `.tools/`（或指定给构建工具链使用）。
- **TypeScript 版本锁定**：`scripts/build-and-pack.mjs` 中的类型检查固定使用 `typescript@7.0.2`，避免 TypeScript 发布新大版本时引起本地或 CI 检查结果漂移。
- **GPL-3.0 工具链不传染说明**：`xipm` 源码遵循 GPL-3.0 协议；本项目**仅在构建与测试期使用 `xipm` 工具链执行校验、编译与打包，不构成对本插件源代码或输出 `.xipk` 产物的 GPL 传染**。此外，`plugins/cloud-voice-asr/xime-plugin.d.ts` 仅在本地执行 `setup` 时通过 `xipm init` 临时提取用于 TypeScript 编译期类型检查，已列入 `.gitignore`，不会随 Git 仓库或 `.xipk` 安装包分发。

### 一键构建与测试命令

在仓库根目录执行：

```bash
# 1. 下载官方 xipm 0.2.0 至 .tools/，校验 SHA-256，并在本地提取 plugins/cloud-voice-asr/xime-plugin.d.ts
npm run setup

# 2. 一键执行 check / typecheck / build / audit:api / test / pack，输出 dist/cloud-voice-asr-<version>.xipk
npm run package
```

Windows PowerShell 包装命令（可选）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-xipm.ps1
powershell -ExecutionPolicy Bypass -File scripts/build-and-pack.ps1
```

分步执行（跨平台脚本）：

```bash
node scripts/setup-xipm.mjs
npm run check
npm run typecheck
npm run build
npm run audit:api
npm run test
npm run pack
```

### 实网冒烟测试（高隐私警示）

```bash
node scripts/live-smoke.mjs <path-to-16khz-mono-pcm.wav>
```

> **实网测试警示**：`scripts/live-smoke.mjs` 会使用插件内置的第三方客户端接入参数，向 **豆包、千问、讯飞、百度** 4 家云端服务接口**真实上传您指定的 WAV 音频文件**，并校验 `manifest.json` 网络域名白名单覆盖情况。**请勿传入包含任何个人隐私、身份信息或敏感内容的录音文件**。

### 跟进 Xime 宿主 / 工具链更新步骤

当宿主 `ximeiorg/Xime` 发布新版并更新 `xipm` 或插件 SDK 类型定义时，可按以下 4 步同步适配：

1. **核对新版资产与校验值**：前往 `ximeiorg/Xime` 新版 Release 页面，核对各平台 `xipm` 归档文件名及对应的 SHA-256 校验值；
2. **更新工具链配置**：更新 `scripts/setup-xipm.mjs` 中的版本常量、Release Tag 与 5 平台 SHA-256 校验表；
3. **强制重新提取类型定义**：运行 `node scripts/setup-xipm.mjs --force-dts`，重新生成本地 `plugins/cloud-voice-asr/xime-plugin.d.ts`；
4. **全量验证与打包**：运行 `npm run package`，确认 `check`、`typecheck`、`build`、`audit:api`、`test`、`pack` 全量通过。

---

## 项目结构

```text
.
├── .gitignore                         # 忽略 .tools/、build/、dist/ 与本地提取的 xime-plugin.d.ts
├── .github/
│   └── workflows/
│       └── ci.yml                     # GitHub Actions 跨平台 CI（Ubuntu / Windows / macOS 校验、类型检查、API 审计、单测与打包）
├── LICENSE                            # 自定义非商用许可协议（Non-Commercial License）
├── SECURITY.md                        # 安全漏洞上报、内置参数合规说明与权利方移除渠道
├── CONTRIBUTING.md                    # 贡献指南、净室/沙箱隔离红线与本地验证清单
├── README.md                          # 项目文档
├── package.json                       # 跨平台构建、审计、单测与冒烟脚本（零运行时依赖）
├── scripts/
│   ├── setup-xipm.mjs                 # 跨平台下载 xipm-0.2.0、SHA-256 校验并提取 xime-plugin.d.ts
│   ├── build-and-pack.mjs             # 跨平台一键 check / typecheck / build / audit:api / test / pack
│   ├── setup-xipm.ps1                 # Windows PowerShell 安装包装脚本
│   ├── build-and-pack.ps1             # Windows PowerShell 打包包装脚本
│   └── live-smoke.mjs                 # 零依赖 Node 实网音频冒烟与域名白名单校验脚本
└── plugins/
    └── cloud-voice-asr/
        ├── manifest.json              # 插件清单与 6 个网络域名白名单
        ├── tsconfig.json              # TypeScript ES2020 strict 配置
        ├── xime-plugin.d.ts           # 本地由 setup 脚本临时提取，已加入 .gitignore
        ├── main.ts                    # 插件入口、会话防竞态与设置表单
        ├── main.test.ts               # QuickJS 沙箱单元测试套件
        └── libs/
            ├── types.ts               # 公共类型定义
            ├── bytes.ts               # 字节工具、RFC 3986 编码与 RFC 1123 时间格式化
            ├── wire.ts                # 轻量 Protobuf 线格式编解码（BigInt 安全）
            ├── aes128.ts              # 纯 TS AES-128-CBC + PKCS7
            ├── text-format.ts         # 标点展示、短句去标点、热词替换与豆包文字整理
            └── engines/
                ├── doubao.ts          # 豆包云端 API（PCM 流式）
                ├── qwen.ts            # 千问云端 API（PCM 流式）
                ├── ifly.ts            # 讯飞云端 API（PCM 流式 + wpgs）
                └── baidu.ts           # 百度云端 API（0x05 PCM + 并发双 POST，上限约 30 秒）
```

---

## 已知限制

- **不支持微信输入法引擎**：服务端仅接受 Opus（`fmt=5`）音频流，Xime QuickJS 沙箱无法加载原生 `libopus` 或 WASM。
- **不提供「空格代替标点」**：Xime 宿主文本规范化逻辑会折叠汉字之间的普通空格。
- **滑动发送兜底提交**：流式识别过程中若未松手直接滑动发送，或松手超过宿主收尾超时兜底提交，宿主会直接提交未经过最终后处理的预览文本。
- **百度引擎单次录音时长上限**：百度引擎采用松手后批处理上传，受内存缓冲与单次请求体限制，单次最长保留约 **30 秒**录音（`16kHz * 2B * 30s`），超出部分将从开头自动截断。

---

## 商标声明、致谢、许可证与免责声明

### 商标声明

- 根据 [`ximeiorg/Xime`](https://github.com/ximeiorg/Xime) 仓库的 `TRADEMARKS.md` 声明，**`"Xime"`** 为 Kingz Cheung / Xime 项目的受保护品牌资产。
- 本仓库标题、仓库名及文档中出现 `"Xime"` 仅用于客观说明所兼容的目标宿主环境（Nominative Fair Use），不代表任何官方认可、合作或隶属关系；本插件 ID 采用 `oris.cloud_voice_asr` 亦为严格避让官方命名空间。
- 豆包、千问、讯飞、百度及相关客户端品牌名称和商标分属字节跳动、阿里巴巴、科大讯飞及百度各自权利方所有。

### 致谢与实现说明

- 4 引擎云端通信协议的互操作思路与研究参考、致谢参考项目 [`yc-2018/DoubaoVoiceIME`](https://github.com/yc-2018/DoubaoVoiceIME) 及 [`J3n5en/voicekey`](https://github.com/J3n5en/voicekey)。
- 本仓库全部代码由作者面向 Xime v3 QuickJS 沙箱以 TypeScript 独立重构实现（包含豆包纯 PCM 流式、千问纯 TS AES-128-CBC 与百度 `0x05` 纯 PCM 并发双 POST 适配），**不包含**宿主项目 `ximeiorg/Xime`（GPL-3.0）或上述参考项目的源码及预编译二进制（`.dll` 等）文件。

### 许可证与安全联系

- **许可证**：本仓库代码与文档为作者独立重构实现，作者自主选择采用**自定义非商用许可协议**对外发布（仅限个人学习与非商业使用，严禁任何商业用途），完整条款请阅读 [LICENSE](LICENSE)。
- **安全与合规联系**：漏洞私密上报、内置参数合规说明及权利方通知下架渠道请见 [SECURITY.md](SECURITY.md)。
- **贡献说明**：参与本仓库贡献前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
- **免责声明**：本插件按“现状（AS IS）”提供，不作任何担保。非官方云端协议可能随对应云服务提供方的接口策略调整而失效，或因违反其服务条款而受限；请使用者自行评估并承担全部使用风险与后果。
