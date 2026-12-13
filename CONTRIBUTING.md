# 贡献指南（Contributing Guide）

感谢您关注 `oris-xime-cloud-voice-asr`！在提交 Issue 或 Pull Request 之前，请仔细阅读以下定位说明、合规红线与开发验证规范。

---

## 1. 贡献定位与接受范围

本仓库是由个人维护、面向个人学习与非商业技术交流的第三方 Xime 语音识别插件。

**欢迎以下类型的 Pull Request：**

- 文档完善、使用说明与合规/隐私提示补充；
- 已知 Bug 修复、异常边界处理与会话状态健壮性改进；
- Xime 宿主新版本兼容性适配；
- 跨平台构建脚本、CI 流水线及单元测试覆盖率增强。

**明确拒绝以下类型的 Pull Request：**

- 任何试图绕过商业付费墙、破解会员限制或规避平台安全验证的功能；
- 恶意规避云服务提供方安全防护或批量自动化滥用的功能；
- 破坏、绕过或削弱 Xime 宿主沙箱隔离与域名权限校验机制的代码；
- 任何带有商业推广、引流或违反 [LICENSE](LICENSE) 非商用约束的修改。

---

## 2. 合规与净室 / 隔离红线（必须遵守）

提交代码前，请务必确认以下合规与技术隔离要求：

1. **原创与兼容实现**：所有提交的代码必须为贡献者原创编写或遵循与本仓库兼容的条款。**严禁**直接拷贝宿主项目 [`ximeiorg/Xime`](https://github.com/ximeiorg/Xime)（GPL-3.0）的源码，也**严禁**直接拷贝无开源许可证参考项目的源码或二进制文件。
2. **禁止提交本地工具链与构建产物**：**严禁**将 `.tools/`、`build/`、`dist/` 或通过 `xipm init` 在本地提取生成的 `plugins/cloud-voice-asr/xime-plugin.d.ts` 提交至 Git 仓库（上述路径均已列入 `.gitignore`）。
3. **严格遵守 Xime QuickJS 沙箱边界**：插件运行于 Xime QuickJS 沙箱环境，**严禁**引入沙箱未提供的全局 API（例如 `setTimeout`、`setInterval`、`fetch`、`URL`、`Intl`、Node.js 内置模块或浏览器 DOM API）。所有网络请求、加解密、压缩与配置存取均须通过宿主 `host.*` API 或纯 TypeScript 实现。

---

## 3. 本地开发与验证清单

在提交 PR 前，请在本地完成完整的跨平台校验、类型检查、API 审计、单元测试与打包验证：

1. **执行全量构建与验证流水线**：
   - 跨平台（Windows / macOS / Linux）：
     ```bash
     npm run package
     ```
   - Windows PowerShell 备选包装脚本：
     ```powershell
     powershell -ExecutionPolicy Bypass -File scripts/build-and-pack.ps1
     ```
   - 请确保 `check`、`typecheck`、`build`、`audit:api`、`test`、`pack` 全部环节通过，无报错或警告遗漏。
2. **实网冒烟测试（可选）**：
   - 如修改了引擎通信协议或音频分帧逻辑，可使用本地 16kHz 单声道 16-bit PCM WAV 测试文件执行：
     ```bash
     node scripts/live-smoke.mjs <path-to-16khz-mono-pcm.wav>
     ```
   - **注意**：该脚本会真实将音频上传至 4 家云服务提供方接口，请务必使用**不含任何个人隐私或敏感信息**的测试音频。

---

## 4. 许可协议与署名

- 向本仓库提交 Pull Request，即表示您确认您的贡献内容为您有权提交的原创成果，并同意该贡献内容一并遵循本仓库的 [LICENSE](LICENSE)（自定义非商用许可协议）对外提供。
- 若您的改进参考了公开技术文档或社区研究思路，欢迎在 PR 描述中注明参考资料与致谢来源，且不得违反上述净室/隔离红线。
