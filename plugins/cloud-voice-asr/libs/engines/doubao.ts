// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

import {
  abbreviateId,
  buildFormQuery,
  copySlice,
  encodeRfc3986,
  encodeUtf8,
  mergeBytes,
  randomFromAlphabet,
} from '../bytes';
import type {
  DeviceRotationInfo,
  EngineCallbacks,
  EngineSession,
  StreamStage,
} from '../types';
import {
  WireWriter,
  decodeWireMessage,
  firstInt32,
  firstText,
} from '../wire';

export const CONFIG_DOUBAO_DEVICE = 'doubao_device';
export const CONFIG_LAST_ROTATION = 'last_device_rotation';

export interface AndroidDeviceSpec {
  manufacturer: string;
  deviceModel: string;
  androidRelease: string;
  sdkInt: string;
  buildId: string;
  screenSize: string;
  densityDpi: string;
}

export interface DoubaoDeviceRecord {
  did: string;
  spec: AndroidDeviceSpec;
}

export const ANDROID_PROFILES: ReadonlyArray<AndroidDeviceSpec> = [
  {
    manufacturer: 'google',
    deviceModel: 'Pixel 8a',
    androidRelease: '15',
    sdkInt: '35',
    buildId: 'AP3A.241105.007',
    screenSize: '1080*2400',
    densityDpi: '420',
  },
  {
    manufacturer: 'google',
    deviceModel: 'Pixel 7',
    androidRelease: '14',
    sdkInt: '34',
    buildId: 'UQ1A.240205.002',
    screenSize: '1080*2400',
    densityDpi: '420',
  },
  {
    manufacturer: 'samsung',
    deviceModel: 'SM-S9310',
    androidRelease: '15',
    sdkInt: '35',
    buildId: 'AP3A.240905.015',
    screenSize: '1080*2340',
    densityDpi: '480',
  },
  {
    manufacturer: 'Xiaomi',
    deviceModel: '23116PN5BC',
    androidRelease: '15',
    sdkInt: '35',
    buildId: 'AQ3A.240627.003',
    screenSize: '1440*3200',
    densityDpi: '560',
  },
  {
    manufacturer: 'OnePlus',
    deviceModel: 'CPH2581',
    androidRelease: '15',
    sdkInt: '35',
    buildId: 'AP3A.240617.008',
    screenSize: '1440*3168',
    densityDpi: '560',
  },
  {
    manufacturer: 'vivo',
    deviceModel: 'V2408A',
    androidRelease: '15',
    sdkInt: '35',
    buildId: 'AP3A.240905.015',
    screenSize: '1260*2800',
    densityDpi: '480',
  },
];

const WS_ENDPOINT = 'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws';
const REGISTER_ENDPOINT = 'https://log-klink.zijieapi.com/service/2/device_register/?';
const APP_ID = '401734';
const APP_TOKEN = 'OrnqKvSSrs';
const STATUS_OK = 20000000;
const FLAG_FIRST = 1;
const FLAG_MIDDLE = 3;
const FLAG_LAST = 9;
const CHUNK_BYTES = 3200; // 100ms 16kHz 16-bit 单声道 PCM
const MAX_PREBUFFER_BYTES = 16000 * 2 * 30;

const CJK_OR_FULLWIDTH_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

function isValidDeviceSpec(obj: unknown): obj is AndroidDeviceSpec {
  if (!obj || typeof obj !== 'object') {
    return false;
  }
  const s = obj as Record<string, unknown>;
  return (
    typeof s.manufacturer === 'string' &&
    s.manufacturer.length > 0 &&
    typeof s.deviceModel === 'string' &&
    s.deviceModel.length > 0 &&
    typeof s.androidRelease === 'string' &&
    s.androidRelease.length > 0 &&
    typeof s.sdkInt === 'string' &&
    s.sdkInt.length > 0 &&
    typeof s.buildId === 'string' &&
    s.buildId.length > 0 &&
    typeof s.screenSize === 'string' &&
    s.screenSize.length > 0 &&
    typeof s.densityDpi === 'string' &&
    s.densityDpi.length > 0
  );
}

