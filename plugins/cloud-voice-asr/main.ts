/*!
 * Oris (oris.cloud_voice_asr) - Unofficial third-party Xime speech plugin
 * Copyright (c) 2026 gurglegift
 * @license Non-Commercial License (SEE LICENSE IN LICENSE) - Non-commercial personal use only
 * Source: https://github.com/gurglegift/oris-xime-cloud-voice-asr
 */

import { encryptAes128Cbc } from './libs/aes128';
import {
  abbreviateId,
  copySlice,
  encodeRfc3986,
  formatHttpDate,
  mergeBytes,
  readU32LE,
  writeU32LE,
} from './libs/bytes';
import { BaiduSession, CONFIG_BAIDU_CUID } from './libs/engines/baidu';
import {
  CONFIG_DOUBAO_DEVICE,
  CONFIG_LAST_ROTATION,
  DoubaoDeviceRecord,
  DoubaoSession,
} from './libs/engines/doubao';
import {
  IflySession,
  createSignedEndpoint as createIflySignedEndpoint,
} from './libs/engines/ifly';
import {
  CONFIG_QWEN_UTDID,
  QwenSession,
  createAuthContext as createQwenAuthContext,
} from './libs/engines/qwen';
import {
  applyGlossary,
  applyLinePunctuation,
  expandEscapes,
  formatFinalText,
  parseGlossary,
  resolvePunctuationStyle,
  resolveShortSentenceLimit,
} from './libs/text-format';
import type {
  DeviceRotationInfo,
  EngineId,
  EngineSession,
  PunctuationMode,
  TextFormatOptions,
} from './libs/types';
import {
  WireWriter,
  decodeWireMessage,
  firstBytes,
  firstInt32,
  firstText,
  firstUint64,
} from './libs/wire';

const KEY_ENGINE = 'engine';
const KEY_SMART_POLISH = 'smartPolish';
const KEY_PUNCTUATION = 'punctuationMode';
const KEY_SHORT_NO_PUNCT = 'shortNoPunct';
const KEY_HOTWORDS = 'hotwords';

const LABEL_DOUBAO = '豆包（云端 API）';
const LABEL_QWEN = '千问（云端 API）';
const LABEL_IFLY = '讯飞（云端 API）';
const LABEL_BAIDU = '百度（云端 API）';

const ENGINE_OPTIONS = [LABEL_DOUBAO, LABEL_QWEN, LABEL_IFLY, LABEL_BAIDU];
const PUNCTUATION_OPTIONS: PunctuationMode[] = [
  '保留所有标点',
  '句末不加句号',
  '句末不加标点',
];

const ENGINE_NAME_MAP: Record<EngineId, string> = {
  doubao: '豆包',
  qwen: '千问',
  ifly: '讯飞',
  baidu: '百度',
};

let activeToken = 0;
let activeSession: EngineSession | null = null;
let finalFormatter: typeof formatFinalText = formatFinalText;

function setFinalFormatter(fn: typeof formatFinalText | null): void {
  finalFormatter = fn ?? formatFinalText;
}

function getSelectedEngineId(): EngineId {
  const raw = host.config.get(KEY_ENGINE) || LABEL_DOUBAO;
  if (raw === LABEL_QWEN || raw === 'qwen') return 'qwen';
  if (raw === LABEL_IFLY || raw === 'ifly') return 'ifly';
  if (raw === LABEL_BAIDU || raw === 'baidu') return 'baidu';
  return 'doubao';
}

function readFormatOptions(): TextFormatOptions {
  const smartRaw = host.config.get(KEY_SMART_POLISH);
  const punctuationMode = resolvePunctuationStyle(host.config.get(KEY_PUNCTUATION));
  const shortNoPunct = resolveShortSentenceLimit(host.config.get(KEY_SHORT_NO_PUNCT));
  const hotwords = host.config.get(KEY_HOTWORDS) || '';
  return {
    smartPolish: smartRaw === 'true',
    punctuationMode,
    shortNoPunct,
    hotwords,
  };
}

