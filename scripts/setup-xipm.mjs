import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * 升级 xipm 版本指南：
 * 1. 更新 DEFAULT_RELEASE_TAG（例如 'v3.6.0' -> 'v3.7.0'）；
 * 2. 根据目标 Release 的官方资产校验和，更新下方 PLATFORMS 中对应平台的 asset 与 archiveSha256；
 * 3. 可通过环境变量 XIPM_MIRROR_BASE 覆盖下载源前缀（默认 https://github.com/ximeiorg/Xime/releases/download），
 *    或同时指定 XIPM_RELEASE_TAG 与 XIPM_ARCHIVE_SHA256 进行临时版本测试。
 */
const DEFAULT_RELEASE_TAG = 'v3.6.0';
const DEFAULT_MIRROR_BASE = 'https://github.com/ximeiorg/Xime/releases/download';

const PLATFORMS = Object.freeze({
  'win32-x64': {
    asset: 'xipm-0.2.0-x86_64-pc-windows-msvc.zip',
    archiveSha256: '5ef16ab25868000c47b524ea21e8e6ddc4cbbb2e324a9c12ba54d18ef0b313ed',
    binName: 'xipm.exe',
  },
  'linux-x64': {
    asset: 'xipm-0.2.0-x86_64-unknown-linux-gnu.tar.gz',
    archiveSha256: 'deaf3336a511b9278736323de3d2694456eeb92a79e26be842a8571cde08bc9e',
    binName: 'xipm',
  },
  'linux-arm64': {
    asset: 'xipm-0.2.0-aarch64-unknown-linux-gnu.tar.gz',
    archiveSha256: '30b61589a12589099efd296c0088ce7d13b0300ff3b980d577269aed2fcb7ec6',
    binName: 'xipm',
  },
  'darwin-x64': {
    asset: 'xipm-0.2.0-x86_64-apple-darwin.tar.gz',
    archiveSha256: 'ca799f3777ec8701135ba28798b0e5d7f9b6bfb3ac6692ebbe816e7b49d02398',
    binName: 'xipm',
  },
  'darwin-arm64': {
    asset: 'xipm-0.2.0-aarch64-apple-darwin.tar.gz',
    archiveSha256: 'e771fa5963b0f0be1931d553ebf9e2a920f3317d0644030c81e63bea1a36698e',
    binName: 'xipm',
  },
});

export function getRepoRoot() {
  const __filename = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(__filename), '..');
}

export function getPlatformTarget(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  const target = PLATFORMS[key];
  if (!target) {
    throw new Error(
      `不支持的平台架构: ${key}。当前支持: ${Object.keys(PLATFORMS).join(', ')}`,
    );
  }
  return { key, ...target };
}

export function getXipmPath(repoRoot = getRepoRoot()) {
  const target = getPlatformTarget();
  return path.join(repoRoot, '.tools', target.binName);
}

function getReleaseConfig(target) {
  const releaseTag = process.env.XIPM_RELEASE_TAG || DEFAULT_RELEASE_TAG;
  const mirrorBase = (process.env.XIPM_MIRROR_BASE || DEFAULT_MIRROR_BASE).replace(/\/+$/, '');
  const archiveSha256 = (
    process.env.XIPM_RELEASE_TAG && process.env.XIPM_ARCHIVE_SHA256
      ? process.env.XIPM_ARCHIVE_SHA256
      : target.archiveSha256
  ).toLowerCase();
  const downloadUrl = `${mirrorBase}/${releaseTag}/${target.asset}`;
  return { releaseTag, mirrorBase, archiveSha256, downloadUrl };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex').toLowerCase();
}

function readMeta(metaPath) {
  if (!fs.existsSync(metaPath)) return null;
  try {
    const raw = fs.readFileSync(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function rmSafe(targetPath) {
  if (fs.existsSync(targetPath)) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function findFileRecursive(dir, filename) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === filename) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursive(full, filename);
      if (nested) return nested;
    }
  }
  return null;
}

