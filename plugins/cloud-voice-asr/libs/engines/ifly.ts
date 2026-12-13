// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

import {
  buildFormQuery,
  copySlice,
  encodeUtf8,
  formatHttpDate,
  mergeBytes,
} from '../bytes';
import type { EngineCallbacks, EngineSession, StreamStage } from '../types';

const ENDPOINT_HOST = '100ime-iat-api.xfyun.cn';
const ENDPOINT_PATH = '/v2/iat';
const APP_ID = '100IME';
const ACCESS_KEY = '15461402826c8360ebcf1270cbba88e5';
const ACCESS_SECRET = 'sH8v2wSSxxHTy1UNfN6dFaSqVjlmR7BB';
const SLICE_BYTES = 1280;
const LEAD_SILENCE_BYTES = 6400;
const MAX_PREBUFFER_BYTES = 16000 * 2 * 30;

const IAT_OPTIONS = {
  language: 'zh_cn',
  domain: 'iat',
  accent: 'mandarin',
  vad_eos: 3000,
  dwa: 'wpgs',
  nunum: 1,
  ptt: 1,
};

export function createSignedEndpoint(epochSeconds: number): string {
  const date = formatHttpDate(epochSeconds);
  const origin = `host: ${ENDPOINT_HOST}\ndate: ${date}\nGET ${ENDPOINT_PATH} HTTP/1.1`;
  const digest = host.crypto.hmacSha256(encodeUtf8(ACCESS_SECRET), encodeUtf8(origin));
  const signature = host.crypto.base64(digest);
  const authOrigin =
    `api_key="${ACCESS_KEY}", algorithm="hmac-sha256", ` +
    `headers="host date request-line", signature="${signature}"`;
  const auth = host.crypto.base64(encodeUtf8(authOrigin));
  const query = buildFormQuery([
    ['authorization', auth],
    ['date', date],
    ['host', ENDPOINT_HOST],
  ]);
  return `wss://${ENDPOINT_HOST}${ENDPOINT_PATH}?${query}`;
}

export function serializeAudioFrame(
  status: 0 | 1 | 2,
  pcm: Uint8Array,
  includeMeta: boolean,
): string {
  const data = {
    status,
    format: 'audio/L16;rate=16000',
    encoding: 'raw',
    audio: pcm.length > 0 ? host.crypto.base64(copySlice(pcm)) : '',
  };
  const body = includeMeta
    ? { common: { app_id: APP_ID }, business: IAT_OPTIONS, data }
    : { data };
  return JSON.stringify(body);
}

/** 讯飞动态修正（wpgs）分句账本 */
export class SegmentLedger {
  private segments = new Map<number, string>();

  reset(): void {
    this.segments.clear();
  }

  ingest(payload: Record<string, unknown>): string | null {
    const data = payload.data as Record<string, unknown> | undefined;
    const result =
      data && typeof data === 'object'
        ? (data.result as Record<string, unknown> | undefined)
        : undefined;
    if (!result || typeof result !== 'object') {
      return null;
    }

    const sn = result.sn;
    if (typeof sn !== 'number') {
      return null;
    }

    let text = '';
    const ws = Array.isArray(result.ws) ? result.ws : [];
    for (let i = 0; i < ws.length; i++) {
      const word = ws[i];
      if (!word || typeof word !== 'object') {
        continue;
      }
      const cwRaw = (word as Record<string, unknown>).cw;
      const cw = Array.isArray(cwRaw) ? (cwRaw as Array<Record<string, unknown>>) : [];
      if (cw.length > 0 && typeof cw[0].w === 'string') {
        text += cw[0].w;
      }
    }

    if (result.pgs === 'rpl') {
      const rg = Array.isArray(result.rg) ? result.rg : [];
      if (rg.length === 2 && typeof rg[0] === 'number' && typeof rg[1] === 'number') {
        const start = rg[0];
        const end = rg[1];
        const keysToDelete: number[] = [];
        this.segments.forEach((_val, k) => {
          if (k >= start && k <= end) {
            keysToDelete.push(k);
          }
        });
        for (let i = 0; i < keysToDelete.length; i++) {
          this.segments.delete(keysToDelete[i]);
        }
      }
    }

    this.segments.set(sn, text);
    const sortedKeys = Array.from(this.segments.keys()).sort((a, b) => a - b);
    let merged = '';
    for (let i = 0; i < sortedKeys.length; i++) {
      merged += this.segments.get(sortedKeys[i]) || '';
    }
    return merged;
  }
}

