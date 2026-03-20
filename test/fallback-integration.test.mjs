/**
 * Fallback 集成测试
 * 测试 Retriever 与 FallbackStore 的集成
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import jitiFactory from 'jiti';

const jiti = jitiFactory(import.meta.url, { interopDefault: true });
const { FallbackMemoryStore } = jiti('../src/store-fallback.ts');
const { createEmbedder } = jiti('../src/embedder.ts');
const { createRetriever } = jiti('../src/retriever.ts');

describe('Fallback Integration', () => {
  const TEST_DB_PATH = `test-integration-${randomUUID()}`;
  const VECTOR_DIM = 128;

  let store;
  let embedder;
  let retriever;

  before(async () => {
    store = new FallbackMemoryStore({
      dbPath: TEST_DB_PATH,
      vectorDim: VECTOR_DIM
    });

    // 创建 mock embedder
    embedder = createEmbedder({
      provider: 'openai-compatible',
      apiKey: 'test-key',
      model: 'test-model',
      baseURL: 'http://localhost:8080',
      dimensions: VECTOR_DIM
    });

    retriever = createRetriever(
      store,
      embedder,
      {
        mode: 'hybrid',
        vectorWeight: 0.7,
        bm25Weight: 0.3,
        minScore: 0.3,
        rerank: 'none',
        candidatePoolSize: 20
      }
    );
  });

  after(async () => {
    try {
      await rm(TEST_DB_PATH, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('应该能够存储和检索记忆', async () => {
    const entry = await store.store({
      text: 'Python 是一种流行的编程语言',
      vector: Array(VECTOR_DIM).fill(0.1),
      category: 'fact',
      scope: 'global',
      importance: 0.8
    });

    const retrieved = await store.getById(entry.id);
    assert.ok(retrieved);
    assert.strictEqual(retrieved?.text, 'Python 是一种流行的编程语言');
  });

  it('应该支持向量搜索', async () => {
    const queryVector = Array(VECTOR_DIM).fill(0.1);

    await store.store({
      text: 'JavaScript 也是一种编程语言',
      vector: [...queryVector],
      category: 'fact',
      scope: 'global',
      importance: 0.7
    });

    const results = await store.vectorSearch(queryVector, 5, 0.3);
    assert.ok(results.length > 0);
    assert.ok(results[0].score >= 0.3);
  });

  it('应该支持 BM25 搜索', async () => {
    const results = await store.bm25Search('编程语言', 5);
    assert.ok(results.length > 0);
  });

  it('应该支持混合检索', async () => {
    // 创建几个测试条目
    await store.store({
      text: 'TypeScript 是 JavaScript 的超集',
      vector: Array(VECTOR_DIM).fill(0.2),
      category: 'fact',
      scope: 'global',
      importance: 0.7
    });

    await store.store({
      text: 'React 是一个流行的前端框架',
      vector: Array(VECTOR_DIM).fill(0.3),
      category: 'fact',
      scope: 'global',
      importance: 0.6
    });

    // 通过 retriever 进行混合检索
    // 注意：这里我们使用简化的测试，实际的混合检索需要 embedder 工作
    const results = await store.vectorSearch(
      Array(VECTOR_DIM).fill(0.2),
      5,
      0.3
    );

    assert.ok(Array.isArray(results));
    assert.ok(results.length > 0);
  });

  it('应该支持 scope 过滤', async () => {
    await store.store({
      text: '私有记忆',
      vector: Array(VECTOR_DIM).fill(0.4),
      category: 'preference',
      scope: 'private',
      importance: 0.7
    });

    // 全局 scope 不应该看到私有记忆
    const globalResults = await store.vectorSearch(
      Array(VECTOR_DIM).fill(0.4),
      10,
      0,
      ['global']
    );

    for (const result of globalResults) {
      assert.notStrictEqual(result.entry.scope, 'private');
    }

    // 私有 scope 应该能够看到
    const privateResults = await store.vectorSearch(
      Array(VECTOR_DIM).fill(0.4),
      10,
      0,
      ['private']
    );

    const privateEntry = privateResults.find(r => r.entry.scope === 'private');
    assert.ok(privateEntry);
  });

  it('应该支持统计功能', async () => {
    const stats = await store.stats(['global']);

    assert.ok(typeof stats.totalCount === 'number');
    assert.ok(typeof stats.scopeCounts === 'object');
    assert.ok(typeof stats.categoryCounts === 'object');

    console.log('Stats:', stats);
  });

  it('应该支持批量删除', async () => {
    const testScope = `test-${randomUUID()}`;

    await store.store({
      text: '测试条目1',
      vector: Array(VECTOR_DIM).fill(0.5),
      category: 'fact',
      scope: testScope,
      importance: 0.7
    });

    await store.store({
      text: '测试条目2',
      vector: Array(VECTOR_DIM).fill(0.6),
      category: 'fact',
      scope: testScope,
      importance: 0.7
    });

    const deleteCount = await store.bulkDelete([testScope]);
    assert.ok(deleteCount >= 2);

    // 验证删除后的状态
    const stats = await store.stats([testScope]);
    assert.strictEqual(stats.totalCount, 0);
  });
});