async function downloadFile(url, destPath) {
  rmSafe(destPath);
  const errors = [];

  if (typeof globalThis.fetch === 'function') {
    try {
      const init = { redirect: 'follow' };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        init.signal = AbortSignal.timeout(120_000);
      }
      const res = await globalThis.fetch(url, init);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const arrBuf = await res.arrayBuffer();
      fs.writeFileSync(destPath, Buffer.from(arrBuf));
      return;
    } catch (err) {
      rmSafe(destPath);
      errors.push(`fetch 失败: ${err?.message || String(err)}`);
    }
  } else {
    errors.push('当前 Node 环境不支持全局 fetch');
  }

  const curlCmd = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const curlRes = spawnSync(
    curlCmd,
    ['-fL', '--connect-timeout', '15', '--max-time', '900', '-o', destPath, url],
    { stdio: 'inherit' },
  );
  if (curlRes.status === 0 && fs.existsSync(destPath)) {
    return;
  }
  rmSafe(destPath);
  const curlErr = curlRes.error
    ? curlRes.error.message
    : `退出码 ${curlRes.status ?? 'null'}`;
  errors.push(`${curlCmd} 回退下载失败: ${curlErr}`);

  throw new Error(`下载 xipm 失败 (${url}):\n  - ${errors.join('\n  - ')}`);
}

function extractArchive(archivePath, extractDir) {
  rmSafe(extractDir);
  fs.mkdirSync(extractDir, { recursive: true });

  if (archivePath.endsWith('.tar.gz') || archivePath.endsWith('.tgz')) {
    const res = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], {
      stdio: 'inherit',
    });
    if (res.status !== 0) {
      throw new Error(
        `tar 解压 .tar.gz 失败 (退出码 ${res.status ?? 'null'}${res.error ? `: ${res.error.message}` : ''})`,
      );
    }
    return;
  }

  if (archivePath.endsWith('.zip')) {
    const tarRes = spawnSync('tar', ['-xf', archivePath, '-C', extractDir], {
      stdio: 'pipe',
    });
    if (tarRes.status === 0) {
      return;
    }

    if (process.platform === 'win32') {
      const esc = (p) => p.replace(/'/g, "''");
      const psCmd = `Expand-Archive -LiteralPath '${esc(archivePath)}' -DestinationPath '${esc(extractDir)}' -Force`;
      const psRes = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], {
        stdio: 'inherit',
      });
      if (psRes.status === 0) {
        return;
      }
      throw new Error(
        `解压 .zip 失败（tar 与 PowerShell Expand-Archive 均失败，退出码 ${psRes.status ?? 'null'}）`,
      );
    }

    const unzipRes = spawnSync('unzip', ['-oq', archivePath, '-d', extractDir], {
      stdio: 'inherit',
    });
    if (unzipRes.status === 0) {
      return;
    }
    throw new Error(
      `解压 .zip 失败（tar 与 unzip 均失败，退出码 ${unzipRes.status ?? 'null'}）`,
    );
  }

  throw new Error(`未知归档格式: ${archivePath}`);
}

function extractDts(xipmBin, repoRoot) {
  const toolsDir = path.join(repoRoot, '.tools');
  const sdkTmpDir = path.join(toolsDir, 'sdk_tmp');
  const dtsTarget = path.join(repoRoot, 'plugins', 'cloud-voice-asr', 'xime-plugin.d.ts');

  rmSafe(sdkTmpDir);
  fs.mkdirSync(sdkTmpDir, { recursive: true });

  try {
    console.log('正在通过 xipm init 提取 xime-plugin.d.ts...');
    const res = spawnSync(
      xipmBin,
      ['init', '_sdk_tmp', '--type', 'speech', '--parent', sdkTmpDir],
      { cwd: repoRoot, stdio: 'inherit' },
    );
    if (res.status !== 0) {
      throw new Error(
        `xipm init 提取 xime-plugin.d.ts 失败 (退出码 ${res.status ?? 'null'}${res.error ? `: ${res.error.message}` : ''})`,
      );
    }

    const extractedDts = path.join(sdkTmpDir, '_sdk_tmp', 'xime-plugin.d.ts');
    if (!fs.existsSync(extractedDts)) {
      throw new Error(`未找到提取后的类型文件: ${extractedDts}`);
    }

    fs.mkdirSync(path.dirname(dtsTarget), { recursive: true });
    fs.copyFileSync(extractedDts, dtsTarget);
    console.log(`xime-plugin.d.ts 提取完成: ${dtsTarget}`);
    return dtsTarget;
  } finally {
    rmSafe(sdkTmpDir);
  }
}

