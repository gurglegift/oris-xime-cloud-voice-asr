// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

import { encryptAes128Cbc } from '../aes128';
import {
  buildFormQuery,
  copySlice,
  decodeUtf8,
  encodeRfc3986,
  encodeUtf8,
  mergeBytes,
} from '../bytes';
import type { EngineCallbacks, EngineSession, StreamStage } from '../types';
import { WireWriter } from '../wire';

const CLIENT_VERSION = '1.2.35.46';
const ORIGIN_HEADER = 'https://www.qianwen.com';
const SIGN_SECRET = encodeUtf8(
  '2d473b000fdb53e617446f805d4eaaacbb324bd16ee9f6d8237abd0ab79c5e48',
);
const CIPHER_KEY = encodeUtf8('a0a6237b2b735a54');
const CLIENT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Safari/605.1.15 TONGYI_DESKTOP/0.1.0 QuarkPC/ime_voice';
const SLICE_BYTES = 3840;
const LEAD_SILENCE_BYTES = 6400;
const MAX_PREBUFFER_BYTES = 16000 * 2 * 30;

export const CONFIG_QWEN_UTDID = 'qwen_utdid';

export function ensureDeviceToken(): string {
  const saved = host.config.get(CONFIG_QWEN_UTDID);
  if (saved && saved.length > 0) {
    return saved;
  }
  const token = 'XM' + host.uuid().replace(/-/g, '').toUpperCase().slice(0, 20);
  host.config.set(CONFIG_QWEN_UTDID, token);
  return token;
}

export interface QwenAuthContext {
  ut: string;
  chid: string;
  reqt: string;
  sign: string;
  url: string;
  headers: Record<string, string>;
}

export function createAuthContext(
  utdid: string,
  channelId: string,
  reqtMs: string,
): QwenAuthContext {
  const encrypted = encryptAes128Cbc(CIPHER_KEY, CIPHER_KEY, encodeUtf8(utdid));
  const packed = mergeBytes([new Uint8Array([0x4e, 0xa4]), encrypted]);
  const ut = host.crypto.base64(packed);
  const signInput = encodeUtf8(`${ut}${CLIENT_VERSION}${channelId}${reqtMs}`);
  const sign =
    '4ea4' + host.crypto.hex(host.crypto.hmacSha1(SIGN_SECRET, signInput)).toLowerCase();
  const encUt = encodeRfc3986(ut);
  const query = buildFormQuery([
    ['chid', channelId],
    ['biz_id', 'ai_qwen_input'],
    ['from', 'kkframenew_quark_asr'],
    ['uc_param_str', 'vepffrprsvchut'],
    ['ut', ut],
    ['ve', CLIENT_VERSION],
    ['pf', '8002'],
    ['pr', 'qwen'],
    ['fr', 'mac'],
    ['sv', 'release'],
    ['ch', 'qianwen-ime'],
  ]);
  const url = `wss://voice-input.qianwen.com/ws/v1/voice?${query}`;
  const headers: Record<string, string> = {
    'Cache-Control': 'no-cache',
    'User-Agent': CLIENT_UA,
    Origin: ORIGIN_HEADER,
    'clt-acs-ut': encUt,
    'clt-acs-ve': CLIENT_VERSION,
    'clt-acs-kp': '',
    'clt-acs-reqt': reqtMs,
    'clt-acs-wsgnver': '1',
    'clt-acs-request-params': 'chid',
    'clt-acs-sign': sign,
    'clt-acs-caer': 'tlbe',
    'x-wpk-reqid': channelId,
  };
  return { ut, chid: channelId, reqt: reqtMs, sign, url, headers };
}

/**
 * 使用显式迭代栈按前序深度优先提取所有有效 content.text 文本片段。
 */
export function extractTranscriptTexts(root: unknown): string[] {
  const out: string[] = [];
  const stack: unknown[] = [root];

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') {
      continue;
    }

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        stack.push(node[i]);
      }
      continue;
    }

    const record = node as Record<string, unknown>;
    const content = record.content;
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      const text = (content as Record<string, unknown>).text;
      if (typeof text === 'string' && text.trim().length > 0) {
        out.push(text);
      }
    }

    const keys = Object.keys(record);
    for (let i = keys.length - 1; i >= 0; i--) {
      stack.push(record[keys[i]]);
    }
  }

  return out;
}

export class QwenSession implements EngineSession {
  private callbacks: EngineCallbacks | null = null;
  private stage: StreamStage = 'idle';
  private channelId = '';
  private sessionId = '';
  private roundId = '';
  private stopPending = false;
  private prebuffer: Uint8Array[] = [];
  private prebufferBytes = 0;
  private pendingPcm: Uint8Array = new Uint8Array(0);
  private text = '';
  private drainTask: Promise<void> | null = null;

