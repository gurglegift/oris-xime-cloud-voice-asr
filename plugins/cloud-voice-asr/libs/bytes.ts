// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const WEEK_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function pad2(n: number): string {
  return n < 10 ? '0' + String(n) : String(n);
}

/**
 * 复制字节切片为拥有独立 ArrayBuffer（byteOffset === 0 且 buffer.byteLength === length）的新 Uint8Array。
 */
export function copySlice(src: Uint8Array, start?: number, end?: number): Uint8Array {
  const len = src.length;
  const rawStart = start === undefined || Number.isNaN(start) ? 0 : Math.trunc(start);
  const rawEnd = end === undefined || Number.isNaN(end) ? len : Math.trunc(end);
  const s = Math.max(0, Math.min(rawStart, len));
  const e = Math.max(s, Math.min(rawEnd, len));
  return src.slice(s, e);
}

/**
 * 按顺序拼接数组中的字节段，返回新的独立 Uint8Array。
 */
export function mergeBytes(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) {
    total += chunks[i].length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * 将 32 位无符号整数写入小端序 4 字节 Uint8Array。
 */
export function writeU32LE(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
}

/**
 * 从指定偏移读取 32 位无符号小端整数；越界时抛出 RangeError。
 */
export function readU32LE(bytes: Uint8Array, offset: number): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 4 > bytes.length) {
    throw new RangeError('uint32le read out of bounds');
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function sanitizeLoneSurrogates(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < input.length) {
        const next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += input[i] + input[i + 1];
          i += 1;
          continue;
        }
      }
      out += '\uFFFD';
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD';
    } else {
      out += input[i];
    }
  }
  return out;
}

/**
 * 将字符串编码为拥有独立底层的 UTF-8 字节数组。
 */
export function encodeUtf8(text: string): Uint8Array {
  try {
    return copySlice(textEncoder.encode(text));
  } catch (_) {
    return copySlice(textEncoder.encode(sanitizeLoneSurrogates(text)));
  }
}

/**
 * 将 UTF-8 字节数组解码为字符串。
 */
export function decodeUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(copySlice(bytes));
}

/**
 * 执行 RFC 3986 百分号编码；对包含孤立 UTF-16 代理项的输入先替换为 U+FFFD。
 */
export function encodeRfc3986(input: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(input);
  } catch (err) {
    if (!(err instanceof URIError)) {
      throw err;
    }
    encoded = encodeURIComponent(sanitizeLoneSurrogates(input));
  }
  return encoded.replace(/[!'()*]/g, (ch) => {
    return '%' + ch.charCodeAt(0).toString(16).toUpperCase();
  });
}

/**
 * 将键值对列表序列化为 RFC 3986 编码的表单查询串。
 */
export function buildFormQuery(entries: ReadonlyArray<readonly [string, string]>): string {
  const parts: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i];
    parts.push(`${encodeRfc3986(key)}=${encodeRfc3986(value)}`);
  }
  return parts.join('&');
}

/**
 * 将 Unix 秒时间戳格式化为 IMF-fixdate / RFC 1123 GMT 字符串。
 */
export function formatHttpDate(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  const day = WEEK_DAYS[d.getUTCDay()];
  const dd = pad2(d.getUTCDate());
  const mon = MONTHS[d.getUTCMonth()];
  const yyyy = String(d.getUTCFullYear()).padStart(4, '0');
  const hh = pad2(d.getUTCHours());
  const mm = pad2(d.getUTCMinutes());
  const ss = pad2(d.getUTCSeconds());
  return `${day}, ${dd} ${mon} ${yyyy} ${hh}:${mm}:${ss} GMT`;
}

/**
 * 缩略展示设备标识：空串返回“未分配”，长度不超过 10 原样返回，否则保留首尾各 4 位。
 */
export function abbreviateId(id: string): string {
  if (!id) {
    return '未分配';
  }
  if (id.length <= 10) {
    return id;
  }
  return `${id.slice(0, 4)}...${id.slice(-4)}`;
}

/**
 * 使用指定字符集生成指定长度的随机字符串。
 */
export function randomFromAlphabet(alphabet: string, length: number): string {
  if (alphabet.length <= 0) {
    throw new RangeError('alphabet must not be empty');
  }
  let out = '';
  const size = alphabet.length;
  for (let i = 0; i < length; i++) {
    const idx = Math.floor(Math.random() * size) % size;
    out += alphabet[idx];
  }
  return out;
}
