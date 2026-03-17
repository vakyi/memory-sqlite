#!/usr/bin/env node

/**
 * CPU 兼容性验证脚本
 * 检测 CPU 是否支持 LanceDB，并测试 Fallback 存储
 */

import jitiFactory from 'jiti';

const jiti = jitiFactory(import.meta.url, { interopDefault: true });

const { CpuDetector } = jiti('../src/cpu-detect.ts');
const { FallbackMemoryStore } = jiti('../src/store-fallback.ts');

console.log('='.repeat(60));
console.log('CPU 兼容性验证');
console.log('='.repeat(60));

// 1. CPU 检测
console.log('\n1. 检测 CPU 特性...');
const detector = new CpuDetector();
const features = detector.detect();

console.log(`   CPU 支持: ${features.supported ? '✓ 是' : '✗ 否'}`);
if (!features.supported) {
  console.log(`   原因: ${features.reason}`);
}

// 2. 测试 Fallback 存储
console.log('\n2. 测试 Fallback 存储功能...');
const testDbPath = `test-verification-${Date.now()}`;
const store = new FallbackMemoryStore({
  dbPath: testDbPath,
  vectorDim: 128
});

// 存储测试
const entry = await store.store({
  text: '这是一个测试记忆',
  vector: Array(128).fill(0.1),
  category: 'fact',
  scope: 'global',
  importance: 0.8
});

console.log(`   ✓ 存储成功: ID=${entry.id.substring(0, 8)}...`);

// 检索测试
const retrieved = await store.getById(entry.id);
console.log(`   ✓ 检索成功: ${retrieved?.text}`);

// 向量搜索测试
const searchResults = await store.vectorSearch(Array(128).fill(0.1), 5, 0.3);
console.log(`   ✓ 向量搜索成功: 找到 ${searchResults.length} 条结果`);

// BM25 搜索测试
const bm25Results = await store.bm25Search('测试', 5);
console.log(`   ✓ BM25 搜索成功: 找到 ${bm25Results.length} 条结果`);

// 统计测试
const stats = await store.stats(['global']);
console.log(`   ✓ 统计成功: 总计 ${stats.totalCount} 条记忆`);

// 清理
await store.delete(entry.id);
console.log(`   ✓ 删除成功`);

// 3. 总结
console.log('\n' + '='.repeat(60));
console.log('验证结果');
console.log('='.repeat(60));

if (features.supported) {
  console.log('✓ CPU 支持 LanceDB - 将使用 LanceDB 后端（性能最优）');
} else {
  console.log('✗ CPU 不支持 LanceDB - 将自动切换到 Fallback 存储');
  console.log('  提示: Fallback 存储在小数据集（< 1000 条）下性能完全可接受');
}

console.log('\n配置选项:');
console.log('  - backend: "auto"       - 自动检测（默认）');
console.log('  - backend: "lancedb"    - 强制使用 LanceDB');
console.log('  - backend: "fallback"   - 强制使用 Fallback 存储');
console.log('\n环境变量:');
console.log('  - MEMORY_STORAGE_BACKEND=fallback  - 覆盖配置文件设置');

console.log('\n详细信息请参阅: FALLBACK_README.md\n');

// 清理测试目录
const { rm } = await import('node:fs/promises');
try {
  await rm(testDbPath, { recursive: true, force: true });
} catch {
  // ignore
}
