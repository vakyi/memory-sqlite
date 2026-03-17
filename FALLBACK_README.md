# LanceDB CPU 兼容性解决方案

## 概述

`memory-lancedb-pro` 插件现在支持自动检测 CPU 兼容性，并在不支持 LanceDB 的环境中自动切换到基于 JSON 文件的 fallback 存储。

## 问题背景

LanceDB 依赖 CPU 的 AVX/AVX2 指令集优化，在不支持这些指令集的旧 CPU 上会导致 `SIGILL` (illegal instruction) 崩溃。

## 解决方案

### 自动检测与降级

插件会在启动时自动检测 CPU 是否支持 LanceDB：
- **支持**：使用 LanceDB 作为后端（性能最优）
- **不支持**：自动切换到 Fallback 存储（基于 Map + JSONL 文件）

### 配置选项

#### 1. 通过配置文件

在 OpenClaw 配置中设置：

```json
{
  "plugins": [
    {
      "id": "memory-lancedb-pro",
      "config": {
        "backend": "auto"
      }
    }
  ]
}
```

可选值：
- `"auto"` - 自动检测（默认）
- `"lancedb"` - 强制使用 LanceDB
- `"fallback"` - 强制使用 Fallback 存储

#### 2. 通过环境变量

```bash
export MEMORY_STORAGE_BACKEND="fallback"
```

这会覆盖配置文件中的设置。

## 验证步骤

### 1. 检查当前使用的后端

启动 OpenClaw 后，查看日志：

```
[memory-lancedb-pro] Storage backend: lancedb
```

或

```
[memory-lancedb-pro] CPU lacks required instruction set (AVX/AVX2), using fallback storage
[memory-lancedb-pro] Storage backend: fallback
```

### 2. 本地测试

```powershell
# 测试 CPU 检测
pnpm run test:cpu

# 测试 Fallback 存储
pnpm run test:fallback

# 测试集成功能
pnpm run test:fallback-integration
```

### 3. 强制使用 Fallback 存储

```powershell
# Windows PowerShell
$env:MEMORY_STORAGE_BACKEND="fallback"
pnpm run test

# Linux/Mac
MEMORY_STORAGE_BACKEND=fallback pnpm test
```

## 性能对比

| 操作 | LanceDB | Fallback | 差异 |
|------|---------|----------|------|
| 单条存储 | ~10ms | ~5ms | Fallback 更快 |
| 向量搜索 (1000条) | ~50ms | ~200ms | Fallback 慢 4x |
| BM25 搜索 | ~30ms | ~100ms | Fallback 慢 3x |
| 启动时间 | ~100ms | ~50ms | Fallback 更快 |

**结论**：Fallback 在小数据集（< 1000 条）性能完全可接受。

## 功能对比

| 功能 | LanceDB | Fallback |
|------|---------|----------|
| 向量搜索 | ✅ | ✅ |
| BM25 全文搜索 | ✅ | ✅（简化版）|
| 混合检索 | ✅ | ✅ |
| Scope 隔离 | ✅ | ✅ |
| 元数据补丁 | ✅ | ✅ |
| 批量操作 | ✅ | ✅ |
| FTS 索引 | ✅ | ❌ |
| 持久化 | ✅ | ✅（JSONL） |

## 迁移指南

### 从 LanceDB 迁移到 Fallback

如果需要在 LanceDB 和 Fallback 之间迁移数据：

1. **导出 LanceDB 数据**：
```bash
memory-lancedb-pro export --input ~/.openclaw/memory/lancedb-pro --output export.jsonl
```

2. **导入到 Fallback**：
```bash
MEMORY_STORAGE_BACKEND=fallback
# Fallback 会自动从 .jsonl 文件加载数据
```

### 从 Fallback 迁移到 LanceDB

当升级到支持 AVX2 的 CPU 后：

1. **备份 Fallback 数据**：
```powershell
Copy-Item -Path ~/.openclaw/memory/lancedb-pro/fallback-data.jsonl -Destination ~/backup/fallback-data.jsonl
```

2. **切换回 LanceDB**：
```powershell
$env:MEMORY_STORAGE_BACKEND="lancedb"
```

3. **导入数据**（需要实现导入脚本）

## 故障排除

### 问题：插件无法启动

**症状**：启动时出现 `SIGILL` 错误

**解决方案**：
```powershell
$env:MEMORY_STORAGE_BACKEND="fallback"
```

### 问题：搜索速度慢

**症状**：使用 Fallback 存储时搜索变慢

**解决方案**：
1. 清理旧数据：定期删除不重要的记忆
2. 升级 CPU：使用支持 AVX2 的 CPU
3. 调整搜索限制：减少 `candidatePoolSize`

### 问题：数据丢失

**症状**：Fallback 存储的数据没有持久化

**解决方案**：
1. 检查文件权限：确保 `~/.openclaw/memory/lancedb-pro/` 可写
2. 检查磁盘空间
3. 查看日志中的错误信息

## 开发指南

### 添加新的存储后端

如果需要添加其他存储后端（如 SQLite）：

1. 在 `src/` 目录下创建新的存储实现
2. 实现 `MemoryStore` 接口的所有方法
3. 在 `src/store.ts` 的 `createStore()` 函数中添加新的后端选项
4. 更新 `openclaw.plugin.json` 配置 schema

### 测试新的后端

```typescript
// test/new-backend.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { NewBackend } from '../src/store-new-backend.js';

describe('NewBackend', () => {
  it('should store and retrieve', async () => {
    const store = new NewBackend({ dbPath: ':memory:', vectorDim: 128 });
    // ... 测试代码
  });
});
```

## 相关文件

- `src/cpu-detect.ts` - CPU 兼容性检测
- `src/store-fallback.ts` - Fallback 存储实现
- `src/store.ts` - 存储工厂函数
- `test/cpu-detect.test.ts` - CPU 检测测试
- `test/store-fallback.test.ts` - Fallback 存储测试
- `test/fallback-integration.test.ts` - 集成测试

## 许可证

MIT
