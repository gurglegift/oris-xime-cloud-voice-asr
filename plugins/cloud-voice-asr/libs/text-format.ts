// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

import { encodeUtf8 } from './bytes';
import type { PunctuationMode, TextFormatOptions } from './types';

/** 词表替换规则条目 */
export interface GlossaryEntry {
  from: string;
  to: string;
  tokens: string[];
}

const SEPARATOR_CHARS = new Set(
  Array.from('，。！？；：、,.!?;:…—～"\'“”‘’「」『』（）()【】《》〈〉·-'),
);

const CLOSING_WRAPPERS = new Set(Array.from('”’」』）】》〉"\')]'));
const PERIOD_MARKS = new Set(Array.from('。．.'));
const SENTENCE_MARKS = new Set(Array.from('，。！？；：、,.!?;:…—～'));

const POLISH_ENDPOINT =
  'https://ime.oceancloudapi.com/api/v2/ai/text_organization?aid=685343&device_platform=windows&os=windows&channel=release';

function isSeparatorChar(ch: string): boolean {
  return /\s/.test(ch) || SEPARATOR_CHARS.has(ch);
}

/**
 * 展开替换文本中的轻量转义序列（\s/\t/\n/\0/\\），其余未知转义及末尾孤立反斜杠原样保留。
 */
export function expandEscapes(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) {
      out += '\\';
      break;
    }
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case 's':
        out += ' ';
        break;
      case 't':
        out += '\t';
        break;
      case 'n':
        out += '\n';
        break;
      case '0':
        break;
      case '\\':
        out += '\\';
        break;
      default:
        out += '\\' + next;
        break;
    }
  }
  return out;
}

/**
 * 解析热词/替换词表文本，按原词去重（后者覆盖前者）并按有效字符数降序返回。
 */
export function parseGlossary(raw: string): GlossaryEntry[] {
  if (!raw) {
    return [];
  }
  const deduped = new Map<string, GlossaryEntry>();
  const lines = raw.split(/\r\n?|\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const match = /^(.*?)(?:->|=>|→)(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const from = match[1].trim();
    const rawTo = match[2].trim();
    if (!from || !rawTo) {
      continue;
    }
    const tokens = Array.from(from).filter((ch) => !isSeparatorChar(ch));
    if (tokens.length === 0) {
      continue;
    }
    deduped.set(from, {
      from,
      to: expandEscapes(rawTo),
      tokens,
    });
  }

  return Array.from(deduped.values()).sort((a, b) => b.tokens.length - a.tokens.length);
}

/**
 * 基于忽略分隔符的字符流与首字符分桶索引，执行单遍贪心最长词表替换。
 */
export function applyGlossary(input: string, rawGlossary: string): string {
  if (!input || !rawGlossary) {
    return input;
  }
  const entries = parseGlossary(rawGlossary);
  if (entries.length === 0) {
    return input;
  }

  const buckets = new Map<string, GlossaryEntry[]>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const head = entry.tokens[0];
    const list = buckets.get(head);
    if (list) {
      list.push(entry);
    } else {
      buckets.set(head, [entry]);
    }
  }

  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const ch of input) {
    const nextOffset = offset + ch.length;
    if (!isSeparatorChar(ch)) {
      chars.push(ch);
      starts.push(offset);
      ends.push(nextOffset);
    }
    offset = nextOffset;
  }

  if (chars.length === 0) {
    return input;
  }

  let out = '';
  let rawPos = 0;
  let i = 0;

  while (i < chars.length) {
    const bucket = buckets.get(chars[i]);
    let matched: GlossaryEntry | null = null;

    if (bucket) {
      for (let b = 0; b < bucket.length; b++) {
        const candidate = bucket[b];
        const len = candidate.tokens.length;
        if (i + len > chars.length) {
          continue;
        }
        let ok = true;
        for (let k = 1; k < len; k++) {
          if (chars[i + k] !== candidate.tokens[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          matched = candidate;
          break;
        }
      }
    }

    if (matched) {
      out += input.slice(rawPos, starts[i]) + matched.to;
      rawPos = ends[i + matched.tokens.length - 1];
      i += matched.tokens.length;
    } else {
      i += 1;
    }
  }

  if (rawPos === 0) {
    return input;
  }
  return out + input.slice(rawPos);
}

/**
 * 归一化标点处理模式设置值。
 */
export function resolvePunctuationStyle(raw: string | null | undefined): PunctuationMode {
  const value = (raw ?? '').trim();
  if (value === '句末不加句号' || value === '去句末句号' || value === 'remove_period') {
    return '句末不加句号';
  }
  if (value === '句末不加标点' || value === '去句末标点' || value === 'remove_trailing') {
    return '句末不加标点';
  }
  return '保留所有标点';
}

/**
 * 解析短句去标点字数阈值（0 表示不启用，上限 200）。
 */
export function resolveShortSentenceLimit(raw: string | null | undefined): number {
  const text = (raw ?? '').trim();
  if (!text || text === '0' || text === '不启用') {
    return 0;
  }
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) {
    return 0;
  }
  return Math.min(Math.floor(n), 200);
}

