# 安全政策与合规通知（Security & Compliance Policy）

本仓库为面向 Xime 宿主环境的非官方第三方语音识别插件。我们重视插件的运行安全、用户隐私保护以及相关权利方的合法权益。

---

## 1. 安全漏洞上报（Reporting Security Vulnerabilities）

如果您在本插件中发现任何安全隐患，例如但不限于：

- Xime QuickJS 沙箱隔离逃逸风险或不当宿主 API 调用；
- 超出 `manifest.json` 声明白名单的异常网络外联行为；
- 本地配置、设备标识或用户文本/音频的异常泄露风险；
- 构建脚本、校验逻辑或依赖链中的潜在安全漏洞。

请**不要**在公开 Issue、评论区或社交媒体中直接披露可被恶意利用的细节或验证载荷（PoC），请优先通过以下方式反馈：

1. **GitHub Security Advisories（首选，私有上报）**：前往本仓库的 **Security → Advisories → Report a vulnerability** 提交私密安全报告。
2. **GitHub Issue（仅限无敏感细节的常规安全建议）**：若不涉及可被直接滥用的攻击细节，也可通过 [GitHub Issues](https://github.com/gurglegift/oris-xime-cloud-voice-asr/issues) 联系仓库维护者。

---

## 2. 内置第三方接入参数与合规说明

- 本插件使用内置第三方客户端接入参数，以非官方方式调用对应云端语音服务接口（豆包、千问、讯飞、百度）。
- 仓库维护者**不承诺**上述内置接入参数的长期可用性或稳定性；如因云服务提供方调整协议、加强校验、变更接口策略导致插件失效、限流或设备/账号受限，属于非官方协议的固有风险，由使用者自行评估并承担后果。
- 本项目仅限个人学习与非商业自用，严禁用于任何商业用途（详见 [LICENSE](LICENSE)）。

---

## 3. 权利方通知与移除渠道（Rights-Holder Notice & Takedown）

如宿主项目 [`ximeiorg/Xime`](https://github.com/ximeiorg/Xime) 官方、协议参考项目（[`yc-2018/DoubaoVoiceIME`](https://github.com/yc-2018/DoubaoVoiceIME)、[`J3n5en/voicekey`](https://github.com/J3n5en/voicekey)）作者，或相关云服务提供方（字节跳动/豆包、阿里巴巴/千问、科大讯飞、百度）的权利方认为本仓库的代码、文档、商标引用或内置接入参数侵犯其合法权益或存在不妥：

- 请通过 [GitHub Issues](https://github.com/gurglegift/oris-xime-cloud-voice-asr/issues) 联系仓库维护者 **`gurglegift`**，并说明具体涉及的内容及诉求。
- 维护者在核实权属与具体情况后，将及时配合修改、下架或移除相关内容。

---

## 4. 数据与隐私安全提示

- 启用本插件进行语音输入时，您的 **16kHz PCM 麦克风音频流**及必要的设备/会话标识会直接发送至当前所选引擎对应的云服务提供方；若开启可选的「豆包智能文字整理」，识别结果文本还会二次发送至 `ime.oceancloudapi.com`。
- 各云服务提供方对音频与文本的留存、审计与处理策略不受本插件控制。
- **强烈建议**：请勿在录入密码、银行卡号、私钥/令牌（Token）或高度机密信息时使用云端语音识别功能。
