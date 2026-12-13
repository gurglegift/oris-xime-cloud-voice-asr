// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

import {
  copySlice,
  decodeUtf8,
  encodeUtf8,
  mergeBytes,
  randomFromAlphabet,
  readU32LE,
  writeU32LE,
} from '../bytes';
import type { EngineCallbacks, EngineSession } from '../types';

const API_BASE = 'https://vse.baidu.com/v2';
const CLIENT_VER = '4.8.3.285';
const PRODUCT_ID = 597;
const PRODUCT_KEY = 'com.baidu.input_nlu';
const PRODUCT_APP = 'com.baidu.input';
const SLICE_BYTES = 6400;
const LEAD_SILENCE_BYTES = 6400;
const MAX_AUDIO_BYTES = 16000 * 2 * 30;
const TELEMETRY_PAYLOAD = encodeUtf8('{"realtime-log":"INPUT&a1&13.3.16.2&0&com.baidu.input"}');

export const CONFIG_BAIDU_CUID = 'baidu_cuid';

export function ensureClientUid(): string {
  const saved = host.config.get(CONFIG_BAIDU_CUID);
  if (saved && saved.length > 0) {
    return saved;
  }
  const cuid =
    host.uuid().replace(/-/g, '').toUpperCase() +
    '|' +
    randomFromAlphabet('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 9);
  host.config.set(CONFIG_BAIDU_CUID, cuid);
  return cuid;
}

export function encodeLengthFrame(frameType: number, payload: Uint8Array): Uint8Array {
  return mergeBytes([writeU32LE(payload.length + 1), new Uint8Array([frameType]), payload]);
}

export async function buildInitFrame(sn: string, cuid: string): Promise<Uint8Array> {
  const obj = {
    key: PRODUCT_KEY,
    appid: PRODUCT_ID,
    pam: '',
    vp_pam: '',
    wwd: '',
    ctl: '{"s_wake":true,"s_sdk_vad_mode":1,"s_link_switch":"ws"}',
    cuid,
    sdk_vad_mode: 0,
    pfm: '',
    ver: CLIENT_VER,
    use_mapping: 0,
    map_multi_info: '',
    pid: PRODUCT_ID,
    smr: 16000,
    trig: 0,
    enable_combined_tts: 1,
    sn,
    lsn: sn,
    rgn_id: '',
    app: PRODUCT_APP,
    offline_auth_ctrl: 0,
    cid: 0,
    prop_list: [10005],
    debug: 0,
    msn: sn,
    crt: 0,
    dep: '{"pkg":"com.apple.mobilenotes"}',
    cookie: '',
    masr: 0,
    midx: 1,
    fun: 537198592,
  };
  const raw = encodeUtf8(JSON.stringify(obj));
  const gz = await host.zlib.gzip(raw);
  // 替换标准 10 字节 gzip 头为协议自定义魔数头，保留后续压缩流与校验尾
  const magic = new Uint8Array([0x75, 0x7b, 8, 0, 0, 0, 0, 0, 0, 3]);
  const payload = mergeBytes([magic, copySlice(gz, 10)]);
  return encodeLengthFrame(0, payload);
}

export interface BaiduResponseResult {
  text: string;
  errNo: number;
  errMsg: string;
}

export function readResponseFrames(body: Uint8Array): BaiduResponseResult {
  let offset = 0;
  let bestText = '';
  let errNo = 0;
  let errMsg = '';

  while (offset < body.length) {
    if (offset + 4 > body.length) {
      throw new Error('百度响应帧结构无效');
    }
    const frameLen = readU32LE(body, offset);
    offset += 4;
    if (frameLen === 0 || offset + frameLen > body.length) {
      throw new Error('百度响应帧结构无效');
    }

    const frameType = body[offset];
    const frameBody = copySlice(body, offset + 1, offset + frameLen);
    offset += frameLen;

    if (frameType === 243 || frameType === 244 || frameType === 248 || frameBody.length === 0) {
      continue;
    }

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(decodeUtf8(frameBody)) as Record<string, unknown>;
    } catch (_) {
      continue;
    }
    if (!obj || typeof obj !== 'object') {
      continue;
    }

    const result = obj.result as Record<string, unknown> | undefined;
    if (result && typeof result === 'object') {
      const words = Array.isArray(result.word) ? result.word : [];
      if (words.length > 0 && typeof words[0] === 'string' && words[0].length > 0) {
        bestText = words[0];
      }
    }

    if (typeof obj.err_no === 'number' && obj.err_no !== 0) {
      errNo = obj.err_no;
      errMsg = typeof obj.err_msg === 'string' ? obj.err_msg : '识别失败';
    }
  }

  return { text: bestText, errNo, errMsg };
}