function stripSuffixMarks(line: string, marks: Set<string>): string {
  const trimmed = line.trimEnd();
  if (!trimmed) {
    return '';
  }
  const glyphs = Array.from(trimmed);
  let wrapperStart = glyphs.length;
  while (wrapperStart > 0 && CLOSING_WRAPPERS.has(glyphs[wrapperStart - 1])) {
    wrapperStart--;
  }
  let markStart = wrapperStart;
  while (markStart > 0 && marks.has(glyphs[markStart - 1])) {
    markStart--;
  }
  if (markStart === wrapperStart) {
    return trimmed;
  }
  return glyphs.slice(0, markStart).join('') + glyphs.slice(wrapperStart).join('');
}

/**
 * 按行执行短句去标点与句末标点裁剪。
 */
export function applyLinePunctuation(
  input: string,
  style: PunctuationMode,
  shortLimit = 0,
): string {
  const normalized = input.replace(/\r\n?|\n/g, '\n').trim();
  if (!normalized) {
    return '';
  }

  const lines = normalized.split('\n');
  const outLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (shortLimit > 0 && Array.from(line.trimEnd()).length <= shortLimit) {
      line = stripSuffixMarks(line, SENTENCE_MARKS);
    }
    if (style === '句末不加句号') {
      line = stripSuffixMarks(line, PERIOD_MARKS);
    } else if (style === '句末不加标点') {
      line = stripSuffixMarks(line, SENTENCE_MARKS);
    }
    outLines.push(line);
  }

  return outLines.join('\n').trim();
}

/**
 * 调用远端文本润色接口；失败或无需改写时回退原始文本。
 */
export async function requestTextPolish(input: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed) {
    return input;
  }

  const body = encodeUtf8(
    JSON.stringify({
      query: trimmed,
      scene: 6,
      stream: false,
      space_at_cn_en_nb: 0,
    }),
  );

  try {
    const resp = await host.http.request(
      'POST',
      POLISH_ENDPOINT,
      { 'Content-Type': 'application/json' },
      body,
      2000,
    );
    if (resp.status >= 200 && resp.status < 300) {
      const parsed = JSON.parse(resp.text) as {
        code?: number;
        data?: { no_rewrite?: boolean; content?: string };
      };
      if (
        parsed &&
        parsed.code === 0 &&
        parsed.data &&
        parsed.data.no_rewrite !== true &&
        typeof parsed.data.content === 'string' &&
        parsed.data.content.length > 0
      ) {
        const formatted = parsed.data.content
          .replace(/\r+\n?/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (formatted.length > 0) {
          return formatted;
        }
      }
    }
    return input;
  } catch (err) {
    host.log('text polish skipped: ' + String((err as Error)?.message || err));
    return input;
  }
}

/**
 * 依次执行空白修剪、可选智能润色、可选热词词表替换与标点裁剪。
 */
export async function formatFinalText(
  input: string,
  options: TextFormatOptions,
): Promise<string> {
  let text = input.trim();
  if (!text) {
    return '';
  }
  if (options.smartPolish) {
    text = await requestTextPolish(text);
  }
  if (options.hotwords) {
    text = applyGlossary(text, options.hotwords);
  }
  return applyLinePunctuation(text, options.punctuationMode, options.shortNoPunct);
}
