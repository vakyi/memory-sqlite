/**
 * Fallback Memory Store
 * 基于 Map 内存存储 + JSONL 文件持久化，用于不支持 LanceDB 的环境
 */

import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import type { MemoryEntry, MemorySearchResult, StoreConfig } from './store.js';
import { buildSmartMetadata, isMemoryActiveAt, parseSmartMetadata, stringifySmartMetadata } from './smart-metadata.js';

interface JsonlEntry {
  id: string;
  text: string;
  vector: number[];
  category: MemoryEntry['category'];
  scope: string;
  importance: number;
  timestamp: number;
  metadata?: string;
}

function isExplicitDenyAllScopeFilter(scopeFilter?: string[]): boolean {
  return Array.isArray(scopeFilter) && scopeFilter.length === 0;
}

export class FallbackMemoryStore {
  private memory: Map<string, MemoryEntry> = new Map();
  private dbPath: string;
  private vectorDim: number;
  private initPromise: Promise<void> | null = null;

  constructor(config: StoreConfig) {
    this.dbPath = config.dbPath;
    this.vectorDim = config.vectorDim;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.loadFromFile().catch((err) => {
      console.warn('[memory-lancedb-pro] Failed to load fallback storage:', err);
      // 继续使用空存储
    });

    return this.initPromise;
  }

  private getDataPath(): string {
    return `${this.dbPath}/fallback-data.jsonl`;
  }

  private async loadFromFile(): Promise<void> {
    const dataPath = this.getDataPath();

    if (!existsSync(dataPath)) {
      return;
    }

    try {
      const content = await readFile(dataPath, 'utf-8');
      const lines = content.trim().split('\n').filter(Boolean);

      for (const line of lines) {
        try {
          const entry: JsonlEntry = JSON.parse(line);
          this.memory.set(entry.id, {
            id: entry.id,
            text: entry.text,
            vector: entry.vector,
            category: entry.category,
            scope: entry.scope,
            importance: entry.importance,
            timestamp: entry.timestamp,
            metadata: entry.metadata || '{}'
          });
        } catch (err) {
          console.warn('[memory-lancedb-pro] Failed to parse entry:', err);
        }
      }
    } catch (err) {
      throw new Error(`Failed to read fallback data from ${dataPath}: ${err}`);
    }
  }

  private async saveToFile(): Promise<void> {
    const dataPath = this.getDataPath();

    // 确保目录存在
    if (!existsSync(this.dbPath)) {
      try {
        await mkdir(this.dbPath, { recursive: true });
      } catch (err) {
        console.error('[memory-lancedb-pro] Failed to create directory:', err);
        throw err;
      }
    }

    const lines: string[] = [];
    for (const entry of this.memory.values()) {
      lines.push(JSON.stringify({
        id: entry.id,
        text: entry.text,
        vector: entry.vector,
        category: entry.category,
        scope: entry.scope,
        importance: entry.importance,
        timestamp: entry.timestamp,
        metadata: entry.metadata
      } as JsonlEntry));
    }

    await writeFile(dataPath, lines.join('\n'), 'utf-8');
  }

  async store(
    entry: Omit<MemoryEntry, 'id' | 'timestamp'>
  ): Promise<MemoryEntry> {
    await this.ensureInitialized();

    const fullEntry: MemoryEntry = {
      ...entry,
      id: randomUUID(),
      timestamp: Date.now(),
      metadata: entry.metadata || '{}'
    };

    this.memory.set(fullEntry.id, fullEntry);
    await this.saveToFile();

    return fullEntry;
  }

  async importEntry(entry: MemoryEntry): Promise<MemoryEntry> {
    await this.ensureInitialized();

    if (!entry.id || typeof entry.id !== 'string') {
      throw new Error('importEntry requires a stable id');
    }

    const vector = entry.vector || [];
    if (!Array.isArray(vector) || vector.length !== this.vectorDim) {
      throw new Error(
        `Vector dimension mismatch: expected ${this.vectorDim}, got ${Array.isArray(vector) ? vector.length : 'non-array'}`
      );
    }

    const full: MemoryEntry = {
      ...entry,
      scope: entry.scope || 'global',
      importance: Number.isFinite(entry.importance) ? entry.importance : 0.7,
      timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now(),
      metadata: entry.metadata || '{}'
    };

    this.memory.set(full.id, full);
    await this.saveToFile();

    return full;
  }

  async hasId(id: string): Promise<boolean> {
    await this.ensureInitialized();
    return this.memory.has(id);
  }

  async getById(id: string, scopeFilter?: string[]): Promise<MemoryEntry | null> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return null;

    const entry = this.memory.get(id);
    if (!entry) return null;