function pickRandomProfile(): AndroidDeviceSpec {
  const idx = Math.floor(Math.random() * ANDROID_PROFILES.length) % ANDROID_PROFILES.length;
  return ANDROID_PROFILES[idx];
}

export function formatUserAgent(spec: AndroidDeviceSpec): string {
  return (
    `com.bytedance.android.doubaoime/100406010 (Linux; U; Android ${spec.androidRelease}; ` +
    `en_US; ${spec.deviceModel}; Build/${spec.buildId}; ` +
    'Cronet/TTNetVersion:94cf429a 2025-11-17 QuicVersion:1f89f732 2025-05-08'
  );
}

export function composeDeviceEntries(spec: AndroidDeviceSpec): Array<[string, string]> {
  return [
    ['aid', APP_ID],
    ['app_name', 'oime'],
    ['channel', 'official'],
    ['version_code', '100406010'],
    ['version_name', '1.4.6'],
    ['manifest_version_code', '100406010'],
    ['update_version_code', '100406010'],
    ['package', 'com.bytedance.android.doubaoime'],
    ['device_platform', 'android'],
    ['os', 'android'],
    ['os_api', spec.sdkInt],
    ['os_version', spec.androidRelease],
    ['device_type', spec.deviceModel],
    ['device_brand', spec.manufacturer],
    ['device_model', spec.deviceModel],
    ['resolution', spec.screenSize],
    ['dpi', spec.densityDpi],
    ['language', 'zh'],
    ['timezone', '8'],
    ['access', 'wifi'],
    ['rom', spec.buildId],
    ['rom_version', spec.buildId],
  ];
}

export async function requestAnonymousDevice(): Promise<DoubaoDeviceRecord> {
  const spec = pickRandomProfile();
  const cdid = host.uuid();
  const nowMs = host.crypto.epochSeconds() * 1000;
  const entries = composeDeviceEntries(spec);

  const header: Record<string, unknown> = {};
  for (let i = 0; i < entries.length; i++) {
    const [k, v] = entries[i];
    header[k] = v;
  }
  header.device_id = 0;
  header.install_id = 0;
  header.cdid = cdid;
  header.openudid = randomFromAlphabet('0123456789abcdef', 16);
  header.clientudid = host.uuid();
  header.region = 'CN';
  header.tz_name = 'Asia/Shanghai';
  header.tz_offset = 28800;
  header.sim_region = 'cn';
  header.carrier_region = 'cn';
  header.cpu_abi = 'arm64-v8a';
  header.build_serial = 'unknown';
  header.not_request_sender = 0;
  header.sig_hash = '';
  header.google_aid = '';
  header.mc = '';
  header.serial_number = '';

  const body = encodeUtf8(
    JSON.stringify({
      magic_tag: 'ss_app_log',
      header,
      _gen_time: nowMs,
    }),
  );

  const query = buildFormQuery([
    ...entries,
    ['ssmix', 'a'],
    ['_rticket', String(nowMs)],
    ['cdid', cdid],
    ['ac', 'wifi'],
  ]);

  const resp = await host.http.request(
    'POST',
    `${REGISTER_ENDPOINT}${query}`,
    {
      'User-Agent': formatUserAgent(spec),
      'Content-Type': 'application/json',
    },
    body,
    10000,
  );

  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`豆包匿名设备注册 HTTP ${resp.status}`);
  }

  const parsed = JSON.parse(resp.text) as Record<string, unknown>;
  const rawDid = parsed.device_id_str || parsed.device_id;
  const did = rawDid !== undefined && rawDid !== null ? String(rawDid) : '';
  if (!did || did === '0') {
    throw new Error('豆包匿名设备注册未返回有效标识');
  }

  const record: DoubaoDeviceRecord = { did, spec };
  host.config.set(CONFIG_DOUBAO_DEVICE, JSON.stringify(record));
  return record;
}

