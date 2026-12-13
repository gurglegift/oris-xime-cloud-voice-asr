import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureXipmReady, getRepoRoot, getXipmPath } from './setup-xipm.mjs';

const PLUGIN_DIR = 'plugins/cloud-voice-asr';
const TSCONFIG_PATH = 'plugins/cloud-voice-asr/tsconfig.json';
const BUILD_OUT_DIR = 'build/plugin-js';
const RELEASE_DIR = 'dist';
const BUILT_MAIN_JS = 'build/plugin-js/cloud-voice-asr/main.js';
const TYPESCRIPT_PKG = 'typescript@7.0.2';

function runCommand(cmd, args, cwd, label) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
  });
  if (res.error) {
    throw new Error(`${label} 启动失败: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`${label} 失败（退出码 ${res.status ?? 'null'}）`);
  }
}

function resolveXipmBinary(repoRoot) {
  const xipmPath = getXipmPath(repoRoot);
  if (!fs.existsSync(xipmPath)) {
    throw new Error(`未找到 xipm 可执行文件: ${xipmPath}，请先执行 node scripts/setup-xipm.mjs`);
  }
  return xipmPath;
}

/**
 * 将 JS 源码中的注释、单/双引号字符串、正则字面量与模板字面量静态文本替换为空格，
 * 保留所有换行符与 `${...}` 插值表达式，确保行号、列号与字符偏移 1:1 对齐。
 */
export function maskNonCodePreservingOffsets(source) {
  const out = new Array(source.length);
  const regexPrevTokens = new Set([
    '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>', '/',
  ]);
  const regexPrevKeywords = new Set([
    'return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'await', 'yield', 'else', 'do', 'new',
  ]);

  let i = 0;
  let lastSigChar = '';
  let lastWord = '';
  const tplBraceStack = [];

  const blank = (idx) => {
    const ch = source[idx];
    out[idx] = ch === '\n' || ch === '\r' ? ch : ' ';
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // 处于模板字符串内部文本段
    if (tplBraceStack.length > 0 && tplBraceStack[tplBraceStack.length - 1] === -1) {
      if (ch === '\\') {
        blank(i);
        if (i + 1 < source.length) {
          blank(i + 1);
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }
      if (ch === '`') {
        blank(i);
        tplBraceStack.pop();
        lastSigChar = '`';
        lastWord = '';
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        out[i] = '$';
        out[i + 1] = '{';
        tplBraceStack[tplBraceStack.length - 1] = 1;
        lastSigChar = '{';
        lastWord = '';
        i += 2;
        continue;
      }
      blank(i);
      i += 1;
      continue;
    }

    // 单行注释
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        blank(i);
        i += 1;
      }
      continue;
    }

    // 多行注释
    if (ch === '/' && next === '*') {
      blank(i);
      blank(i + 1);
      i += 2;
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          blank(i);
          blank(i + 1);
          i += 2;
          break;
        }
        blank(i);
        i += 1;
      }
      continue;
    }

    // 单引号 / 双引号字符串
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      blank(i);
      i += 1;
      while (i < source.length) {
        const c = source[i];
        blank(i);
        if (c === '\\') {
          i += 1;
          if (i < source.length) {
            blank(i);
            i += 1;
          }
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      lastSigChar = quote;
      lastWord = '';
      continue;
    }

    // 模板字符串起始
    if (ch === '`') {
      blank(i);
      tplBraceStack.push(-1);
      i += 1;
      continue;
    }

    // 正则字面量判断
    if (ch === '/') {
      const expectsRegex =
        lastSigChar === '' ||
        regexPrevTokens.has(lastSigChar) ||
        regexPrevKeywords.has(lastWord);
      if (expectsRegex) {
        blank(i);
        i += 1;
        let inClass = false;
        while (i < source.length) {
          const c = source[i];
          blank(i);
          if (c === '\\') {
            i += 1;
            if (i < source.length) {
              blank(i);
              i += 1;
            }
            continue;
          }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) {
            i += 1;
            while (i < source.length && /[a-z]/i.test(source[i])) {
              blank(i);
              i += 1;
            }
            break;
          } else if (c === '\n' || c === '\r') {
            i += 1;
            break;
          }
          i += 1;
        }
        lastSigChar = '/';
        lastWord = '';
        continue;
      }
    }

    // 处理模板插值内花括号配对
    if (tplBraceStack.length > 0 && tplBraceStack[tplBraceStack.length - 1] > 0) {
      if (ch === '{') {
        tplBraceStack[tplBraceStack.length - 1] += 1;
      } else if (ch === '}') {
        tplBraceStack[tplBraceStack.length - 1] -= 1;
        if (tplBraceStack[tplBraceStack.length - 1] === 0) {
          out[i] = '}';
          tplBraceStack[tplBraceStack.length - 1] = -1;
          lastSigChar = '}';
          lastWord = '';
          i += 1;
          continue;
        }
      }
    }

    out[i] = ch;
    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) {
        if (lastSigChar === 'w') {
          lastWord += ch;
        } else {
          lastWord = ch;
        }
        lastSigChar = 'w';
      } else {
        lastSigChar = ch;
        lastWord = '';
      }
    }
    i += 1;
  }

  return out.join('');
}

function getLineCol(text, index) {
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNl = i;
    }
  }
  return { line, col: index - lastNl };
}

