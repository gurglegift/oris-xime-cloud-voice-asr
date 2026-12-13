import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import vm from 'node:vm';

const DEFAULT_WAV = path.resolve(
  process.cwd(),
  'asr_zh_0.wav',
);
const DEFAULT_MANIFEST = path.resolve(
  process.cwd(),
  'plugins/cloud-voice-asr/manifest.json',
);
const MAX_WS_FRAME_BYTES = 32 * 1024 * 1024;

function loadAllowedHosts(manifestPath = DEFAULT_MANIFEST) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  const hosts = Array.isArray(manifest?.network?.hosts) ? manifest.network.hosts : [];
  return new Set(
    hosts
      .filter((h) => typeof h === 'string' && h.trim().length > 0)
      .map((h) => h.trim().toLowerCase()),
  );
}

function assertAllowedHost(rawUrl, allowedHosts) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new XimeError('E_DENIED', `无效的目标 URL: ${String(rawUrl)}`);
  }
  const hostname = u.hostname.toLowerCase();
  if (!hostname || !allowedHosts.has(hostname)) {
    throw new XimeError(
      'E_DENIED',
      `目标主机未在 manifest.json network.hosts 白名单中: ${hostname || rawUrl}`,
    );
  }
  return u;
}

function parseWavPcm16kMono(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`不是有效的 WAV 文件: ${filePath}`);
  }
  let off = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let pcm = null;

  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const bodyStart = off + 8;
    const bodyEnd = bodyStart + size;
    if (id === 'fmt ') {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (id === 'data') {
      pcm = new Uint8Array(buf.subarray(bodyStart, Math.min(bodyEnd, buf.length)));
    }
    off = bodyEnd + (size % 2);
  }

  if (!pcm) throw new Error('WAV 文件中未找到 data 块');
  if (audioFormat !== 1 || channels !== 1 || sampleRate !== 16000 || bitsPerSample !== 16) {
    throw new Error(
      `音频格式不匹配: format=${audioFormat}, ch=${channels}, rate=${sampleRate}, bits=${bitsPerSample}（需 16kHz/mono/16bit PCM）`,
    );
  }
  return pcm;
}

class XimeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class SimpleWsClient {
  constructor(slots) {
    this.slots = slots;
    this.socket = null;
    this.state = 3; // 0=CONNECTING 1=OPEN 2=CLOSING 3=CLOSED
    this.buf = Buffer.alloc(0);
    this.fragments = null;
    this.fragOpcode = 0;
    this.queue = Promise.resolve();
  }

  enqueue(fn) {
    this.queue = this.queue.then(() => Promise.resolve(fn())).catch((err) => {
      console.error('[ws slot error]', err);
    });
  }