export async function ensureRegisteredDevice(): Promise<DoubaoDeviceRecord> {
  const saved = host.config.getJson<DoubaoDeviceRecord>(CONFIG_DOUBAO_DEVICE);
  if (
    saved &&
    typeof saved.did === 'string' &&
    saved.did.length > 0 &&
    isValidDeviceSpec(saved.spec)
  ) {
    return saved;
  }
  return await requestAnonymousDevice();
}

export function packCommandFrame(opts: {
  token?: string;
  method: string;
  payload?: string;
  audio?: Uint8Array;
  reqId: string;
  flag?: number;
}): Uint8Array {
  const writer = new WireWriter();
  if (opts.token) {
    writer.writeString(2, opts.token);
  }
  writer.writeString(3, 'ASR').writeString(5, opts.method);
  if (opts.payload) {
    writer.writeString(6, opts.payload);
  }
  if (opts.audio && opts.audio.length > 0) {
    writer.writeBytes(7, opts.audio);
  }
  writer.writeString(8, opts.reqId);
  if (opts.flag !== undefined && opts.flag !== 0) {
    writer.writeVarint(9, opts.flag);
  }
  return writer.finish();
}

export interface DoubaoServerFrame {
  event: string;
  status: number;
  message: string;
  resultJson: string;
}

export function unpackServerFrame(data: Uint8Array): DoubaoServerFrame {
  const fields = decodeWireMessage(data);
  return {
    event: firstText(fields, 4),
    status: firstInt32(fields, 5) ?? 0,
    message: firstText(fields, 6),
    resultJson: firstText(fields, 7),
  };
}

/** 豆包流式分句与二遍精修文本拼装器 */
export class TranscriptAssembler {
  private slots = new Map<number, string>();
  private draft = '';
  private nextSlot = 0;

  reset(): void {
    this.slots.clear();
    this.draft = '';
    this.nextSlot = 0;
  }

  currentText(): string {
    const keys = Array.from(this.slots.keys()).sort((a, b) => a - b);
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const seg = this.slots.get(keys[i]);
      if (seg) {
        parts.push(seg);
      }
    }
    if (this.draft) {
      parts.push(this.draft);
    }

    let out = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) {
        continue;
      }
      if (
        out &&
        !CJK_OR_FULLWIDTH_RE.test(out[out.length - 1]) &&
        !CJK_OR_FULLWIDTH_RE.test(part[0])
      ) {
        out += ' ';
      }
      out += part;
    }
    return out;
  }

  applyPayload(rawJson: string): string | null {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch (_) {
      return null;
    }

    const results = parsed && Array.isArray(parsed.results) ? (parsed.results as unknown[]) : null;
    if (!results) {
      return null;
    }

    const hasIndex = results.some(
      (item) => item !== null && typeof item === 'object' && 'index' in (item as Record<string, unknown>),
    );
    if (!hasIndex) {
      const first = results[0] as Record<string, unknown> | undefined;
      const text = first && typeof first.text === 'string' ? first.text : '';
      if (!text) {
        return null;
      }
      this.slots.clear();
      this.draft = text;
      return this.currentText();
    }

    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      if (!item || typeof item !== 'object') {
        continue;
      }
      const r = item as Record<string, unknown>;
      const text = typeof r.text === 'string' ? r.text : '';
      if (!text) {
        continue;
      }
      const extra =
        r.extra && typeof r.extra === 'object' ? (r.extra as Record<string, unknown>) : {};
      const isFinal =
        extra.nonstream_result === true ||
        (r.is_interim === false && r.is_vad_finished === true);

      if (isFinal) {
        const idx = typeof r.index === 'number' ? r.index : this.nextSlot;
        this.slots.set(idx, text);
        this.nextSlot = Math.max(this.nextSlot, idx + 1);
        this.draft = '';
      } else {
        this.draft = text;
      }
    }

    return this.currentText();
  }
}