    if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
      return null;
    }

    return entry;
  }

  /**
   * 余弦相似度计算
   */
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) {
      throw new Error('Vector dimensions must match');
    }

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    if (denominator === 0) {
      return 0;
    }

    return dotProduct / denominator;
  }

  async vectorSearch(
    vector: number[],
    limit = 5,
    minScore = 0.3,
    scopeFilter?: string[],
    options?: { excludeInactive?: boolean }
  ): Promise<MemorySearchResult[]> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return [];

    const results: MemorySearchResult[] = [];

    for (const entry of this.memory.values()) {
      // Scope filter
      if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
        continue;
      }

      if (options?.excludeInactive && !isMemoryActiveAt(parseSmartMetadata(entry.metadata, entry))) {
        continue;
      }

      const score = this.cosineSimilarity(vector, entry.vector);

      if (score >= minScore) {
        results.push({ entry, score });
      }
    }

    // 按分数降序排序
    results.sort((a, b) => b.score - a.score);

    return results.slice(0, limit);
  }

  /**
   * 简化的 BM25 全文搜索
   */
  private bm25Score(query: string, text: string): number {
    const queryTokens = query.toLowerCase().split(/\s+/);
    const textTokens = text.toLowerCase().split(/\s+/);
    const textLower = text.toLowerCase();

    let score = 0;
    for (const token of queryTokens) {
      if (textLower.includes(token)) {
        score += 1;
      }
    }

    // 归一化到 0-1 范围
    return Math.min(score / queryTokens.length, 1);
  }

  async bm25Search(
    query: string,
    limit = 5,
    scopeFilter?: string[],
    options?: { excludeInactive?: boolean }
  ): Promise<MemorySearchResult[]> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return [];

    const results: MemorySearchResult[] = [];

    for (const entry of this.memory.values()) {
      // Scope filter
      if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
        continue;
      }

      if (options?.excludeInactive && !isMemoryActiveAt(parseSmartMetadata(entry.metadata, entry))) {
        continue;
      }

      const score = this.bm25Score(query, entry.text);

      if (score > 0) {
        results.push({ entry, score });
      }
    }

    // 按分数降序排序
    results.sort((a, b) => b.score - a.score);

    return results.slice(0, limit);
  }

  async delete(id: string, scopeFilter?: string[]): Promise<boolean> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) {
      throw new Error(`Memory ${id} is outside accessible scopes`);
    }

    const entry = this.memory.get(id);
    if (!entry) {
      return false;
    }

    // Scope permission check
    if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
      throw new Error(`Memory ${id} is outside accessible scopes`);
    }

    this.memory.delete(id);
    await this.saveToFile();

    return true;
  }

  async list(
    scopeFilter?: string[],
    category?: string,
    limit = 20,
    offset = 0
  ): Promise<MemoryEntry[]> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return [];

    const results: MemoryEntry[] = [];

    for (const entry of this.memory.values()) {
      // Scope filter
      if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
        continue;
      }

      // Category filter
      if (category && entry.category !== category) {
        continue;
      }

      results.push(entry);
    }

    // 按时间戳降序排序
    results.sort((a, b) => b.timestamp - a.timestamp);

    return results.slice(offset, offset + limit);
  }

  async stats(scopeFilter?: string[]): Promise<{
    totalCount: number;
    scopeCounts: Record<string, number>;
    categoryCounts: Record<string, number>;
  }> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) {
      return {
        totalCount: 0,
        scopeCounts: {},
        categoryCounts: {}
      };
    }

    const scopeCounts: Record<string, number> = {};
    const categoryCounts: Record<string, number> = {};
    let totalCount = 0;

    for (const entry of this.memory.values()) {
      // Scope filter
      if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
        continue;
      }

      totalCount++;
      scopeCounts[entry.scope] = (scopeCounts[entry.scope] || 0) + 1;
      categoryCounts[entry.category] = (categoryCounts[entry.category] || 0) + 1;
    }

    return {
      totalCount,
      scopeCounts,
      categoryCounts
    };
  }

  async update(
    id: string,
    updates: {
      text?: string;
      vector?: number[];
      importance?: number;
      category?: MemoryEntry['category'];
      metadata?: string;
    },
    scopeFilter?: string[]
  ): Promise<MemoryEntry | null> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) {
      throw new Error(`Memory ${id} is outside accessible scopes`);
    }

    const entry = this.memory.get(id);
    if (!entry) {
      return null;
    }

    // Scope permission check
    if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
      throw new Error(`Memory ${id} is outside accessible scopes`);
    }

    const updated: MemoryEntry = {
      ...entry,
      text: updates.text ?? entry.text,
      vector: updates.vector ?? entry.vector,
      category: updates.category ?? entry.category,
      importance: updates.importance ?? entry.importance,
      metadata: updates.metadata ?? entry.metadata,
      timestamp: entry.timestamp // preserve original
    };

    this.memory.set(id, updated);
    await this.saveToFile();

    return updated;
  }

  async patchMetadata(
    id: string,
    patch: Record<string, unknown>,
    scopeFilter?: string[]
  ): Promise<MemoryEntry | null> {
    const existing = await this.getById(id, scopeFilter);
    if (!existing) return null;

    return this.update(
      id,
      { metadata: stringifySmartMetadata(buildSmartMetadata(existing, patch)) },
      scopeFilter
    );
  }

  async bulkDelete(scopeFilter: string[], beforeTimestamp?: number): Promise<number> {
    await this.ensureInitialized();

    if (scopeFilter.length === 0 && !beforeTimestamp) {
      throw new Error(
        'Bulk delete requires at least scope or timestamp filter for safety'
      );
    }

    let deleteCount = 0;

    for (const [id, entry] of this.memory.entries()) {
      // Scope filter
      if (scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
        continue;
      }

      // Timestamp filter
      if (beforeTimestamp && entry.timestamp >= beforeTimestamp) {
        continue;
      }

      this.memory.delete(id);
      deleteCount++;
    }

    if (deleteCount > 0) {
      await this.saveToFile();
    }

    return deleteCount;
  }

  get hasFtsSupport(): boolean {
    return false; // Fallback store 不支持 FTS
  }

  getStorageBackend(): string {
    return 'fallback';
  }

  get lastFtsError(): string | null {
    return 'FTS not supported in fallback mode';
  }

  getFtsStatus(): { available: boolean; lastError: string | null } {
    return {
      available: false,
      lastError: 'FTS not supported in fallback mode'
    };
  }

  async rebuildFtsIndex(): Promise<{ success: boolean; error?: string }> {
    return {
      success: false,
      error: 'FTS not supported in fallback mode'
    };
  }
}