export async function ensureXipmReady(options = {}) {
  const forceDts = Boolean(options.forceDts);
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : getRepoRoot();
  const target = getPlatformTarget();
  const cfg = getReleaseConfig(target);

  const toolsDir = path.join(repoRoot, '.tools');
  const xipmBin = path.join(toolsDir, target.binName);
  const metaPath = path.join(toolsDir, 'xipm-meta.json');
  const dtsPath = path.join(repoRoot, 'plugins', 'cloud-voice-asr', 'xime-plugin.d.ts');

  fs.mkdirSync(toolsDir, { recursive: true });

  let updatedBinary = false;
  const meta = readMeta(metaPath);
  const hasCachedMeta =
    meta &&
    meta.releaseTag === cfg.releaseTag &&
    meta.asset === target.asset &&
    meta.archiveSha256 === cfg.archiveSha256 &&
    typeof meta.binarySha256 === 'string' &&
    meta.binarySha256.length === 64;

  if (fs.existsSync(xipmBin) && hasCachedMeta) {
    const actualBinSha = sha256File(xipmBin);
    if (actualBinSha === meta.binarySha256.toLowerCase()) {
      console.log(`已缓存 xipm (${cfg.releaseTag} / ${target.key}) 且 SHA-256 校验通过: ${xipmBin}`);
    } else {
      console.log('检测到本地 xipm 二进制哈希与元数据不一致，将重新下载安装...');
      updatedBinary = true;
    }
  } else {
    if (fs.existsSync(xipmBin)) {
      console.log(`检测到本地 xipm 缺少有效元数据或版本已变更（目标 ${cfg.releaseTag}），将重新下载安装...`);
    }
    updatedBinary = true;
  }

  if (updatedBinary) {
    const archivePath = path.join(toolsDir, target.asset);
    const extractDir = path.join(toolsDir, 'extract_tmp');

    try {
      console.log(`正在下载 xipm (${cfg.releaseTag} / ${target.key}): ${cfg.downloadUrl}`);
      await downloadFile(cfg.downloadUrl, archivePath);

      const actualArchiveSha = sha256File(archivePath);
      if (actualArchiveSha !== cfg.archiveSha256) {
        throw new Error(
          `xipm 归档 SHA-256 校验失败！\n  期望: ${cfg.archiveSha256}\n  实际: ${actualArchiveSha}`,
        );
      }
      console.log(`归档 SHA-256 校验通过: ${actualArchiveSha}`);

      extractArchive(archivePath, extractDir);

      const foundBin = findFileRecursive(extractDir, target.binName);
      if (!foundBin) {
        throw new Error(`解压后未在归档中找到 ${target.binName}`);
      }

      fs.copyFileSync(foundBin, xipmBin);
      if (process.platform !== 'win32') {
        fs.chmodSync(xipmBin, 0o755);
      }

      const binarySha256 = sha256File(xipmBin);
      const nextMeta = {
        releaseTag: cfg.releaseTag,
        asset: target.asset,
        archiveSha256: cfg.archiveSha256,
        binarySha256,
      };
      fs.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');
      console.log(`xipm 安装完成: ${xipmBin}`);
    } finally {
      rmSafe(extractDir);
      rmSafe(archivePath);
    }
  }

  let updatedDts = false;
  if (!fs.existsSync(dtsPath) || updatedBinary || forceDts) {
    extractDts(xipmBin, repoRoot);
    updatedDts = true;
  } else {
    console.log(`已存在 xime-plugin.d.ts，跳过提取: ${dtsPath}`);
  }

  return { xipmPath: xipmBin, dtsPath, updatedBinary, updatedDts };
}

export async function main(argv = process.argv.slice(2)) {
  const forceDts = argv.includes('--force-dts');
  await ensureXipmReady({ forceDts });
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