  connect(rawUrl, headers = {}) {
    if (this.socket && this.state !== 3) {
      this.closeSync();
    }
    const u = new URL(rawUrl);
    const isWss = u.protocol === 'wss:';
    const hostName = u.hostname;
    const port = Number(u.port || (isWss ? 443 : 80));
    const reqPath = (u.pathname || '/') + (u.search || '');
    const wsKey = crypto.randomBytes(16).toString('base64');

    this.state = 0;
    this.buf = Buffer.alloc(0);
    this.fragments = null;
    let handshakeDone = false;

    const sock = isWss
      ? tls.connect({ host: hostName, port, servername: hostName })
      : net.connect({ host: hostName, port });
    this.socket = sock;

    const lines = [
      `GET ${reqPath} HTTP/1.1`,
      `Host: ${hostName}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${wsKey}`,
      'Sec-WebSocket-Version: 13',
    ];
    for (const [k, v] of Object.entries(headers || {})) {
      if (k.toLowerCase() === 'host') continue;
      lines.push(`${k}: ${v}`);
    }
    const reqPayload = lines.join('\r\n') + '\r\n\r\n';

    sock.on(isWss ? 'secureConnect' : 'connect', () => {
      sock.write(reqPayload, 'utf8');
    });

    sock.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      if (!handshakeDone) {
        const sep = this.buf.indexOf('\r\n\r\n');
        if (sep < 0) return;
        const head = this.buf.subarray(0, sep).toString('latin1');
        this.buf = this.buf.subarray(sep + 4);
        const statusLine = head.split('\r\n')[0] || '';
        if (!statusLine.includes(' 101 ')) {
          this.state = 3;
          sock.destroy();
          this.enqueue(() => this.slots.onError?.(`WebSocket 握手失败: ${statusLine}`));
          return;
        }
        handshakeDone = true;
        this.state = 1;
        this.enqueue(() => this.slots.onOpen?.());
      }
      this.drainFrames();
    });

    sock.on('error', (err) => {
      if (this.state === 3) return;
      this.state = 3;
      this.enqueue(() => this.slots.onError?.(err.message));
    });

    sock.on('close', () => {
      if (this.state === 3) return;
      this.state = 3;
      this.enqueue(() => this.slots.onClose?.());
    });

    return Promise.resolve(true);
  }

  drainFrames() {
    while (this.buf.length >= 2) {
      const b1 = this.buf[0];
      const b2 = this.buf[1];
      const fin = (b1 & 0x80) !== 0;
      const opcode = b1 & 0x0f;
      const masked = (b2 & 0x80) !== 0;
      let len = b2 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (this.buf.length < offset + 2) return;
        len = this.buf.readUInt16BE(offset);
        offset += 2;
      } else if (len === 127) {
        if (this.buf.length < offset + 8) return;
        const big = this.buf.readBigUInt64BE(offset);
        if (big > BigInt(MAX_WS_FRAME_BYTES)) {
          this.buf = Buffer.alloc(0);
          this.closeSync();
          this.enqueue(() =>
            this.slots.onError?.(`WebSocket 单帧长度超过上限 ${MAX_WS_FRAME_BYTES} 字节: ${big}`),
          );
          return;
        }
        len = Number(big);
        offset += 8;
      }

      if (len > MAX_WS_FRAME_BYTES) {
        this.buf = Buffer.alloc(0);
        this.closeSync();
        this.enqueue(() =>
          this.slots.onError?.(`WebSocket 单帧长度超过上限 ${MAX_WS_FRAME_BYTES} 字节: ${len}`),
        );
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + len) return;

      let maskKey = null;
      if (masked) {
        maskKey = this.buf.subarray(offset, offset + 4);
        offset += 4;
      }
      let payload = Buffer.from(this.buf.subarray(offset, offset + len));
      this.buf = this.buf.subarray(offset + len);

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x9) {
        this.sendFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x0a) continue;
      if (opcode === 0x8) {
        this.state = 3;
        this.socket?.destroy();
        this.enqueue(() => this.slots.onClose?.());
        return;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this.dispatchMessage(opcode, payload);
        } else {
          this.fragOpcode = opcode;
          this.fragments = [payload];
        }
      } else if (opcode === 0x0 && this.fragments) {
        this.fragments.push(payload);
        const totalFragBytes = this.fragments.reduce((sum, b) => sum + b.length, 0);
        if (totalFragBytes > MAX_WS_FRAME_BYTES) {
          this.fragments = null;
          this.buf = Buffer.alloc(0);
          this.closeSync();
          this.enqueue(() =>
            this.slots.onError?.(
              `WebSocket 分片总长度超过上限 ${MAX_WS_FRAME_BYTES} 字节: ${totalFragBytes}`,
            ),
          );
          return;
        }
        if (fin) {
          const full = Buffer.concat(this.fragments);
          const op = this.fragOpcode;
          this.fragments = null;
          this.dispatchMessage(op, full);
        }
      }
    }
  }

  dispatchMessage(opcode, payload) {
    if (opcode === 0x1) {
      const txt = payload.toString('utf8');
      this.enqueue(() => this.slots.onMessage?.(txt));
    } else {
      const arr = new Uint8Array(payload);
      this.enqueue(() => this.slots.onBinary?.(arr));
    }
  }

  sendFrame(opcode, payloadBuf) {
    if (!this.socket || this.state !== 1) return false;
    const n = payloadBuf.length;
    const headerParts = [Buffer.from([0x80 | opcode])];
    if (n < 126) {
      headerParts.push(Buffer.from([0x80 | n]));
    } else if (n < 65536) {
      const b = Buffer.alloc(3);
      b[0] = 0x80 | 126;
      b.writeUInt16BE(n, 1);
      headerParts.push(b);
    } else {
      const b = Buffer.alloc(9);
      b[0] = 0x80 | 127;
      b.writeBigUInt64BE(BigInt(n), 1);
      headerParts.push(b);
    }
    const mask = crypto.randomBytes(4);
    headerParts.push(mask);
    const masked = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      masked[i] = payloadBuf[i] ^ mask[i & 3];
    }
    this.socket.write(Buffer.concat([...headerParts, masked]));
    return true;
  }

  async sendText(text) {
    if (this.state !== 1) throw new XimeError('E_NETWORK', 'WebSocket 未连接');
    this.sendFrame(0x1, Buffer.from(text, 'utf8'));
    return true;
  }

  async sendBinary(data) {
    if (this.state !== 1) throw new XimeError('E_NETWORK', 'WebSocket 未连接');
    this.sendFrame(0x2, Buffer.from(data));
    return true;
  }

  closeSync() {
    if (this.state === 3) return;
    this.state = 3;
    try {
      this.socket?.destroy();
    } catch (_) {}
    this.socket = null;
  }

  async close() {
    if (this.state === 3) return;
    try {
      if (this.state === 1) this.sendFrame(0x8, Buffer.alloc(0));
    } catch (_) {}
    this.closeSync();
  }
}

