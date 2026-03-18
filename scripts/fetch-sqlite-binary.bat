@echo off
REM better-sqlite3 预编译二进制下载脚本 (Windows 批处理版本)

setlocal enabledelayedexpansion

set VERSION=v12.8.0
set BASE_URL=https://github.com/WiseLibs/better-sqlite3/releases/download

echo ============================================================
echo better-sqlite3 预编译二进制下载工具
echo ============================================================
echo.

REM 检测架构
set CPU=x64
if "%PROCESSOR_ARCHITECTURE%"=="ARM64" set CPU=arm64
if "%PROCESSOR_ARCHITEW6432%"=="AMD64" set CPU=x64
if "%PROCESSOR_ARCHITECTURE%"=="x86" (
    if not defined PROCESSOR_ARCHITEW6432 set CPU=x86
)

echo [INFO] 操作系统: Windows
echo [INFO] 架构: %CPU%
echo [INFO] 目标版本: %VERSION%
echo.

REM 文件名
set FILENAME=better-sqlite3-%VERSION%-windows-%CPU%.tar.gz
set DOWNLOAD_URL=%BASE_URL%/%VERSION%/%FILENAME%

REM 获取脚本目录
set SCRIPT_DIR=%~dp0
set PACKAGE_ROOT=%SCRIPT_DIR%..
set TARGET_DIR=%PACKAGE_ROOT%\node_modules\better-sqlite3\build\Release
set DLL_PATH=%TARGET_DIR%\better_sqlite3.node

REM 检查是否已安装
if exist "%DLL_PATH%" (
    echo [WARN] better-sqlite3 二进制文件已存在
    if not "%FORCE_DOWNLOAD%"=="1" (
        echo [INFO] 如需重新下载，请设置 FORCE_DOWNLOAD=1
        exit /b 0
    )
    echo [INFO] 强制重新下载...
)

REM 临时目录
set TEMP_DIR=%PACKAGE_ROOT%\.temp-sqlite
if not exist "%TEMP_DIR%" mkdir "%TEMP_DIR%"
set ARCHIVE_PATH=%TEMP_DIR%\%FILENAME%

REM 下载 (使用 PowerShell)
echo [INFO] 下载: %DOWNLOAD_URL%
powershell -Command "& {Invoke-WebRequest -Uri '%DOWNLOAD_URL%' -OutFile '%ARCHIVE_PATH%' -UseBasicParsing}"

if errorlevel 1 (
    echo [ERROR] 下载失败
    exit /b 1
)

REM 获取文件大小
for %%A in ("%ARCHIVE_PATH%") do set SIZE=%%~zA
set /a SIZEMB=!SIZE! / 1048576
echo [✓] 下载完成: !SIZEMB! MB

REM 解压 (使用 tar，Windows 10 1803+ 内置)
echo [INFO] 解压文件...
if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%"

tar -xzf "%ARCHIVE_PATH%" -C "%TARGET_DIR%" --strip-components=1

if errorlevel 1 (
    echo [ERROR] 解压失败 (可能需要 Windows 10 1803 或更高版本)
    echo [INFO] 备选方案: 运行 node scripts/fetch-sqlite-binary.mjs
    exit /b 1
)

echo [✓] 解压完成

REM 验证
if exist "%DLL_PATH%" (
    echo [✓] better-sqlite3 二进制文件安装成功!
    echo [INFO] 位置: %DLL_PATH%
) else (
    echo [ERROR] 安装后未找到预期的二进制文件
    exit /b 1
)

REM 清理
del "%ARCHIVE_PATH%" 2>nul
rmdir "%TEMP_DIR%" 2>nul

echo.
echo ============================================================
echo [✓] 安装完成!
echo ============================================================

endlocal