export class DoubaoSession implements EngineSession {
  private callbacks: EngineCallbacks | null = null;
  private device: DoubaoDeviceRecord | null = null;
  private stage: StreamStage = 'idle';
  private handshakeStep: 'none' | 'task' | 'session' = 'none';
  private reqId = '';
  private stopPending = false;
  private hasRetried = false;
  private retrying = false;
  private rotatedFromDid = '';
  private prebuffer: Uint8Array[] = [];
  private prebufferBytes = 0;
  private pendingPcm: Uint8Array = new Uint8Array(0);
  private frameSeq = 0;
  private baseTsMs = 0;
  private lastEmittedText = '';
  private assembler = new TranscriptAssembler();
  private drainTask: Promise<void> | null = null;

  private isClosed(): boolean {
    return this.stage === 'closed';
  }

  private getStage(): StreamStage {
    return this.stage;
  }

  async start(callbacks: EngineCallbacks): Promise<boolean> {
    this.callbacks = callbacks;
    this.device = null;
    // 在发起异步设备注册前即置为 preparing，防止注册期间调用 stop() 被忽略
    this.stage = 'preparing';
    this.handshakeStep = 'none';
    this.reqId = '';
    this.stopPending = false;
    this.hasRetried = false;
    this.retrying = false;
    this.rotatedFromDid = '';
    this.prebuffer = [];
    this.prebufferBytes = 0;
    this.pendingPcm = new Uint8Array(0);
    this.frameSeq = 0;
    this.baseTsMs = 0;
    this.lastEmittedText = '';
    this.drainTask = null;
    this.assembler.reset();

    try {
      this.device = await ensureRegisteredDevice();
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        callbacks.onError('豆包设备注册失败: ' + String((e as Error)?.message || e));
      }
      return false;
    }

    if (this.isClosed()) {
      return false;
    }

