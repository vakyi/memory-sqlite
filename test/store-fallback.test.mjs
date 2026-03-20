/**
 * Fallback Memory Store 测试
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import jitiFactory from 'jiti';

const jiti = jitiFactory(import.meta.url, { interopDefault: true });
const { FallbackMemoryStore } = jiti('../src/store-fallback.ts');

const TEST_DB_PATH = `test-fallback-${randomUUID()}`;
const VECTOR_DIM = 128;

let store;

test.before(async () => {
  store = new FallbackMemoryStore({
    dbPath: TEST_DB_PATH,
    vectorDim: VECTOR_DIM
  });
});

test.after(async () => {
  try {
    await rm(TEST_DB_PATH, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

// 基本 CRUD 操作
test('应该能够存储和检索条目', async () => {
  const entry = await store.store({
    text: '测试条目',
    vector: Array(VECTOR_DIM).fill(0.1),
    category: 'fact',
    scope: 'global',
    importance: 0.8
  });

  assert.ok(entry.id);
  assert.strictEqual(entry.text, '测试条目');
  assert.strictEqual(entry.category, 'fact');
  assert.strictEqual(entry.scope, 'global');
  assert.strictEqual(entry.importance, 0.8);
  assert.ok(entry.timestamp);
  assert.strictEqual(entry.metadata, '{}');

  const retrieved = await store.getById(entry.id);
  assert.ok(retrieved);
  assert.strictEqual(retrieved?.id, entry.id);
  assert.strictEqual(retrieved?.text, '测试条目');
});

test('应该能够更新条目', async () => {
  const entry = await store.store({
    text: '原始文本',
    vector: Array(VECTOR_DIM).fill(0.2),
    category: 'preference',
    scope: 'global',
    importance: 0.5
  });

  const updated = await store.update(entry.id, {
    text: '更新后的文本',
    importance: 0.9
  });

  assert.ok(updated);
  assert.strictEqual(updated?.text, '更新后的文本');
  assert.strictEqual(updated?.importance, 0.9);
  assert.strictEqual(updated?.timestamp, entry.timestamp); // 保持原始时间戳
});

test('应该能够删除条目', async () => {
  const entry = await store.store({
    text: '待删除',
    vector: Array(VECTOR_DIM).fill(0.3),
    category: 'other',
    scope: 'global',
    importance: 0.5
  });

  const deleted = await store.delete(entry.id);
  assert.strictEqual(deleted, true);

  const retrieved = await store.getById(entry.id);
  assert.strictEqual(retrieved, null);
});

test('应该支持 scope 过滤', async () => {
  const entry1 = await store.store({
    text: '全局条目',
    vector: Array(VECTOR_DIM).fill(0.4),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  const entry2 = await store.store({
    text: '私有条目',
    vector: Array(VECTOR_DIM).fill(0.5),
    category: 'fact',
    scope: 'private',
    importance: 0.7
  });

  const globalEntry = await store.getById(entry1.id, ['global']);
  assert.ok(globalEntry);
  assert.strictEqual(globalEntry?.id, entry1.id);

  const privateEntry = await store.getById(entry2.id, ['global']);
  assert.strictEqual(privateEntry, null);
});

test('空 scopeFilter 应该视为 deny-all', async () => {
  const entry = await store.store({
    text: 'deny-all 条目',
    vector: Array(VECTOR_DIM).fill(0.11),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  assert.strictEqual(await store.getById(entry.id, []), null);
  assert.deepStrictEqual(await store.list([], undefined, 10), []);
  assert.deepStrictEqual(await store.vectorSearch(Array(VECTOR_DIM).fill(0.11), 5, 0, []), []);
  assert.deepStrictEqual(await store.bm25Search('deny-all', 5, []), []);
  assert.deepStrictEqual(await store.stats([]), {
    totalCount: 0,
    scopeCounts: {},
    categoryCounts: {}
  });
  await assert.rejects(() => store.delete(entry.id, []), /outside accessible scopes/);
  await assert.rejects(() => store.update(entry.id, { text: 'changed' }, []), /outside accessible scopes/);
});

// 向量搜索
test('应该能够进行向量搜索', async () => {
  // 创建几个相似的向量
  const baseVector = Array(VECTOR_DIM).fill(0);
  baseVector[0] = 1;

  await store.store({
    text: '相似条目1',
    vector: [...baseVector],
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  // 创建一个不相似的向量
  await store.store({
    text: '不相似条目',
    vector: Array(VECTOR_DIM).fill(0),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  const results = await store.vectorSearch(baseVector, 5, 0.3);

  assert.ok(results.length > 0);
  assert.ok(results[0].score >= 0.3);
  assert.strictEqual(typeof results[0].score, 'number');
});

test('应该按分数降序排序向量搜索结果', async () => {
  const queryVector = Array(VECTOR_DIM).fill(0);
  queryVector[0] = 1;

  const results = await store.vectorSearch(queryVector, 10, 0);

  for (let i = 1; i < results.length; i++) {
    assert.ok(results[i - 1].score >= results[i].score);
  }
});

test('excludeInactive=true 时应跳过已失效记忆', async () => {
  await store.importEntry({
    id: randomUUID(),
    text: '已失效记忆',
    vector: Array(VECTOR_DIM).fill(0.12),
    category: 'fact',
    scope: 'global',
    importance: 0.7,
    timestamp: Date.now() - 5000,
    metadata: JSON.stringify({ invalidated_at: Date.now() - 1000 })
  });

  const vectorResults = await store.vectorSearch(
    Array(VECTOR_DIM).fill(0.12),
    10,
    0,
    ['global'],
    { excludeInactive: true }
  );
  const textResults = await store.bm25Search(
    '已失效记忆',
    10,
    ['global'],
    { excludeInactive: true }
  );

  assert.ok(vectorResults.every(result => result.entry.text !== '已失效记忆'));
  assert.ok(textResults.every(result => result.entry.text !== '已失效记忆'));
});

// BM25 搜索
test('应该能够进行 BM25 搜索', async () => {
  await store.store({
    text: 'Python 是一种编程语言',
    vector: Array(VECTOR_DIM).fill(0),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  const results = await store.bm25Search('Python 编程', 5);

  assert.ok(results.length > 0);
  assert.ok(results[0].score > 0);
  assert.strictEqual(typeof results[0].score, 'number');
});

test('应该按分数降序排序 BM25 搜索结果', async () => {
  const results = await store.bm25Search('测试', 10);

  for (let i = 1; i < results.length; i++) {
    assert.ok(results[i - 1].score >= results[i].score);
  }
});

// 列表和统计
test('应该能够列出条目', async () => {
  await store.store({
    text: '条目1',
    vector: Array(VECTOR_DIM).fill(0),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  await store.store({
    text: '条目2',
    vector: Array(VECTOR_DIM).fill(0),
    category: 'preference',
    scope: 'global',
    importance: 0.8
  });

  const entries = await store.list(['global'], undefined, 10);

  assert.ok(entries.length >= 2);
  // 应该按时间戳降序排序
  for (let i = 1; i < entries.length; i++) {
    assert.ok(entries[i - 1].timestamp >= entries[i].timestamp);
  }
});

test('应该能够按类别过滤', async () => {
  const factEntries = await store.list(['global'], 'fact', 10);

  for (const entry of factEntries) {
    assert.strictEqual(entry.category, 'fact');
  }
});

test('应该能够获取统计数据', async () => {
  const stats = await store.stats(['global']);

  assert.ok(typeof stats.totalCount === 'number');
  assert.ok(typeof stats.scopeCounts === 'object');
  assert.ok(typeof stats.categoryCounts === 'object');
});

// 批量操作
test('应该能够批量删除', async () => {
  // 创建一些测试条目
  const oldTimestamp = Date.now() - 10000;

  await store.store({
    text: '旧条目',
    vector: Array(VECTOR_DIM).fill(0),
    category: 'fact',
    scope: 'test-scope',
    importance: 0.7
  });

  const deleteCount = await store.bulkDelete(['test-scope']);

  assert.ok(deleteCount >= 1);
});

// 持久化
test('应该能够持久化到文件', async () => {
  const store2 = new FallbackMemoryStore({
    dbPath: TEST_DB_PATH,
    vectorDim: VECTOR_DIM
  });

  // 存储一个条目
  const entry = await store2.store({
    text: '持久化测试',
    vector: Array(VECTOR_DIM).fill(0.1),
    category: 'fact',
    scope: 'global',
    importance: 0.7
  });

  // 创建新的 store 实例，应该能够加载之前的数据
  const store3 = new FallbackMemoryStore({
    dbPath: TEST_DB_PATH,
    vectorDim: VECTOR_DIM
  });

  const retrieved = await store3.getById(entry.id);
  assert.ok(retrieved);
  assert.strictEqual(retrieved?.text, '持久化测试');
});
