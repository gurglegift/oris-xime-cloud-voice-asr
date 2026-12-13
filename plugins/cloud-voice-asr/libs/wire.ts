// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

import { copySlice, decodeUtf8, encodeUtf8 } from './bytes';

/** 解码后的单条线格式字段项 */
export type WireEntry =
  | { kind: 'varint'; value: bigint }
  | { kind: 'bytes'; value: Uint8Array }
  | { kind: 'fixed'; width: 4 | 8 };

/**
 * Protobuf 二进制线格式写入器（基于可扩容 Uint8Array 与写指针）。
 */
export class WireWriter {
  private buffer: Uint8Array = new Uint8Array(64);
  private cursor = 0;

  private ensure(extra: number): void {
    const needed = this.cursor + extra;
    if (needed <= this.buffer.length) {
      return;
    }
    let nextCap = this.buffer.length > 0 ? this.buffer.length : 64;
    while (nextCap < needed) {
      nextCap *= 2;
    }
    const nextBuf = new Uint8Array(nextCap);
    nextBuf.set(this.buffer.subarray(0, this.cursor));
    this.buffer = nextBuf;
  }

  private writeRawVarint(val: bigint): void {
    let v = BigInt.asUintN(64, val);
    while (v >= 0x80n) {
      this.ensure(1);
      this.buffer[this.cursor++] = Number((v & 0x7fn) | 0x80n);
      v >>= 7n;
    }
    this.ensure(1);
    this.buffer[this.cursor++] = Number(v);
  }

  private writeRawBytes(data: Uint8Array): void {
    this.ensure(data.length);
    this.buffer.set(data, this.cursor);
    this.cursor += data.length;
  }

  /** 写入 varint 字段（wire type 0），负数按 64 位补码 LEB128 编码。 */
  writeVarint(fieldNo: number, value: number | bigint): this {
    const tag = BigInt(fieldNo) << 3n;
    this.writeRawVarint(tag);
    const raw = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    this.writeRawVarint(raw);
    return this;
  }

  /** 写入 length-delimited 字节字段（wire type 2）。 */
  writeBytes(fieldNo: number, payload: Uint8Array): this {
    const tag = (BigInt(fieldNo) << 3n) | 2n;
    this.writeRawVarint(tag);
    this.writeRawVarint(BigInt(payload.length));
    this.writeRawBytes(payload);
    return this;
  }

  /** 写入 UTF-8 字符串字段（wire type 2）。 */
  writeString(fieldNo: number, text: string): this {
    return this.writeBytes(fieldNo, encodeUtf8(text));
  }

  /** 写入嵌套子消息字段（wire type 2）。 */
  writeMessage(fieldNo: number, build: (nested: WireWriter) => void): this {
    const nested = new WireWriter();
    build(nested);
    return this.writeBytes(fieldNo, nested.finish());
  }

  /** 写入 string->string 映射条目子消息（field 1 = key, field 2 = value）。 */
  writeStringEntry(fieldNo: number, key: string, value: string): this {
    return this.writeMessage(fieldNo, (entry) => {
      entry.writeString(1, key).writeString(2, value);
    });
  }

  /** 导出独立 ArrayBuffer 的编码结果。 */
  finish(): Uint8Array {
    return this.buffer.slice(0, this.cursor);
  }
}

function readVarint(input: Uint8Array, pos: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  let cursor = pos;
  while (true) {
    if (cursor >= input.length) {
      throw new Error('unexpected end of varint');
    }
    const byte = input[cursor++];
    if (shift > 63n) {
      throw new Error('varint exceeds 64-bit boundary');
    }
    if (shift === 63n && byte > 0x01) {
      throw new Error('varint exceeds 64-bit boundary');
    }
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return [result, cursor];
    }
    shift += 7n;
  }
}

/**
 * 解码 Protobuf 二进制线格式消息，按字段号分组返回字段项列表。
 */
export function decodeWireMessage(input: Uint8Array): Map<number, WireEntry[]> {
  const fields = new Map<number, WireEntry[]>();
  let pos = 0;

  while (pos < input.length) {
    const [tag, afterTag] = readVarint(input, pos);
    pos = afterTag;
    const wireType = Number(tag & 0x7n);
    const fieldNo = Number(tag >> 3n);

    let entry: WireEntry;
    if (wireType === 0) {
      const [value, afterVal] = readVarint(input, pos);
      pos = afterVal;
      entry = { kind: 'varint', value };
    } else if (wireType === 1) {
      if (pos + 8 > input.length) {
        throw new Error('fixed-width field exceeds input');
      }
      pos += 8;
      entry = { kind: 'fixed', width: 8 };
    } else if (wireType === 2) {
      const [lenBig, afterLen] = readVarint(input, pos);
      pos = afterLen;
      if (lenBig > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('length-delimited payload exceeds input');
      }
      const len = Number(lenBig);
      if (pos + len > input.length) {
        throw new Error('length-delimited payload exceeds input');
      }
      entry = { kind: 'bytes', value: copySlice(input, pos, pos + len) };
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > input.length) {
        throw new Error('fixed-width field exceeds input');
      }
      pos += 4;
      entry = { kind: 'fixed', width: 4 };
    } else {
      throw new Error(`invalid wire type ${wireType}`);
    }

    const list = fields.get(fieldNo);
    if (list) {
      list.push(entry);
    } else {
      fields.set(fieldNo, [entry]);
    }
  }

  return fields;
}

/** 读取指定字段号的第一个有符号 32 位 varint，不存在则返回 null。 */
export function firstInt32(fields: Map<number, WireEntry[]>, fieldNo: number): number | null {
  const entries = fields.get(fieldNo);
  if (!entries) {
    return null;
  }
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (item.kind === 'varint') {
      return Number(BigInt.asIntN(32, item.value));
    }
  }
  return null;
}

/** 读取指定字段号的第一个无符号 64 位 varint，不存在则返回 null。 */
export function firstUint64(fields: Map<number, WireEntry[]>, fieldNo: number): bigint | null {
  const entries = fields.get(fieldNo);
  if (!entries) {
    return null;
  }
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (item.kind === 'varint') {
      return item.value;
    }
  }
  return null;
}

/** 读取指定字段号的第一个字节载荷，不存在则返回 null。 */
export function firstBytes(fields: Map<number, WireEntry[]>, fieldNo: number): Uint8Array | null {
  const entries = fields.get(fieldNo);
  if (!entries) {
    return null;
  }
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (item.kind === 'bytes') {
      return item.value;
    }
  }
  return null;
}

/** 读取指定字段号的第一个 UTF-8 文本，不存在则返回空串。 */
export function firstText(fields: Map<number, WireEntry[]>, fieldNo: number): string {
  const bytes = firstBytes(fields, fieldNo);
  return bytes !== null ? decodeUtf8(bytes) : '';
}