export class IflySession implements EngineSession {
  private callbacks: EngineCallbacks | null = null;
  private stage: StreamStage = 'idle';
  private firstFrame = true;
  private stopPending = false;
  private prebuffer: Uint8Array[] = [];
  private prebufferBytes = 0;
  private pendingPcm: Uint8Array = new Uint8Array(0);
  private ledger = new SegmentLedger();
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
    this.firstFrame = true;
    this.stopPending = false;
    this.prebuffer = [];
    this.prebufferBytes = 0;
    this.pendingPcm = new Uint8Array(0);
    this.ledger.reset();
    this.text = '';
    this.drainTask = null;

    const url = createSignedEndpoint(host.crypto.epochSeconds());
    try {
      await host.ws.connect(url, {});
      return true;
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        callbacks.onError('讯飞连接失败: ' + String((e as Error)?.message || e));
      }
      return false;
    }
  }

  async onWsOpen(): Promise<void> {
    if (this.stage === 'closed' || this.stage === 'finishing') {
      return;
    }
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
      await this.flushTailAndEnd();
    }
  }

  private async sendAudioChunk(pcm: Uint8Array): Promise<void> {
    const status: 0 | 1 = this.firstFrame ? 0 : 1;
    const frame = serializeAudioFrame(status, pcm, this.firstFrame);
    this.firstFrame = false;
    await host.ws.sendText(frame);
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
          this.callbacks?.onError('讯飞音频帧发送失败: ' + String((e as Error)?.message || e));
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

  private async flushTailAndEnd(): Promise<void> {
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
        const tail = copySlice(this.pendingPcm);
        this.pendingPcm = new Uint8Array(0);
        await this.sendAudioChunk(tail);
      }
      const endFrame = serializeAudioFrame(2, new Uint8Array(0), this.firstFrame);
      this.firstFrame = false;
      await host.ws.sendText(endFrame);
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        this.callbacks?.onError('讯飞结束帧发送失败: ' + String((e as Error)?.message || e));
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
    if (this.stage !== 'streaming') {
      this.stopPending = true;
      return;
    }
    await this.flushTailAndEnd();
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

  async onWsMessage(raw: string): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch (_) {
      return;
    }
    if (!obj || typeof obj !== 'object') {
      return;
    }

    const code = typeof obj.code === 'number' ? obj.code : 0;
    if (code !== 0) {
      this.stage = 'closed';
      this.callbacks?.onError(`讯飞错误 ${code}: ${String(obj.message || '识别失败')}`);
      try {
        await host.ws.close();
      } catch (_) {
        // 忽略关闭连接异常
      }
      return;
    }

    const nextText = this.ledger.ingest(obj);
    if (nextText !== null) {
      this.text = nextText;
    }

    const data = obj.data as Record<string, unknown> | undefined;
    if (data && data.status === 2) {
      this.stage = 'closed';
      await this.callbacks?.onFinal(this.text);
      try {
        await host.ws.close();
      } catch (_) {
        // 忽略关闭连接异常
      }
    } else if (nextText !== null && nextText !== '') {
      this.callbacks?.onPartial(nextText);
    }
  }

  onWsError(message: string): void {
    if (this.stage === 'closed') {
      return;
    }
    this.stage = 'closed';
    this.callbacks?.onError('讯飞识别异常: ' + message);
  }

  async onWsClose(): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }
    if (this.stage === 'finishing' || this.stopPending) {
      this.stage = 'closed';
      await this.callbacks?.onFinal(this.text);
      return;
    }
    this.stage = 'closed';
    this.callbacks?.onError('讯飞连接意外断开');
  }
}