export class BaiduSession implements EngineSession {
  private callbacks: EngineCallbacks | null = null;
  private cuid = '';
  private chunks: Uint8Array[] = [];
  private totalBytes = 0;
  private cancelled = false;
  private stopped = false;

  async start(callbacks: EngineCallbacks): Promise<boolean> {
    this.callbacks = callbacks;
    this.chunks = [];
    this.totalBytes = 0;
    this.cancelled = false;
    this.stopped = false;
    this.cuid = ensureClientUid();
    return true;
  }

  async feed(pcm: Uint8Array): Promise<void> {
    if (this.cancelled || this.stopped) {
      return;
    }
    const copied = copySlice(pcm);
    if (copied.length === 0) {
      return;
    }

    this.chunks.push(copied);
    this.totalBytes += copied.length;
    while (this.totalBytes > MAX_AUDIO_BYTES && this.chunks.length > 0) {
      const dropped = this.chunks.shift();
      if (dropped) {
        this.totalBytes -= dropped.length;
      }
    }
  }

  async stop(): Promise<void> {
    if (this.cancelled || this.stopped) {
      return;
    }
    this.stopped = true;
    const callbacks = this.callbacks;
    if (!callbacks) {
      return;
    }

    const sn = host.uuid().replace(/-/g, '');
    let upBody: Uint8Array;
    try {
      const initFrame = await buildInitFrame(sn, this.cuid);
      if (this.cancelled) {
        return;
      }
      const telemetryFrame = encodeLengthFrame(5, TELEMETRY_PAYLOAD);
      const parts: Uint8Array[] = [initFrame, telemetryFrame];

      const audioStream = mergeBytes([new Uint8Array(LEAD_SILENCE_BYTES), ...this.chunks]);
      let firstAudio = true;
      for (let off = 0; off < audioStream.length; off += SLICE_BYTES) {
        const slice = copySlice(audioStream, off, Math.min(off + SLICE_BYTES, audioStream.length));
        const payload = firstAudio
          ? mergeBytes([new Uint8Array([0x05, 0x00, 0x00, 0x00]), slice])
          : slice;
        firstAudio = false;
        parts.push(encodeLengthFrame(1, payload));
      }

      parts.push(encodeLengthFrame(9, new Uint8Array(0)));
      parts.push(encodeLengthFrame(7, new Uint8Array(0)));
      upBody = mergeBytes(parts);
    } catch (e) {
      if (!this.cancelled) {
        callbacks.onError('百度请求封包失败: ' + String((e as Error)?.message || e));
      }
      return;
    }

    if (this.cancelled) {
      return;
    }

    try {
      const [downResp, upResp] = await Promise.all([
        host.http.request(
          'POST',
          `${API_BASE}/down?sn=${sn}`,
          {
            'Content-Type': 'text/json',
            'Accept-Encoding': 'identity',
          },
          new Uint8Array(0),
          10000,
        ),
        host.http.request(
          'POST',
          `${API_BASE}/up?sn=${sn}`,
          {
            'Content-Type': 'application/octet-stream',
          },
          upBody,
          10000,
        ),
      ]);

      if (this.cancelled) {
        return;
      }

      if (downResp.status !== 200) {
        callbacks.onError(`百度下行 HTTP ${downResp.status}`);
        return;
      }

      const parsed = readResponseFrames(downResp.body);
      if (parsed.text) {
        await callbacks.onFinal(parsed.text);
      } else if (parsed.errNo !== 0) {
        callbacks.onError(`百度识别失败 (${parsed.errNo}): ${parsed.errMsg}`);
      } else if (upResp.status < 200 || upResp.status >= 300) {
        callbacks.onError(`百度上行 HTTP ${upResp.status}`);
      } else {
        await callbacks.onFinal('');
      }
    } catch (e) {
      if (!this.cancelled) {
        callbacks.onError('百度请求失败: ' + String((e as Error)?.message || e));
      }
    }
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    this.chunks = [];
    this.totalBytes = 0;
  }
}