export function scanForbiddenApis(source) {
  const masked = maskNonCodePreservingOffsets(source);
  const rules = [
    {
      label: 'forbidden global call',
      regex: /(?<![.`'"\w$])(setTimeout|setInterval|clearTimeout|clearInterval|setImmediate|queueMicrotask|fetch|XMLHttpRequest|WebSocket|URLSearchParams|require)\s*\(/g,
    },
    {
      label: 'forbidden constructor',
      regex: /(?<![.`'"\w$])new\s+(URL|URLSearchParams|WebSocket|XMLHttpRequest|Intl(?:\.\w+)?)\b/g,
    },
    {
      label: 'forbidden host/node global access',
      regex: /(?<![.`'"\w$])(Buffer|process|Intl|URL)\./g,
    },
    {
      label: 'forbidden globalThis alias access',
      regex: /(?<![.`'"\w$])(?:globalThis|global|self|window)\.(setTimeout|setInterval|clearTimeout|clearInterval|setImmediate|queueMicrotask|fetch|XMLHttpRequest|WebSocket|URL|URLSearchParams|Buffer|process|Intl|require)\b/g,
    },
  ];

  const hits = [];
  const seen = new Set();

  for (const rule of rules) {
    rule.regex.lastIndex = 0;
    let m;
    while ((m = rule.regex.exec(masked)) !== null) {
      const idx = m.index;
      const key = `${idx}:${m[0]}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const { line, col } = getLineCol(source, idx);
      const start = Math.max(0, idx - 40);
      const end = Math.min(source.length, idx + m[0].length + 40);
      const snippet = source.slice(start, end).replace(/\r?\n/g, '\\n');
      hits.push({
        line,
        col,
        token: m[0].trim(),
        label: rule.label,
        snippet,
      });
    }
  }

  hits.sort((a, b) => a.line - b.line || a.col - b.col);
  return hits;
}

export function stepCheck(repoRoot) {
  console.log('=== xipm check ===');
  const xipm = resolveXipmBinary(repoRoot);
  runCommand(xipm, ['check', PLUGIN_DIR], repoRoot, 'xipm check');
}

export function stepTypecheck(repoRoot) {
  console.log(`=== TypeScript 严格类型检查 (${TYPESCRIPT_PKG}) ===`);
  const tscArgs = ['--yes', '-p', TYPESCRIPT_PKG, 'tsc', '-p', TSCONFIG_PATH, '--noEmit'];
  if (process.platform === 'win32') {
    runCommand('cmd.exe', ['/d', '/s', '/c', 'npx', ...tscArgs], repoRoot, 'tsc --noEmit');
  } else {
    runCommand('npx', tscArgs, repoRoot, 'tsc --noEmit');
  }
}

export function stepBuild(repoRoot) {
  console.log('=== xipm build ===');
  const xipm = resolveXipmBinary(repoRoot);
  runCommand(xipm, ['build', PLUGIN_DIR, '--out', BUILD_OUT_DIR], repoRoot, 'xipm build');
}

export function stepAuditApi(repoRoot) {
  console.log('=== QuickJS 沙箱禁用 API 静态审计 ===');
  const targetFile = path.join(repoRoot, BUILT_MAIN_JS);
  if (!fs.existsSync(targetFile)) {
    throw new Error(`未找到编译产物: ${targetFile}，请先执行 build`);
  }
  const source = fs.readFileSync(targetFile, 'utf8');
  const hits = scanForbiddenApis(source);
  if (hits.length > 0) {
    console.error(`发现 ${hits.length} 处 QuickJS 沙箱不可用 API 调用:`);
    for (const hit of hits) {
      console.error(`  L${hit.line}:${hit.col} [${hit.label}] ${hit.token} -> ...${hit.snippet}...`);
    }
    throw new Error(`audit-api 检测到 ${hits.length} 处禁用 API`);
  }
  console.log('CLEAN: 0 forbidden APIs');
}

export function stepTest(repoRoot) {
  console.log('=== xipm test ===');
  const xipm = resolveXipmBinary(repoRoot);
  runCommand(xipm, ['test', PLUGIN_DIR], repoRoot, 'xipm test');
}

export function stepPack(repoRoot) {
  console.log('=== xipm pack ===');
  const xipm = resolveXipmBinary(repoRoot);
  runCommand(
    xipm,
    ['pack', PLUGIN_DIR, '--out', BUILD_OUT_DIR, '--release-dir', RELEASE_DIR],
    repoRoot,
    'xipm pack',
  );
}

export async function main(argv = process.argv.slice(2)) {
  const repoRoot = getRepoRoot();
  const cmd = argv[0] || 'all';

  switch (cmd) {
    case 'all':
    case 'package': {
      await ensureXipmReady({ repoRoot });
      stepCheck(repoRoot);
      stepTypecheck(repoRoot);
      stepBuild(repoRoot);
      stepAuditApi(repoRoot);
      stepTest(repoRoot);
      stepPack(repoRoot);
      console.log('全部构建、审计、测试与打包步骤已通过。');
      break;
    }
    case 'check':
      await ensureXipmReady({ repoRoot });
      stepCheck(repoRoot);
      break;
    case 'typecheck':
      await ensureXipmReady({ repoRoot });
      stepTypecheck(repoRoot);
      break;
    case 'build':
      await ensureXipmReady({ repoRoot });
      stepBuild(repoRoot);
      break;
    case 'audit-api':
      stepAuditApi(repoRoot);
      break;
    case 'test':
      await ensureXipmReady({ repoRoot });
      stepTest(repoRoot);
      break;
    case 'pack':
      await ensureXipmReady({ repoRoot });
      stepPack(repoRoot);
      break;
    default:
      throw new Error(
        `未知子命令: ${cmd}。可用命令: all | package | check | typecheck | build | audit-api | test | pack`,
      );
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isDirectExecution) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
