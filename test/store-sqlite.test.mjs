/**
 * SQLite Vector Store Tests
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { rm } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jitiFactory from 'jiti';

const jiti = jitiFactory(import.meta.url, { interopDefault: true });
const { SQLiteVectorStore } = jiti('../src/store-sqlite.ts');
const { validateStoragePath } = jiti('../src/store.ts');

const TEST_DB_PATH = `test-sqlite-${randomUUID()}.db`;
const VECTOR_DIM = 1536;

let store;

test.before(async () => {
  store = new SQLiteVectorStore({
    dbPath: TEST_DB_PATH,
    vectorDim: VECTOR_DIM
  });
});

test.after(async () => {
  store?.close();
  try {
    await rm(TEST_DB_PATH, { force: true });
  } catch {
    // ignore
  }
});

test('应该能够存储和检索条目', async () => {
  const entry = await store.store({
    text: '测试文本',
    vector: Array(VECTOR_DIM).fill(0.1),
    category: 'fact',
    scope: 'global',
    importance: 0.8,
    metadata: '{}'
  });

  assert.ok(entry.id);
  assert.equal(entry.text, '测试文本');
  assert.equal(entry.category, 'fact');
  assert.equal(entry.scope, 'global');
  assert.equal(entry.importance, 0.8);

  const retrieved = await store.getById(entry.id);
  assert.ok(retrieved);
  assert.equal(retrieved.id, entry.id);
  assert.equal(retrieved.text, '测试文本');
});

test('应该能够进行向量搜索', async () => {
  // 存储多个条目
  await store.store({
    text: '机器学习是人工智能的一个分支',
    vector: Array(VECTOR_DIM).fill(0.2),
    category: 'fact',
    scope: 'global',
    importance: 0.9
  });

  await store.store({
    text: '深度学习使用神经网络',
    vector: Array(VECTOR_DIM).fill(0.3),
    category: 'fact',
    scope: 'global',
    importance: 0.8
  });

  const results = await store.vectorSearch(
    Array(VECTOR_DIM).fill(0.25),
    5,
    0.3
  );

  assert.ok(results.length > 0);
  assert.ok(results[0].score >= 0.3);
  assert.ok(results[0].entry);
});

test('应该能够进行 BM25 全文搜索', async () => {
  // 存储条目
  await store.store({
    text: 'JavaScript 是一种编程语言',
    vector: Array(VECTOR_DIM).fill(0.4),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  const results = await store.bm25Search('JavaScript 编程', 5);

  assert.ok(results.length > 0);
  assert.ok(results[0].entry);
  assert.ok(results[0].score > 0);
});

test('BM25 强匹配得分应高于弱匹配', async () => {
  await store.store({
    text: 'alpha beta gamma',
    vector: Array(VECTOR_DIM).fill(0.41),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  await store.store({
    text: 'alpha',
    vector: Array(VECTOR_DIM).fill(0.42),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  const results = await store.bm25Search('alpha beta gamma', 10);
  const strong = results.find((item) => item.entry.text === 'alpha beta gamma');
  const weak = results.find((item) => item.entry.text === 'alpha');

  assert.ok(strong);
  assert.ok(weak);
  assert.ok(strong.score > weak.score);
});

test('应该支持 FTS5 索引', () => {
  assert.strictEqual(store.hasFtsSupport, true);
});

test('应该能够更新条目', async () => {
  const entry = await store.store({
    text: '原始文本',
    vector: Array(VECTOR_DIM).fill(0.5),
    category: 'fact',
    scope: 'global',
    importance: 0.6
  });

  const updated = await store.update(entry.id, {
    text: '更新后的文本',
    importance: 0.9
  });

  assert.ok(updated);
  assert.equal(updated.text, '更新后的文本');
  assert.equal(updated.importance, 0.9);
  assert.equal(updated.id, entry.id);
});

test('应该能够删除条目', async () => {
  const entry = await store.store({
    text: '待删除的文本',
    vector: Array(VECTOR_DIM).fill(0.6),
    category: 'fact',
    scope: 'global',
    importance: 0.5
  });

  const deleted = await store.delete(entry.id);
  assert.strictEqual(deleted, true);

  const retrieved = await store.getById(entry.id);
  assert.strictEqual(retrieved, null);
});

test('应该能够列出条目', async () => {
  await store.store({
    text: '条目1',
    vector: Array(VECTOR_DIM).fill(0.7),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  await store.store({
    text: '条目2',
    vector: Array(VECTOR_DIM).fill(0.8),
    category: 'preference',
    scope: 'global',
    importance: 0.6
  });

  const results = await store.list(['global'], undefined, 10);
  assert.ok(results.length >= 2);
});

test('应该能够获取统计信息', async () => {
  const stats = await store.stats(['global']);

  assert.ok(typeof stats.totalCount === 'number');
  assert.ok(stats.totalCount > 0);
  assert.ok(typeof stats.scopeCounts === 'object');
  assert.ok(typeof stats.categoryCounts === 'object');
});

test('应该支持 scope 过滤', async () => {
  await store.store({
    text: '私有数据',
    vector: Array(VECTOR_DIM).fill(0.9),
    category: 'fact',
    scope: 'private',
    importance: 0.8
  });

  const globalResults = await store.list(['global']);
  const privateResults = await store.list(['private']);

  assert.ok(globalResults.length > 0);
  assert.ok(privateResults.length > 0);

  // 验证 scope 过滤是否生效
  const hasPrivateInGlobal = globalResults.some(r => r.scope === 'private');
  assert.strictEqual(hasPrivateInGlobal, false);
});

test('应该能够批量删除', async () => {
  const beforeStats = await store.stats(['global']);
  const beforeCount = beforeStats.totalCount;

  await store.bulkDelete(['global'], Date.now());

  const afterStats = await store.stats(['global']);
  const afterCount = afterStats.totalCount;

  assert.ok(afterCount < beforeCount);
});

test('向量搜索性能应该在合理范围内', async () => {
  const start = Date.now();
  await store.vectorSearch(Array(VECTOR_DIM).fill(0.1), 10);
  const duration = Date.now() - start;

  assert.ok(duration < 100, `向量搜索耗时 ${duration}ms，应小于 100ms`);
});

test('BM25 搜索性能应该在合理范围内', async () => {
  const start = Date.now();
  await store.bm25Search('测试', 10);
  const duration = Date.now() - start;

  assert.ok(duration < 50, `BM25 搜索耗时 ${duration}ms，应小于 50ms`);
});

test('validateStoragePath 应允许显式 .db 文件路径', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-pro-sqlite-path-'));
  const dbPath = join(dir, 'memories.db');
  let localStore;

  try {
    assert.doesNotThrow(() => validateStoragePath(dbPath));
    localStore = new SQLiteVectorStore({
      dbPath,
      vectorDim: 8
    });

    const entry = await localStore.store({
      text: 'explicit db path',
      vector: Array(8).fill(0.2),
      category: 'fact',
      scope: 'global',
      importance: 0.7
    });

    const loaded = await localStore.getById(entry.id);
    assert.ok(loaded);
    assert.strictEqual(loaded?.text, 'explicit db path');
  } finally {
    localStore?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
