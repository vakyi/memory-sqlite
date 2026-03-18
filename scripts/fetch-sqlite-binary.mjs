#!/usr/bin/env node

/**
 * better-sqlite3 预编译二进制下载脚本
 *
 * 用于在没有编译工具的环境中下载预编译的 better-sqlite3 二进制文件
 * 支持: Windows (x64/arm64), macOS (x64/arm64), Linux (x64/arm64)
 */

import { existsSync, mkdirSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { arch, platform } from 'node:process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import tar from 'tar';

// 配置
const SQLITE_VERSION = 'v12.8.0';
const BASE_URL = 'https://github.com/WiseLibs/better-sqlite3/releases/download';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PACKAGE_ROOT = join(__dirname, '..');

// 平台映射
const PLATFORM_MAP = {
  'win32': 'windows',
  'darwin': 'macos',
  'linux': 'linux'
};

// 架构映射
const ARCH_MAP = {
  'x64': 'x64',
  'arm64': 'arm64',
  'ia32': 'x86'
};

// 获取下载文件名
function getArtifactFilename() {
  const os = PLATFORM_MAP[platform()];
  const cpu = ARCH_MAP[arch()];

  if (!os) throw new Error(`不支持的操作系统: ${platform()}`);
  if (!cpu) throw new Error(`不支持的架构: ${arch()}`);

  return `better-sqlite3-${SQLITE_VERSION}-${os}-${cpu}.tar.gz`;
}

// 获取目标目录
function getTargetDir() {
  return join(PACKAGE_ROOT, 'node_modules', 'better-sqlite3', 'build', 'Release');
}

// 日志
const log = {
  info: (msg) => console.log(`[INFO] ${msg}`),
  error: (msg) => console.error(`[ERROR] ${msg}`),
  success: (msg) => console.log(`[✓] ${msg}`),
  warn: (msg) => console.warn(`[WARN] ${msg}`)
};

// 下载文件
async function downloadFile(url, destPath) {
  log.info(`下载: ${url}`);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载失败: ${response.status} ${response.statusText}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  await writeFile(destPath, buffer);

  const sizeMB = (buffer.length / 1024 / 1024).toFixed(2);
  log.success(`下载完成: ${sizeMB} MB`);
}

// 解压 .tar.gz
async function extractTarGz(sourcePath, targetDir) {
  log.info('解压文件...');

  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }

  await tar.extract({
    file: sourcePath,
    cwd: targetDir,
    strip: 1
  });

  log.success('解压完成');
}

// 主函数
async function main() {
  console.log('='.repeat(60));
  console.log('better-sqlite3 预编译二进制下载工具');
  console.log('='.repeat(60));
  console.log('');

  log.info(`操作系统: ${platform()} (${PLATFORM_MAP[platform()]})`);
  log.info(`架构: ${arch()} (${ARCH_MAP[arch()]})`);
  log.info(`目标版本: ${SQLITE_VERSION}`);
  console.log('');

  if (!PLATFORM_MAP[platform()] || !ARCH_MAP[arch()]) {
    log.error('当前平台没有可用的预编译版本');
    log.info('请尝试: npm rebuild better-sqlite3');
    process.exit(1);
  }

  const filename = getArtifactFilename();
  const downloadUrl = `${BASE_URL}/${SQLITE_VERSION}/${filename}`;
  const targetDir = getTargetDir();
  const dllName = platform() === 'win32' ? 'better_sqlite3.node' : 'better_sqlite3.node';
  const dllPath = join(targetDir, dllName);

  if (existsSync(dllPath)) {
    log.warn('better-sqlite3 二进制文件已存在');
    if (process.env.FORCE_DOWNLOAD !== '1') {
      log.info('如需重新下载，请设置 FORCE_DOWNLOAD=1');
      process.exit(0);
    }
    log.info('强制重新下载...');
  }

  try {
    const tempDir = join(PACKAGE_ROOT, '.temp-sqlite');
    if (!existsSync(tempDir)) {
      mkdirSync(tempDir, { recursive: true });
    }

    const archivePath = join(tempDir, filename);

    await downloadFile(downloadUrl, archivePath);
    await extractTarGz(archivePath, targetDir);

    if (existsSync(dllPath)) {
      log.success('better-sqlite3 二进制文件安装成功!');
      log.info(`位置: ${dllPath}`);
    } else {
      log.error('安装后未找到预期的二进制文件');
      process.exit(1);
    }

    await rm(archivePath, { force: true });
    await rm(tempDir, { recursive: true, force: true });

    console.log('');
    console.log('='.repeat(60));
    log.success('安装完成!');
    console.log('='.repeat(60));

  } catch (error) {
    log.error(`安装失败: ${error.message}`);
    console.log('');
    log.info('备选方案:');
    log.info('1. 尝试从源码编译: npm rebuild better-sqlite3');
    log.info('2. 使用 fallback 后端: 设置 backend: "fallback"');
    log.info('3. 手动下载预编译版本:');
    log.info(`   ${downloadUrl}`);
    process.exit(1);
  }
}

main().catch(error => {
  log.error(`未处理的错误: ${error}`);
  process.exit(1);
});