function createSession(engine: EngineId): EngineSession {
  if (engine === 'qwen') return new QwenSession();
  if (engine === 'ifly') return new IflySession();
  if (engine === 'baidu') return new BaiduSession();
  return new DoubaoSession();
}

function isConfigured(): boolean {
  return true;
}

async function configure(): Promise<boolean> {
  return true;
}

function readCachedDeviceSummary(): {
  doubaoDid: string;
  qwenUtdid: string;
  baiduCuid: string;
  rotation: DeviceRotationInfo | null;
} {
  const doubao = host.config.getJson<DoubaoDeviceRecord>(CONFIG_DOUBAO_DEVICE);
  const doubaoDid = doubao && typeof doubao.did === 'string' ? doubao.did : '';
  const qwenUtdid = host.config.get(CONFIG_QWEN_UTDID) || '';
  const baiduCuid = host.config.get(CONFIG_BAIDU_CUID) || '';
  const rotation = host.config.getJson<DeviceRotationInfo>(CONFIG_LAST_ROTATION);
  return { doubaoDid, qwenUtdid, baiduCuid, rotation };
}

function formatDeviceIdsSummary(): string {
  const { doubaoDid, qwenUtdid, baiduCuid, rotation } = readCachedDeviceSummary();
  const parts = [
    `豆包=${doubaoDid ? abbreviateId(doubaoDid) : '未分配'}`,
    `千问=${qwenUtdid ? abbreviateId(qwenUtdid) : '未分配'}`,
    `百度=${baiduCuid ? abbreviateId(baiduCuid) : '未分配'}`,
  ];
  let summary = `当前设备标识：${parts.join('，')}`;
  if (rotation && rotation.oldId && rotation.newId) {
    const label = ENGINE_NAME_MAP[rotation.engine] || rotation.engine;
    summary += `；最近自动更换：${label} ${abbreviateId(rotation.oldId)} -> ${abbreviateId(rotation.newId)}（UTC ${rotation.timeUtc}）`;
  }
  return summary;
}

function getSettingsSchema(): XimeUiNode[] {
  const { rotation } = readCachedDeviceSummary();
  let engineHelp =
    '无需申请商用 API 密钥（内置第三方客户端接入参数并以非官方方式调用，存在随时失效或受服务条款限制的风险）。录音与模拟设备标识将发送至所选云端服务提供方；豆包/千问/讯飞支持实时流式，百度为松手批处理（单次最长约 30 秒，超时将截断开头音频）。';
  if (rotation && rotation.oldId && rotation.newId) {
    const label = ENGINE_NAME_MAP[rotation.engine] || rotation.engine;
    engineHelp += `\n最近设备标识变更：${label} ${abbreviateId(rotation.oldId)} -> ${abbreviateId(rotation.newId)}（UTC ${rotation.timeUtc}）`;
  }

  return [
    {
      key: KEY_ENGINE,
      label: '识别引擎',
      type: 'select',
      options: ENGINE_OPTIONS,
      defaultValue: LABEL_DOUBAO,
      helpText: engineHelp,
    },
    {
      key: KEY_PUNCTUATION,
      label: '标点展示',
      type: 'select',
      options: PUNCTUATION_OPTIONS,
      defaultValue: '保留所有标点',
      section: '文字格式（下次识别时生效）',
      helpText:
        '句末不加句号仅去掉结尾句号并保留问号/感叹号。使用去标点模式时，请先在 Xime「设置 → 语音转文本」中关闭「语音结尾自动补标点」（Xime v3.6.0+）。',
    },
    {
      key: KEY_SHORT_NO_PUNCT,
      label: '短句去标点（字数上限）',
      type: 'number',
      defaultValue: '0',
      required: false,
      placeholder: '0 表示不启用，例如填 6 或 8',
      section: '文字格式（下次识别时生效）',
      helpText:
        '默认 0 不启用；设为正整数 n 时，整句 ≤n 字去掉句末标点（适合“好的。”“收到。”等短回复）。',
    },
    {
      key: KEY_SMART_POLISH,
      label: '豆包智能文字整理',
      type: 'switch',
      defaultValue: 'false',
      section: '文字后处理（可选）',
      helpText:
        '开启后，识别结果文本会二次发送至豆包文字整理接口（ime.oceancloudapi.com）优化标点与语序；超时 2000ms，失败自动回退原文。',
    },
    {
      key: KEY_HOTWORDS,
      label: '热词替换规则',
      type: 'textarea',
      defaultValue: '',
      required: false,
      placeholder: '原文 -> 替换为（每行一条）',
      section: '文字后处理（可选）',
      helpText: '每行一条“原文 -> 替换为”，支持 \\s(空格)、\\t、\\n、\\0(删除)，自动忽略词间标点',
    },
    {
      key: 'viewDeviceIds',
      label: '查看当前设备标识',
      type: 'button',
      section: '故障排查',
      helpText: formatDeviceIdsSummary(),
    },
    {
      key: 'resetDevices',
      label: '重置缓存设备标识',
      type: 'button',
      section: '故障排查',
      confirm: {
        title: '重置缓存设备标识',
        message:
          '将清除豆包、千问与百度已缓存的模拟设备标识及轮换记录，下次录音时自动重新生成。频繁更换标识可能受服务条款限制，是否继续？',
      },
      helpText: '如遇连接或会话初始化异常，可清除缓存标识后重试；注意频繁重置可能触发服务方限制。',
    },
  ];
}