    return await this.connectWs();
  }

  private async connectWs(): Promise<boolean> {
    if (!this.device || !this.callbacks || this.stage === 'closed') {
      return false;
    }
    this.stage = 'connecting';
    this.handshakeStep = 'none';
    this.frameSeq = 0;

    const url = `${WS_ENDPOINT}?aid=${APP_ID}&device_id=${encodeRfc3986(this.device.did)}`;
    const headers: Record<string, string> = {
      'User-Agent': formatUserAgent(this.device.spec),
      'proto-version': 'v2',
      'x-custom-keepalive': 'true',
    };

    try {
      await host.ws.connect(url, headers);
      return true;
    } catch (e) {
      if (this.isClosed()) {
        return false;
      }
      const msg = String((e as Error)?.message || e);
      if (!this.hasRetried) {
        return await this.retryWithNewDevice(msg);
      }
      this.stage = 'closed';
      this.callbacks.onError(this.formatFailureAfterRotation(msg));
      return false;
    }
  }

  private formatFailureAfterRotation(msg: string): string {
    if (this.hasRetried) {
      const newDid = this.device ? this.device.did : '';
      return (
        `豆包设备标识已自动更换（${abbreviateId(this.rotatedFromDid)} -> ${abbreviateId(newDid)}），` +
        `但重连仍失败: ${msg}`
      );
    }
    return '豆包连接失败: ' + msg;
  }

  /** 连接或会话初始化失败时清除缓存标识并重新注册重试一次（保留预缓冲音频）。 */
  private async retryWithNewDevice(reason: string): Promise<boolean> {
    if (!this.callbacks || this.stage === 'closed' || this.stage === 'finishing' || this.hasRetried) {
      return false;
    }

    this.hasRetried = true;
    this.retrying = true;
    this.stage = 'preparing';
    this.handshakeStep = 'none';

    const oldId = this.device ? this.device.did : '';
    this.rotatedFromDid = oldId;
    host.config.remove(CONFIG_DOUBAO_DEVICE);

    try {
      await host.ws.close();
    } catch (_) {
      // 忽略关闭旧连接时的异常
    }

    if (this.isClosed()) {
      this.retrying = false;
      return false;
    }

    try {
      this.device = await requestAnonymousDevice();
      const rotation: DeviceRotationInfo = {
        engine: 'doubao',
        oldId,
        newId: this.device.did,
        timeUtc: host.crypto.utcTime('YYYYMMDDTHHMMSSZ'),
        reason,
      };
      host.config.set(CONFIG_LAST_ROTATION, JSON.stringify(rotation));
      host.log(
        `豆包握手失败(${reason})，已自动更换设备标识并保留预缓冲重连: ` +
          `${abbreviateId(oldId)} -> ${abbreviateId(this.device.did)}`,
      );
    } catch (e) {
      this.retrying = false;
      if (!this.isClosed()) {
        this.stage = 'closed';
        this.callbacks.onError(
          `豆包握手失败，尝试自动更换设备标识（原 ${abbreviateId(oldId)}）但注册失败: ` +
            String((e as Error)?.message || e),
        );
      }
      return false;
    }

    this.retrying = false;
    if (this.isClosed()) {
      return false;
    }

    return await this.connectWs();
  }

  async onWsOpen(): Promise<void> {
    if (this.stage === 'closed' || this.stage === 'finishing') {
      return;
    }
    this.stage = 'handshaking';
    this.handshakeStep = 'task';
    this.reqId = host.uuid();

    try {
      await host.ws.sendBinary(
        packCommandFrame({
          token: APP_TOKEN,
          method: 'StartTask',
          reqId: this.reqId,
        }),
      );
    } catch (e) {
      await this.handleFailure(String((e as Error)?.message || e));
    }
  }

  async onWsBinary(data: Uint8Array): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }

    let frame: DoubaoServerFrame;
    try {
      frame = unpackServerFrame(data);
    } catch (_) {
      return;
    }

    if (frame.resultJson) {
      const nextText = this.assembler.applyPayload(frame.resultJson);
      if (nextText !== null && nextText !== this.lastEmittedText) {
        this.lastEmittedText = nextText;
        if (frame.event !== 'SessionFinished') {
          this.callbacks?.onPartial(nextText);
        }
      }
    }

    if (frame.event.endsWith('Failed')) {
      await this.handleFailure(`豆包 ${frame.event} ${frame.status} ${frame.message}`.trim());
      return;
    }

    if (frame.event === 'TaskStarted') {
      if (frame.status !== STATUS_OK) {
        await this.handleFailure(`豆包 TaskStarted ${frame.status} ${frame.message}`.trim());
        return;
      }
      if (!this.device) {
        return;
      }
      this.handshakeStep = 'session';
      const payload = JSON.stringify({
        audio_info: { channel: 1, format: 'pcm', sample_rate: 16000 },
        enable_punctuation: true,
        enable_speech_rejection: true,
        extra: {
          app_name: 'oime',
          cell_compress_rate: 8,
          did: this.device.did,
          enable_asr_threepass: false,
          enable_asr_twopass: true,
          input_mode: 'stream',
        },
      });
      try {
        await host.ws.sendBinary(
          packCommandFrame({
            token: APP_TOKEN,
            method: 'StartSession',
            payload,
            reqId: this.reqId,
          }),
        );
      } catch (e) {
        await this.handleFailure(String((e as Error)?.message || e));
      }
      return;
    }

    if (frame.event === 'SessionStarted') {
      if (frame.status !== STATUS_OK) {
        await this.handleFailure(`豆包 SessionStarted ${frame.status} ${frame.message}`.trim());
        return;
      }
      this.stage = 'streaming';
      this.baseTsMs = host.crypto.epochSeconds() * 1000;
      await this.flushPrebuffer();
      if (this.stopPending && this.getStage() === 'streaming') {
        this.stopPending = false;
        await this.sendClosingSequence();
      }
      return;
    }

    if (frame.event === 'SessionFinished') {
      await this.completeSession();
      try {
        await host.ws.close();
      } catch (_) {
        // 忽略关闭连接异常
      }
    }
  }

  private async handleFailure(msg: string): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }
    if (this.stage !== 'streaming' && this.stage !== 'finishing' && !this.hasRetried) {
      await this.retryWithNewDevice(msg);
      return;
    }
    this.stage = 'closed';
    this.callbacks?.onError(this.formatFailureAfterRotation(msg));
    try {
      await host.ws.close();
    } catch (_) {
      // 忽略关闭连接异常
    }
  }

  async onWsError(message: string): Promise<void> {
    if (this.stage === 'closed' || this.retrying) {
      return;
    }
    await this.handleFailure(message);
  }

  async onWsClose(): Promise<void> {
    if (this.stage === 'closed' || this.retrying) {
      return;
    }
    if (this.stopPending || this.stage === 'finishing') {
      const text = this.assembler.currentText() || this.lastEmittedText;
      if (text) {
        await this.completeSession();
      } else {
        this.stage = 'closed';
        this.callbacks?.onError(this.formatFailureAfterRotation('连接关闭且未返回识别文本'));
      }
      return;
    }
    await this.handleFailure('连接意外断开');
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

  private async flushPrebuffer(): Promise<void> {
    const queued = this.prebuffer;
    this.prebuffer = [];
    this.prebufferBytes = 0;
    if (queued.length > 0) {
      this.pendingPcm = mergeBytes([this.pendingPcm, ...queued]);
    }
    await this.drainFullChunks();
  }

  private async drainFullChunks(): Promise<void> {
    while (this.drainTask) {
      await this.drainTask;
    }
    if (
      this.pendingPcm.length < CHUNK_BYTES ||
      (this.stage !== 'streaming' && this.stage !== 'finishing')
    ) {
      return;
    }
    let taskRef: Promise<void> | null = null;
    const task = (async () => {
      try {
        while (
          this.pendingPcm.length >= CHUNK_BYTES &&
          (this.stage === 'streaming' || this.stage === 'finishing')
        ) {
          const slice = copySlice(this.pendingPcm, 0, CHUNK_BYTES);
          this.pendingPcm = copySlice(this.pendingPcm, CHUNK_BYTES);
          await this.sendAudioChunk(slice);
        }
      } catch (e) {
        if (taskRef !== null && this.drainTask === taskRef) {
          this.drainTask = null;
        }
        await this.handleFailure('豆包音频帧发送失败: ' + String((e as Error)?.message || e));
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

  private async sendAudioChunk(pcm: Uint8Array): Promise<void> {
    const flag = this.frameSeq === 0 ? FLAG_FIRST : FLAG_MIDDLE;
    const payload = JSON.stringify({
      extra: {},
      timestamp_ms: this.baseTsMs + this.frameSeq * 100,
    });
    this.frameSeq += 1;
    await host.ws.sendBinary(
      packCommandFrame({
        method: 'TaskRequest',
        payload,
        audio: pcm,
        reqId: this.reqId,
        flag,
      }),
    );
  }

  private async sendClosingSequence(): Promise<void> {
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
      if (this.getStage() !== 'finishing') {
        return;
      }
      const lastPayload = JSON.stringify({
        extra: {},
        timestamp_ms: this.baseTsMs + this.frameSeq * 100,
      });
      await host.ws.sendBinary(
        packCommandFrame({
          method: 'TaskRequest',
          payload: lastPayload,
          reqId: this.reqId,
          flag: FLAG_LAST,
        }),
      );
      await host.ws.sendBinary(
        packCommandFrame({
          token: APP_TOKEN,
          method: 'FinishSession',
          reqId: this.reqId,
        }),
      );
    } catch (e) {
      if (!this.isClosed()) {
        this.stage = 'closed';
        this.callbacks?.onError(this.formatFailureAfterRotation(String((e as Error)?.message || e)));
      }
    }
  }

  async stop(): Promise<void> {
    if (this.stage === 'idle' || this.stage === 'finishing' || this.stage === 'closed') {
      return;
    }
    if (this.stage !== 'streaming') {
      this.stopPending = true;
      return;
    }
    await this.flushPrebuffer();
    await this.sendClosingSequence();
  }

  async cancel(): Promise<void> {
    this.stage = 'closed';
    this.handshakeStep = 'none';
    this.stopPending = false;
    this.retrying = false;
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

  private async completeSession(): Promise<void> {
    if (this.stage === 'closed') {
      return;
    }
    this.stage = 'closed';
    const finalText = this.assembler.currentText() || this.lastEmittedText;
    await this.callbacks?.onFinal(finalText);
  }
}
