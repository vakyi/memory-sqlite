#!/bin/bash

# better-sqlite3 预编译二进制下载脚本 (Shell 版本)
# 用于 Linux/macOS 系统

set -e

VERSION="v12.8.0"
BASE_URL="https://github.com/WiseLibs/better-sqlite3/releases/download"

# 检测系统
OS="$(uname -s)"
case "$OS" in
  Linux*)  PLATFORM="linux" ;;
  Darwin*) PLATFORM="macos" ;;
  MINGW*|MSYS*|CYGWIN*) PLATFORM="windows" ;;
  *) echo "不支持的操作系统: $OS"; exit 1 ;;
esac

# 检测架构
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64*)  CPU="x64" ;;
  i686*)    CPU="x86" ;;
  aarch64*|arm64*) CPU="arm64" ;;
  armv7l*)  CPU="arm" ;;
  *) echo "不支持的架构: $ARCH"; exit 1 ;;
esac

echo "============================================================"
echo "better-sqlite3 预编译二进制下载工具"
echo "============================================================"
echo ""
echo "[INFO] 操作系统: $OS ($PLATFORM)"
echo "[INFO] 架构: $ARCH ($CPU)"
echo "[INFO] 目标版本: $VERSION"
echo ""

# 文件名
FILENAME="better-sqlite3-${VERSION}-${PLATFORM}-${CPU}.tar.gz"
DOWNLOAD_URL="${BASE_URL}/${VERSION}/${FILENAME}"

# 目标目录
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PACKAGE_ROOT="$(dirname "$SCRIPT_DIR")"
TARGET_DIR="$PACKAGE_ROOT/node_modules/better-sqlite3/build/Release"

# DLL 文件名
if [ "$PLATFORM" = "windows" ]; then
  DLL_NAME="better_sqlite3.node"
else
  DLL_NAME="better_sqlite3.node"
fi

DLL_PATH="$TARGET_DIR/$DLL_NAME"

# 检查是否已安装
if [ -f "$DLL_PATH" ]; then
  echo "[WARN] better-sqlite3 二进制文件已存在"
  if [ "$FORCE_DOWNLOAD" != "1" ]; then
    echo "[INFO] 如需重新下载，请设置 FORCE_DOWNLOAD=1"
    exit 0
  fi
  echo "[INFO] 强制重新下载..."
fi

# 临时目录
TEMP_DIR="$PACKAGE_ROOT/.temp-sqlite"
mkdir -p "$TEMP_DIR"
ARCHIVE_PATH="$TEMP_DIR/$FILENAME"

# 下载
echo "[INFO] 下载: $DOWNLOAD_URL"
if command -v curl >/dev/null 2>&1; then
  curl -L -o "$ARCHIVE_PATH" "$DOWNLOAD_URL"
elif command -v wget >/dev/null 2>&1; then
  wget -O "$ARCHIVE_PATH" "$DOWNLOAD_URL"
else
  echo "[ERROR] 需要 curl 或 wget 来下载文件"
  exit 1
fi

if [ $? -ne 0 ]; then
  echo "[ERROR] 下载失败"
  exit 1
fi

# 显示文件大小
FILE_SIZE=$(du -h "$ARCHIVE_PATH" | cut -f1)
echo "[✓] 下载完成: $FILE_SIZE"

# 解压
echo "[INFO] 解压文件..."
mkdir -p "$TARGET_DIR"
tar -xzf "$ARCHIVE_PATH" -C "$TARGET_DIR" --strip-components=1

if [ $? -eq 0 ]; then
  echo "[✓] 解压完成"
else
  echo "[ERROR] 解压失败"
  exit 1
fi

# 验证
if [ -f "$DLL_PATH" ]; then
  echo "[✓] better-sqlite3 二进制文件安装成功!"
  echo "[INFO] 位置: $DLL_PATH"
else
  echo "[ERROR] 安装后未找到预期的二进制文件"
  exit 1
fi

# 清理
rm -f "$ARCHIVE_PATH"
rm -rf "$TEMP_DIR"

echo ""
echo "============================================================"
echo "[✓] 安装完成!"
echo "============================================================"