async function start(): Promise<boolean> {
  activeToken += 1;
  const myToken = activeToken;

  if (activeSession) {
    const prev = activeSession;
    activeSession = null;
    try {
      await prev.cancel();
    } catch (_) {
      // 忽略清理旧会话时的异常
    }
  }

  if (host.has('ws') && host.ws.getState() !== 3) {
    try {
      await host.ws.close();
    } catch (_) {
      // 忽略关闭残留连接时的异常
    }
  }

  if (myToken !== activeToken) {
    return false;
  }

  const engineId = getSelectedEngineId();
  const session = createSession(engineId);
  activeSession = session;

  let settled = false;
  try {
    const ok = await session.start({
      onPartial(text: string): void {
        if (myToken !== activeToken || settled) return;
        host.asr.emitPartial(text);
      },
      async onFinal(text: string): Promise<void> {
        if (myToken !== activeToken || settled) return;
        settled = true;
        let output = text;
        try {
          output = await finalFormatter(text, readFormatOptions());
        } catch (err) {
          host.logError('文字后处理失败，已回退原文: ' + String((err as Error)?.message || err));
          output = text;
        } finally {
          if (activeSession === session) {
            activeSession = null;
          }
        }
        if (myToken !== activeToken) return;
        host.asr.emitFinal(output);
      },
      onError(message: string): void {
        if (myToken !== activeToken || settled) return;
        settled = true;
        if (activeSession === session) {
          activeSession = null;
        }
        host.logError(message);
        host.asr.emitError(message);
      },
    });
    if (!ok && activeSession === session) {
      activeSession = null;
    }
    return ok;
  } catch (err) {
    if (activeSession === session) {
      activeSession = null;
    }
    throw err;
  }
}

async function feed(chunk: Uint8Array): Promise<void> {
  const session = activeSession;
  if (!session) return;
  await session.feed(chunk);
}

async function stop(): Promise<void> {
  const session = activeSession;
  if (!session) return;
  await session.stop();
}

async function cancel(): Promise<void> {
  activeToken += 1;
  const session = activeSession;
  activeSession = null;
  if (session) {
    await session.cancel();
  } else if (host.has('ws') && host.ws.getState() !== 3) {
    try {
      await host.ws.close();
    } catch (_) {
      // 忽略关闭连接异常
    }
  }
}

async function onUnload(): Promise<void> {
  await cancel();
}

async function onWsOpen(): Promise<void> {
  const session = activeSession;
  if (!session) return;
  if (session.onWsOpen) {
    await session.onWsOpen();
  }
}