  private isClosed(): boolean {
    return this.stage === 'closed';
  }

  private getStage(): StreamStage {
    return this.stage;
  }

  async start(callbacks: EngineCallbacks): Promise<boolean> {
    this.callbacks = callbacks;
    this.stage = 'connecting';
    this.channelId = '';
    this.sessionId = '';
    this.roundId = '';
    this.stopPending = false;
    this.prebuffer = [];
    this.prebufferBytes = 0;
    this.pendingPcm = new Uint8Array(0);
    this.text = '';
    this.drainTask = null;

    const utdid = ensureDeviceToken();
    const channelId = `${host.uuid()}_1`;
    const reqt = String(host.crypto.epochSeconds() * 1000);
    this.channelId = channelId;
    const auth = createAuthContext(utdid, channelId, reqt);

    try {
      await host.ws.connect(auth.url, auth.headers);
      return true;
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        callbacks.onError('千问连接失败: ' + String((e as Error)?.message || e));
      }
      return false;
    }
  }

  async onWsOpen(): Promise<void> {
    if (this.stage === 'closed' || this.stage === 'finishing') {
      return;
    }
    this.stage = 'handshaking';

    const reqt = String(host.crypto.epochSeconds() * 1000);
    const asr = {
      body: {
        bitDepth: '16',
        channel: 'mono',
        format: 'pcm',
        maxEndSilence: '180000',
        maxStartSilence: '180000',
        sampleRate: '16000',
        type: 'manualStreamStop',
      },
      chid: this.channelId,
      header: { 'clt-acs-reqt': reqt, ai_polish_mode: 'off' },
      param: {},
      route: '/app/live/init',
    };
    const pipe = {
      biz_data: {},
      biz_id: 'ai_command',
      chat_client: 'native',
      client_tm: reqt,
      endpoint_config: {},
      from: 'kkframenew_quark_asr',
      scene: 'voice_input_assistant',
      ai_polish_mode: 'off',
    };

    const packet = new WireWriter()
      .writeString(1, '/voice_assistant/channel/attach')
      .writeString(2, this.channelId)
      .writeStringEntry(3, 'clt-acs-reqt', reqt)
      .writeStringEntry(5, 'asrConfig', JSON.stringify(asr))
      .writeStringEntry(5, 'pipelineContext', JSON.stringify(pipe))
      .writeStringEntry(5, 'trigger', 'local_device')
      .finish();

    try {
      await host.ws.sendBinary(packet);
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        this.callbacks?.onError('千问握手发送失败: ' + String((e as Error)?.message || e));
      }
    }
  }

  async onWsMessage(text: string): Promise<void> {
    await this.handlePayload(text);
  }

  async onWsBinary(data: Uint8Array): Promise<void> {
    await this.handlePayload(decodeUtf8(data));
  }

  private async handlePayload(raw: string): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }

    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch (_) {
      return;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return;
    }

    const root = obj as Record<string, unknown>;
    const info = root.data as Record<string, unknown> | undefined;

    let attachedNow = false;
    let isNewRound = false;
    if (info && typeof info === 'object') {
      const sid = info.sessionId;
      if (typeof sid === 'string' && sid.length > 0 && !this.sessionId) {
        this.sessionId = sid;
        this.roundId =
          typeof info.roundId === 'string' && info.roundId.length > 0
            ? info.roundId
            : `ro_${sid}_0`;
        attachedNow = true;
      }
      const newRound = info.newRoundId;
      if (typeof newRound === 'string' && newRound.length > 0) {
        this.roundId = newRound;
        isNewRound = true;
      }
    }

    const texts = extractTranscriptTexts(root);
    for (let i = 0; i < texts.length; i++) {
      const nextText = texts[i];
      if (nextText !== this.text) {
        this.text = nextText;
        this.callbacks?.onPartial(nextText);
      }
    }

    if (attachedNow) {
      this.stage = 'streaming';
      const queued = this.prebuffer;
      this.prebuffer = [];
      this.prebufferBytes = 0;
      this.pendingPcm = mergeBytes([
        new Uint8Array(LEAD_SILENCE_BYTES),
        ...queued,
        this.pendingPcm,
      ]);
      await this.drainFullChunks();
      if (this.stopPending && this.getStage() === 'streaming') {
        this.stopPending = false;
        await this.flushTailAndComplete();
      }
    }

    if (isNewRound) {
      this.stage = 'closed';
      await this.callbacks?.onFinal(this.text);
      try {
        await host.ws.close();
      } catch (_) {
        // 忽略关闭连接异常
      }
    }
  }

  private buildBaseWriter(route: string): WireWriter {
    return new WireWriter()
      .writeString(1, route)
      .writeString(2, this.channelId)
      .writeStringEntry(3, 'clt-acs-reqt', String(host.crypto.epochSeconds() * 1000))
      .writeStringEntry(4, 'roundId', this.roundId)
      .writeStringEntry(4, 'sessionId', this.sessionId);
  }

  private async sendAudioChunk(pcm: Uint8Array): Promise<void> {
    const packet = this.buildBaseWriter('/voice_assistant/channel/asr/send')
      .writeStringEntry(5, 'streamInputState', 'process')
      .writeMessage(6, (w) => {
        w.writeString(1, 'audio').writeString(2, 'pcm').writeBytes(3, pcm);
      })
      .finish();
    await host.ws.sendBinary(packet);
  }

  private async drainFullChunks(): Promise<void> {
    while (this.drainTask) {
      await this.drainTask;
    }
    if (
      this.pendingPcm.length < SLICE_BYTES ||
      (this.stage !== 'streaming' && this.stage !== 'finishing')
    ) {
      return;
    }
    let taskRef: Promise<void> | null = null;
    const task = (async () => {
      try {
        while (
          this.pendingPcm.length >= SLICE_BYTES &&
          (this.stage === 'streaming' || this.stage === 'finishing')
        ) {
          const slice = copySlice(this.pendingPcm, 0, SLICE_BYTES);
          this.pendingPcm = copySlice(this.pendingPcm, SLICE_BYTES);
          await this.sendAudioChunk(slice);
        }
      } catch (e) {
        if (taskRef !== null && this.drainTask === taskRef) {
          this.drainTask = null;
        }
        if (!this.isClosed()) {
          this.stage = 'closed';
          this.callbacks?.onError('千问音频帧发送失败: ' + String((e as Error)?.message || e));
          try {
            await host.ws.close();
          } catch (_) {
            // 忽略关闭连接异常
          }
        }
      }
    })();
    taskRef = task;
    this.drainTask = task;
    try {
      await task;
    } finally {
      if (this.drainTask === task) {
        this.drainTask = null;
      }
    }
  }

  private async flushTailAndComplete(): Promise<void> {
    if (this.stage === 'closed' || this.stage === 'finishing') {
      return;
    }
    this.stage = 'finishing';
    try {
      await this.drainFullChunks();
      if (this.getStage() !== 'finishing') {
        return;
      }
      if (this.pendingPcm.length > 0) {
        const padded = new Uint8Array(SLICE_BYTES);
        padded.set(this.pendingPcm, 0);
        this.pendingPcm = new Uint8Array(0);
        await this.sendAudioChunk(padded);
      }
      const completePacket = this.buildBaseWriter('/voice_assistant/channel/asr/complete').finish();
      await host.ws.sendBinary(completePacket);
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        this.callbacks?.onError('千问结束帧发送失败: ' + String((e as Error)?.message || e));
      }
    }
  }

  async feed(pcm: Uint8Array): Promise<void> {
    if (this.stage === 'idle' || this.stage === 'finishing' || this.stage === 'closed') {
      return;
    }
    const copied = copySlice(pcm);
    if (copied.length === 0) {
      return;
    }

    if (this.stage !== 'streaming') {
      this.prebuffer.push(copied);
      this.prebufferBytes += copied.length;
      while (this.prebufferBytes > MAX_PREBUFFER_BYTES && this.prebuffer.length > 0) {
        const dropped = this.prebuffer.shift();
        if (dropped) {
          this.prebufferBytes -= dropped.length;
        }
      }
      return;
    }

    this.pendingPcm = mergeBytes([this.pendingPcm, copied]);
    await this.drainFullChunks();
  }

  async stop(): Promise<void> {
    if (this.stage === 'idle' || this.stage === 'finishing' || this.stage === 'closed') {
      return;
    }
    if (this.stage === 'connecting' || this.stage === 'handshaking') {
      this.stopPending = true;
      return;
    }
    await this.flushTailAndComplete();
  }

  async cancel(): Promise<void> {
    this.stage = 'closed';
    this.stopPending = false;
    this.prebuffer = [];
    this.prebufferBytes = 0;
    this.pendingPcm = new Uint8Array(0);
    this.drainTask = null;
    try {
      await host.ws.close();
    } catch (_) {
      // 忽略关闭连接异常
    }
  }

  onWsError(message: string): void {
    if (this.stage === 'closed') {
      return;
    }
    this.stage = 'closed';
    this.callbacks?.onError('千问识别异常: ' + message);
  }

  async onWsClose(): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }
    if (this.stage === 'finishing' || this.stopPending) {
      this.stage = 'closed';
      if (this.text || this.sessionId) {
        await this.callbacks?.onFinal(this.text);
      } else {
        this.callbacks?.onError('千问连接关闭且未返回 sessionId');
      }
      return;
    }
    this.stage = 'closed';
    this.callbacks?.onError('千问连接意外断开');
  }
}