function httpRequest(method, rawUrl, headers = {}, body = null, timeoutMillis = 10000) {
  return new Promise((resolve, reject) => {
    const u = new URL(rawUrl);
    const mod = u.protocol === 'https:' ? https : http;
    const reqHeaders = { ...(headers || {}) };
    const bodyBuf = body && body.length > 0 ? Buffer.from(body) : null;
    if (bodyBuf) {
      reqHeaders['Content-Length'] = String(bodyBuf.length);
    } else {
      reqHeaders['Content-Length'] = '0';
    }
    const req = mod.request(
      rawUrl,
      { method, headers: reqHeaders, timeout: timeoutMillis },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const full = Buffer.concat(chunks);
          const outHeaders = {};
          for (const [k, v] of Object.entries(res.headers)) {
            outHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
          }
          resolve({
            status: res.statusCode || 0,
            headers: outHeaders,
            body: new Uint8Array(full),
            text: full.toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new XimeError('E_TIMEOUT', `HTTP 超时 ${timeoutMillis}ms`));
    });
    req.on('error', (err) => {
      if (err instanceof XimeError) reject(err);
      else reject(new XimeError('E_NETWORK', err.message));
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function loadPluginInSandbox(mainJsPath, allowedHosts = loadAllowedHosts()) {
  const code = fs.readFileSync(mainJsPath, 'utf8');
  const configMap = new Map();
  let wsClient = null;
  let onAsrEvent = () => {};

  const host = {
    sdkVersion: '3.0.0',
    capabilities: ['config', 'uuid', 'bin', 'zlib', 'crypto', 'http', 'ws', 'asr'],
    has(cap) {
      return this.capabilities.includes(cap);
    },
    log(msg) {
      console.log(`  [host.log] ${msg}`);
    },
    logError(msg) {
      console.error(`  [host.err] ${msg}`);
    },
    uuid() {
      return crypto.randomUUID();
    },
    config: {
      get: (k) => (configMap.has(k) ? configMap.get(k) : null),
      getJson: (k) => {
        if (!configMap.has(k)) return null;
        try {
          return JSON.parse(configMap.get(k));
        } catch (_) {
          return null;
        }
      },
      set: (k, v) => configMap.set(k, String(v)),
      remove: (k) => configMap.delete(k),
      keys: () => Array.from(configMap.keys()),
    },
    bin: {
      int32be: (v) => {
        const b = Buffer.alloc(4);
        b.writeInt32BE(v, 0);
        return new Uint8Array(b);
      },
      uint32be: (v) => {
        const b = Buffer.alloc(4);
        b.writeUInt32BE(v >>> 0, 0);
        return new Uint8Array(b);
      },
    },
    zlib: {
      gzip: async (data) => {
        try {
          return new Uint8Array(zlib.gzipSync(Buffer.from(data)));
        } catch (err) {
          throw new XimeError('E_IO', `zlib.gzip 失败: ${err?.message || err}`);
        }
      },
      gunzip: async (data) => {
        try {
          return new Uint8Array(zlib.gunzipSync(Buffer.from(data)));
        } catch (err) {
          throw new XimeError('E_IO', `zlib.gunzip 失败: ${err?.message || err}`);
        }
      },
    },
    crypto: {
      sha256: (data) => new Uint8Array(crypto.createHash('sha256').update(Buffer.from(data)).digest()),
      hmacSha256: (key, data) =>
        new Uint8Array(crypto.createHmac('sha256', Buffer.from(key)).update(Buffer.from(data)).digest()),
      hmacSha1: (key, data) =>
        new Uint8Array(crypto.createHmac('sha1', Buffer.from(key)).update(Buffer.from(data)).digest()),
      hex: (data) => Buffer.from(data).toString('hex'),
      base64: (data) => Buffer.from(data).toString('base64'),
      epochSeconds: () => Math.floor(Date.now() / 1000),
      utcTime: (fmt) => {
        const d = new Date();
        const pad = (n) => (n < 10 ? '0' + n : String(n));
        const ymd = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
        if (fmt === 'YYYYMMDD') return ymd;
        return `${ymd}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
      },
    },
    http: {
      request: (method, rawUrl, headers, body, timeoutMillis) => {
        try {
          assertAllowedHost(rawUrl, allowedHosts);
        } catch (err) {
          return Promise.reject(err);
        }
        return httpRequest(method, rawUrl, headers, body, timeoutMillis);
      },
    },
    ws: {
      connect: (url, headers) => {
        try {
          assertAllowedHost(url, allowedHosts);
        } catch (err) {
          return Promise.reject(err);
        }
        return wsClient.connect(url, headers);
      },
      sendText: (t) => wsClient.sendText(t),
      sendBinary: (d) => wsClient.sendBinary(d),
      close: () => wsClient.close(),
      getState: () => (wsClient ? wsClient.state : 3),
    },
    asr: {
      emitPartial: (text) => onAsrEvent({ type: 'partial', text }),
      emitFinal: (text) => onAsrEvent({ type: 'final', text }),
      emitError: (message) => onAsrEvent({ type: 'error', message }),
      emitState: (state) => onAsrEvent({ type: 'state', state }),
    },
  };

  const sandbox = {
    host,
    definePlugin: (spec) => spec,
    XimeError,
    console,
    TextEncoder,
    TextDecoder,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    Uint8Array,
    ArrayBuffer,
    DataView,
    Date,
    JSON,
    Math,
    Promise,
    Map,
    Set,
    BigInt,
    RegExp,
    Error,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx);
  const plugin = ctx.plugin;
  wsClient = new SimpleWsClient(plugin.ws || {});
  return {
    plugin,
    host,
    setEventListener: (fn) => {
      onAsrEvent = fn;
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function testEngine(engineLabel, pcmBytes, mainJsPath, allowedHosts) {
  const { plugin, host, setEventListener } = loadPluginInSandbox(mainJsPath, allowedHosts);
  host.config.set('engine', engineLabel);

  const t0 = Date.now();
  let lastPartial = '';
  const resultPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`识别超时 20s（最后 partial: ${JSON.stringify(lastPartial)}）`));
    }, 20000);

    setEventListener((evt) => {
      if (evt.type === 'partial') {
        lastPartial = evt.text;
      } else if (evt.type === 'final') {
        clearTimeout(timer);
        resolve(evt.text);
      } else if (evt.type === 'error') {
        clearTimeout(timer);
        reject(new Error(evt.message));
      }
    });
  });

  // 避免 speech.start() 同步 emitError 时触发未处理的 Promise rejection
  resultPromise.catch(() => {});

  const started = await plugin.speech.start();
  if (!started) {
    throw new Error('speech.start() 返回 false');
  }

  // 每帧 3200B (100ms PCM)，按 35ms 间隔推流，模拟实时流式识别
  const FRAME = 3200;
  for (let off = 0; off < pcmBytes.length; off += FRAME) {
    const slice = new Uint8Array(pcmBytes.subarray(off, Math.min(off + FRAME, pcmBytes.length)));
    await plugin.speech.feed(slice);
    await sleep(35);
  }
  await plugin.speech.stop();

  const finalText = await resultPromise;
  const elapsed = Date.now() - t0;
  await plugin.onUnload?.();
  return { finalText, lastPartial, elapsed };
}

async function main() {
  const wavPath = process.argv[2] || DEFAULT_WAV;
  const mainJsPath = path.resolve(process.cwd(), 'build/plugin-js/cloud-voice-asr/main.js');
  const allowedHosts = loadAllowedHosts();
  if (!fs.existsSync(mainJsPath)) {
    throw new Error(`未找到编译产物: ${mainJsPath}，请先运行 xipm build`);
  }
  if (!fs.existsSync(wavPath)) {
    throw new Error(`未找到测试音频: ${wavPath}`);
  }

  const pcm = parseWavPcm16kMono(wavPath);
  console.log(`测试音频: ${wavPath} (${pcm.length} bytes, ${(pcm.length / 32000).toFixed(2)}s)`);

  const engines = [
    '豆包（云端 API）',
    '千问（云端 API）',
    '讯飞（云端 API）',
    '百度（云端 API）',
  ];

  let failures = 0;
  for (const label of engines) {
    console.log(`\n▶ 测试引擎: ${label}`);
    try {
      const res = await testEngine(label, pcm, mainJsPath, allowedHosts);
      console.log(`  ✓ [${label}] 耗时 ${res.elapsed}ms`);
      if (res.lastPartial) {
        console.log(`    partial: ${res.lastPartial}`);
      }
      console.log(`    final  : ${res.finalText}`);
      if (!res.finalText || !res.finalText.trim()) {
        failures++;
        console.error(`  ✗ [${label}] 返回空文本`);
      }
    } catch (err) {
      failures++;
      console.error(`  ✗ [${label}] 失败: ${err.message}`);
    }
  }

  if (failures > 0) {
    process.exitCode = 1;
  } else {
    console.log('\n✓ 全部 4 个云端引擎实网冒烟验证通过！');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