async function onWsMessage(text: string): Promise<void> {
  const session = activeSession;
  if (!session) return;
  if (session.onWsMessage) {
    await session.onWsMessage(text);
  }
}

async function onWsBinary(data: Uint8Array): Promise<void> {
  const session = activeSession;
  if (!session) return;
  if (session.onWsBinary) {
    await session.onWsBinary(data);
  }
}

async function onWsError(message: string): Promise<void> {
  const session = activeSession;
  if (!session) return;
  if (session.onWsError) {
    await session.onWsError(message);
  }
}

async function onWsClose(): Promise<void> {
  const session = activeSession;
  if (!session) return;
  if (session.onWsClose) {
    await session.onWsClose();
  }
}

/**
 * 清除缓存的各引擎设备标识并返回可读提示。
 * 说明：当前利用宿主对设置页按钮动作非空返回值的提示展示机制反馈结果（该行为未在 SDK 类型声明中正式固化）；
 * 同时已通过 `host.log` 记录日志并在设置页 `helpText` 中静态展示当前脱敏标识摘要作为降级呈现。
 */
function resetDevices(): string {
  const { doubaoDid, qwenUtdid, baiduCuid } = readCachedDeviceSummary();
  const removedParts: string[] = [];
  if (doubaoDid) removedParts.push(`豆包=${abbreviateId(doubaoDid)}`);
  if (qwenUtdid) removedParts.push(`千问=${abbreviateId(qwenUtdid)}`);
  if (baiduCuid) removedParts.push(`百度=${abbreviateId(baiduCuid)}`);

  host.config.remove(CONFIG_DOUBAO_DEVICE);
  host.config.remove(CONFIG_QWEN_UTDID);
  host.config.remove(CONFIG_BAIDU_CUID);
  host.config.remove(CONFIG_LAST_ROTATION);

  if (removedParts.length === 0) {
    const msg = '当前没有已缓存的设备标识（豆包/千问/百度均未分配），下次录音将自动生成新标识。';
    host.log('手动重置设备标识: ' + msg);
    return msg;
  }

  const msg = `已清除缓存的设备标识（${removedParts.join('，')}），下次录音将自动分配新标识。`;
  host.log('手动重置设备标识: ' + msg);
  return msg;
}

/**
 * 汇总展示当前已缓存的脱敏设备标识及最近一次自动轮换记录。
 * 说明：当前利用宿主对设置页按钮动作非空返回值的提示展示机制反馈结果（该行为未在 SDK 类型声明中正式固化）；
 * 同时已通过 `host.log` 记录日志并在设置页 `helpText` 中静态展示当前脱敏标识摘要作为降级呈现。
 */
function viewDeviceIds(): string {
  const summary = formatDeviceIdsSummary();
  host.log('查看当前设备标识: ' + summary);
  return summary;
}

const extraMethods = {
  resetDevices,
  viewDeviceIds,
  _test: {
    WireWriter,
    decodeWireMessage,
    firstInt32,
    firstUint64,
    firstBytes,
    firstText,
    encryptAes128Cbc,
    formatHttpDate,
    encodeRfc3986,
    copySlice,
    mergeBytes,
    writeU32LE,
    readU32LE,
    formatFinalText,
    applyGlossary,
    parseGlossary,
    expandEscapes,
    applyLinePunctuation,
    resolvePunctuationStyle,
    resolveShortSentenceLimit,
    setFinalFormatter,
    createQwenAuthContext,
    createIflySignedEndpoint,
  },
};

const plugin = definePlugin({
  onUnload,
  speech: {
    isConfigured,
    configure,
    start,
    feed,
    stop,
    cancel,
  },
  settings: {
    schema: getSettingsSchema,
  },
  ws: {
    onOpen: onWsOpen,
    onMessage: onWsMessage,
    onBinary: onWsBinary,
    onError: onWsError,
    onClose: onWsClose,
  },
  ...extraMethods,
});

export default plugin;
