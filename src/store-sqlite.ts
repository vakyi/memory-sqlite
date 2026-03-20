/**
 * SQLite Vector Store with sqlite-vec extension
 * 使用 vec0 虚拟表进行向量搜索，FTS5 进行全文搜索
 */

import Database from 'better-sqlite3';
import sqliteVec from 'sqlite-vec';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MemoryEntry, MemorySearchResult, StoreConfig, MetadataPatch } from './store.js';
import { isMemoryActiveAt, parseSmartMetadata, stringifySmartMetadata, buildSmartMetadata } from './smart-metadata.js';

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function isExplicitDenyAllScopeFilter(scopeFilter?: string[]): boolean {
  return Array.isArray(scopeFilter) && scopeFilter.length === 0;
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().trim();
}

function escapeFtsQuery(value: string): string {
  // FTS5 特殊字符需要转义
  return value.replace(/[\"*]/g, '');
}

function prepareFtsQuery(query: string): string {
  // 对于中文/多词查询，使用 OR 连接各词
  const terms = query.trim().split(/\s+/).filter(t => t.length > 0);
  if (terms.length === 0) return query;
  if (terms.length === 1) return escapeFtsQuery(terms[0]);
  return terms.map(t => escapeFtsQuery(t)).join(' OR ');
}

function scoreLexicalHit(query: string, candidates: Array<{ text: string; weight: number }>): number {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return 0;

  let score = 0;
  for (const candidate of candidates) {
    const normalized = normalizeSearchText(candidate.text);
    if (!normalized) continue;
    if (normalized.includes(normalizedQuery)) {
      score = Math.max(score, Math.min(0.95, 0.72 + normalizedQuery.length * 0.02) * candidate.weight);
    }
  }

  return score;
}

export class SQLiteVectorStore {
  private db: Database.Database;
  private vectorDim: number;
  private databasePath: string;
  private initPromise: Promise<void> | null = null;

  // Prepared statements（性能优化）
  private insertStmt: Database.Statement | null = null;
  private selectStmt: Database.Statement | null = null;
  private updateStmt: Database.Statement | null = null;
  private deleteStmt: Database.Statement | null = null;

  constructor(private readonly config: StoreConfig) {
    this.databasePath = this.resolveDbPath(config.dbPath);
    this.vectorDim = config.vectorDim;
    this.db = new Database(this.databasePath);

    // 性能优化
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('cache_size = -64000');
    this.db.pragma('temp_store = MEMORY');

    // 加载 sqlite-vec 扩展
    sqliteVec.load(this.db);
  }

  private resolveDbPath(dbPath: string): string {
    let resolvedPath = dbPath;

    // 解析符号链接
    try {
      const stats = lstatSync(dbPath);
      if (stats.isSymbolicLink()) {
        try {
          resolvedPath = realpathSync(dbPath);
        } catch (err: any) {
          throw new Error(
            `dbPath "${dbPath}" is a symlink whose target does not exist.\n` +
            `  Fix: Create the target directory, or update the symlink to point to a valid path.`
          );
        }
      }
    } catch (err: any) {
      // 路径不存在是正常的（稍后会创建）
    }

    // 确保是 .db 文件
    if (!resolvedPath.endsWith('.db')) {
      resolvedPath = join(resolvedPath, 'memories.db');
    }

    // 创建目录
    const dir = dirname(resolvedPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    return resolvedPath;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      this.initializeSchema();
      this.prepareStatements();
    })();

    return this.initPromise;
  }

  private initializeSchema(): void {
    // 创建主数据表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        text TEXT,
        vector TEXT,
        category TEXT,
        scope TEXT,
        importance REAL,
        timestamp INTEGER,
        metadata TEXT
      );
    `);

    // 创建索引（在普通表上）
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_scope ON memories(scope);
      CREATE INDEX IF NOT EXISTS idx_category ON memories(category);
      CREATE INDEX IF NOT EXISTS idx_timestamp ON memories(timestamp);
    `);

    // 创建向量表（vec0 虚拟表）
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS vec_memories
      USING vec0(
        vector float[${this.vectorDim}],
        id TEXT
      );
    `);

    // 创建 FTS5 全文搜索表
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_memories
      USING fts5(
        text,
        content='memories',
        content_rowid=rowid
      );
    `);

    // 触发器：同步主表到向量表
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS vec_insert AFTER INSERT ON memories BEGIN
        INSERT INTO vec_memories(rowid, id, vector)
        VALUES (new.rowid, new.id, new.vector);
      END;

      CREATE TRIGGER IF NOT EXISTS vec_update AFTER UPDATE OF vector ON memories BEGIN
        UPDATE vec_memories SET vector = new.vector WHERE id = new.id;
      END;

      -- vec0 不支持 DELETE，删除时需重建 vec_memories 表
    `);

    // 触发器：同步主表到 FTS 表
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS fts_insert AFTER INSERT ON memories BEGIN
        INSERT INTO fts_memories(rowid, text) VALUES (new.rowid, new.text);
      END;

      CREATE TRIGGER IF NOT EXISTS fts_update AFTER UPDATE OF text ON memories BEGIN
        UPDATE fts_memories SET text = new.text WHERE rowid = new.rowid;
      END;

      CREATE TRIGGER IF NOT EXISTS fts_delete AFTER DELETE ON memories BEGIN
        DELETE FROM fts_memories WHERE rowid = old.rowid;
      END;
    `);
  }

  private prepareStatements(): void {
    this.insertStmt = this.db.prepare(`
      INSERT INTO memories (id, text, vector, category, scope, importance, timestamp, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.selectStmt = this.db.prepare(`
      SELECT * FROM memories WHERE id = ?
    `);

    this.updateStmt = this.db.prepare(`
      UPDATE memories
      SET text = ?, vector = ?, category = ?, scope = ?, importance = ?, timestamp = ?, metadata = ?
      WHERE id = ?
    `);

    this.deleteStmt = this.db.prepare(`
      DELETE FROM memories WHERE id = ?
    `);
  }

  private rowToEntry(row: any): MemoryEntry {
    return {
      id: row.id as string,
      text: row.text as string,
      vector: JSON.parse(row.vector) as number[],
      category: row.category as MemoryEntry['category'],
      scope: (row.scope as string) || 'global',
      importance: Number(row.importance),
      timestamp: Number(row.timestamp),
      metadata: (row.metadata as string) || '{}'
    };
  }

  async store(entry: Omit<MemoryEntry, 'id' | 'timestamp'>): Promise<MemoryEntry> {
    await this.ensureInitialized();

    const fullEntry: MemoryEntry = {
      ...entry,
      id: randomUUID(),
      timestamp: Date.now(),
      metadata: entry.metadata || '{}'
    };

    this.insertStmt!.run(
      fullEntry.id,
      fullEntry.text,
      JSON.stringify(fullEntry.vector),
      fullEntry.category,
      fullEntry.scope,
      fullEntry.importance,
      fullEntry.timestamp,
      fullEntry.metadata
    );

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

    this.insertStmt!.run(
      full.id,
      full.text,
      JSON.stringify(full.vector),
      full.category,
      full.scope,
      full.importance,
      full.timestamp,
      full.metadata
    );

    return full;
  }

  async hasId(id: string): Promise<boolean> {
    await this.ensureInitialized();

    const row = this.selectStmt!.get(id) as any;
    return row !== undefined;
  }

  async getById(id: string, scopeFilter?: string[]): Promise<MemoryEntry | null> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return null;

    const stmt = this.db.prepare(`SELECT * FROM memories WHERE id = ?`);
    const row = stmt.get(id) as any;

    if (!row) return null;

    const entry = this.rowToEntry(row);

    if (scopeFilter && scopeFilter.length > 0 && !scopeFilter.includes(entry.scope)) {
      return null;
    }

    return entry;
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

    const safeLimit = clampInt(limit, 1, 20);
    const fetchLimit = Math.min(safeLimit * 10, 200);

    let whereClause = '';
    const params: any[] = [];

    if (scopeFilter && scopeFilter.length > 0) {
      const placeholders = scopeFilter.map(() => '?').join(',');
      whereClause = `AND m.scope IN (${placeholders})`;
      params.push(...scopeFilter);
    }

    const stmt = this.db.prepare(`
      SELECT
        m.id, m.text, m.category, m.scope, m.importance,
        m.timestamp, m.metadata, m.vector,
        v.distance
      FROM vec_memories v
      JOIN memories m ON m.id = v.id
      WHERE v.vector MATCH ?
        AND k = ?
        ${whereClause}
      ORDER BY v.distance
    `);

    const results = stmt.all(JSON.stringify(vector), fetchLimit, ...params) as any[];

    const mapped: MemorySearchResult[] = [];

    for (const row of results) {
      const distance = Number(row.distance);
      const score = 1 / (1 + distance);

      if (score < minScore) continue;

      const entry = this.rowToEntry(row);

      if (options?.excludeInactive && !isMemoryActiveAt(parseSmartMetadata(entry.metadata, entry))) {
        continue;
      }

      mapped.push({ entry, score });

      if (mapped.length >= safeLimit) break;
    }

    return mapped;
  }

  async bm25Search(
    query: string,
    limit = 5,
    scopeFilter?: string[],
    options?: { excludeInactive?: boolean }
  ): Promise<MemorySearchResult[]> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return [];

    const safeLimit = clampInt(limit, 1, 20);
    const fetchLimit = Math.min(safeLimit * 20, 200);
    const ftsQuery = prepareFtsQuery(query);

    let whereClause = '';
    const params: any[] = [];

    if (scopeFilter && scopeFilter.length > 0) {
      const placeholders = scopeFilter.map(() => '?').join(',');
      whereClause = `AND m.scope IN (${placeholders})`;
      params.push(...scopeFilter);
    }

    const stmt = this.db.prepare(`
      SELECT
        m.id, m.text, m.category, m.scope, m.importance,
        m.timestamp, m.metadata, m.vector,
        bm25(fts_memories) as score
      FROM fts_memories
      JOIN memories m ON m.rowid = fts_memories.rowid
      WHERE fts_memories MATCH ?
        ${whereClause}
      ORDER BY score
      LIMIT ?
    `);

    const results = stmt.all(ftsQuery, ...params, fetchLimit) as any[];

    const mapped: MemorySearchResult[] = [];

    for (const row of results) {
      const rawScore = Number(row.score);
      const normalizedScore = Math.min(1, 1 / (1 + Math.exp(rawScore / 5)));

      const entry = this.rowToEntry(row);

      if (options?.excludeInactive && !isMemoryActiveAt(parseSmartMetadata(entry.metadata, entry))) {
        continue;
      }

      mapped.push({ entry, score: normalizedScore });

      if (mapped.length >= safeLimit) break;
    }

    return mapped;
  }

  async delete(id: string, scopeFilter?: string[]): Promise<boolean> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) {
      throw new Error(`Memory ${id} is outside accessible scopes`);
    }

    const entry = await this.getById(id, scopeFilter);
    if (!entry) return false;

    try {
      // vec0 不支持 DELETE，需要重建表
      const deleteMemories = this.db.prepare(`DELETE FROM memories WHERE id = ?`);
      const deleteFts = this.db.prepare(`DELETE FROM fts_memories WHERE rowid = (SELECT rowid FROM memories WHERE id = ?)`);

      // 使用事务确保一致性
      const transaction = this.db.transaction(() => {
        deleteMemories.run(id);
        deleteFts.run(id);
      });

      transaction();

      // 重建 vec_memories 以清理幽灵数据
      this.rebuildVecIndex();

      return true;
    } catch (error) {
      console.error('Delete error:', error);
      return false;
    }
  }

  private rebuildVecIndex(): void {
    try {
      this.db.exec(`
        DROP TABLE IF EXISTS vec_memories;
        CREATE VIRTUAL TABLE vec_memories
        USING vec0(
          vector float[${this.vectorDim}],
          id TEXT
        );
        INSERT INTO vec_memories(rowid, id, vector)
        SELECT rowid, id, vector FROM memories;
      `);
    } catch (error) {
      console.error('Rebuild vec index error:', error);
    }
  }

  async list(
    scopeFilter?: string[],
    category?: string,
    limit = 20,
    offset = 0
  ): Promise<MemoryEntry[]> {
    await this.ensureInitialized();

    if (isExplicitDenyAllScopeFilter(scopeFilter)) return [];

    const conditions: string[] = [];
    const params: any[] = [];

    if (scopeFilter && scopeFilter.length > 0) {
      const placeholders = scopeFilter.map(() => '?').join(',');
      conditions.push(`scope IN (${placeholders})`);
      params.push(...scopeFilter);
    }

    if (category) {
      conditions.push('category = ?');
      params.push(category);
    }

    const whereClause = conditions.length > 0
      ? `WHERE ${conditions.join(' AND ')}`
      : '';

    const stmt = this.db.prepare(`
      SELECT id, text, category, scope, importance, timestamp, metadata, vector
      FROM memories
      ${whereClause}
      ORDER BY timestamp DESC
      LIMIT ? OFFSET ?
    `);

    const results = stmt.all(...params, limit, offset) as any[];

    return results.map(row => this.rowToEntry(row));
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

    let whereClause = '';
    const params: any[] = [];

    if (scopeFilter && scopeFilter.length > 0) {
      const placeholders = scopeFilter.map(() => '?').join(',');
      whereClause = `WHERE scope IN (${placeholders})`;
      params.push(...scopeFilter);
    }

    const stmt = this.db.prepare(`
      SELECT scope, category
      FROM memories
      ${whereClause}
    `);

    const results = stmt.all(...params) as any[];

    const scopeCounts: Record<string, number> = {};
    const categoryCounts: Record<string, number> = {};

    for (const row of results) {
      const scope = row.scope || 'global';
      const category = row.category;

      scopeCounts[scope] = (scopeCounts[scope] || 0) + 1;
      categoryCounts[category] = (categoryCounts[category] || 0) + 1;
    }

    return {
      totalCount: results.length,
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

    const existing = await this.getById(id, scopeFilter);
    if (!existing) return null;

    const updated: MemoryEntry = {
      ...existing,
      text: updates.text ?? existing.text,
      vector: updates.vector ?? existing.vector,
      category: updates.category ?? existing.category,
      importance: updates.importance ?? existing.importance,
      metadata: updates.metadata ?? existing.metadata,
      timestamp: existing.timestamp
    };

    this.updateStmt!.run(
      updated.text,
      JSON.stringify(updated.vector),
      updated.category,
      updated.scope,
      updated.importance,
      updated.timestamp,
      updated.metadata,
      id
    );

    return updated;
  }

  async patchMetadata(
    id: string,
    patch: MetadataPatch,
    scopeFilter?: string[]
  ): Promise<MemoryEntry | null> {
    const existing = await this.getById(id, scopeFilter);
    if (!existing) return null;

    const metadata = buildSmartMetadata(existing, patch);
    return this.update(
      id,
      { metadata: stringifySmartMetadata(metadata) },
      scopeFilter
    );
  }

  async bulkDelete(scopeFilter: string[], beforeTimestamp?: number): Promise<number> {
    await this.ensureInitialized();

    const conditions: string[] = [];
    const params: any[] = [];

    if (scopeFilter.length > 0) {
      const placeholders = scopeFilter.map(() => '?').join(',');
      conditions.push(`scope IN (${placeholders})`);
      params.push(...scopeFilter);
    }

    if (beforeTimestamp) {
      conditions.push('timestamp < ?');
      params.push(beforeTimestamp);
    }

    if (conditions.length === 0) {
      throw new Error(
        'Bulk delete requires at least scope or timestamp filter for safety'
      );
    }

    const whereClause = conditions.join(' AND ');

    // 先计数
    const countStmt = this.db.prepare(`SELECT COUNT(*) as count FROM memories WHERE ${whereClause}`);
    const countResult = countStmt.get(...params) as any;
    const deleteCount = countResult.count;

    // 再删除（触发器会自动清理 vec_memories 和 fts_memories）
    if (deleteCount > 0) {
      const deleteStmt = this.db.prepare(`DELETE FROM memories WHERE ${whereClause}`);
      deleteStmt.run(...params);
    }

    return deleteCount;
  }

  getStorageBackend(): string {
    return 'sqlite';
  }

  get hasFtsSupport(): boolean {
    return true;
  }

  get lastFtsError(): string | null {
    return null;
  }

  getFtsStatus(): { available: boolean; lastError: string | null } {
    return {
      available: true,
      lastError: null
    };
  }

  async rebuildFtsIndex(): Promise<{ success: boolean; error?: string }> {
    await this.ensureInitialized();

    try {
      // 重建 FTS5 索引
      this.db.exec(`
        DROP TABLE IF EXISTS fts_memories;
        CREATE VIRTUAL TABLE fts_memories
        USING fts5(
          text,
          content='memories',
          content_rowid=rowid
        );

        INSERT INTO fts_memories(rowid, text)
        SELECT rowid, text FROM memories;
      `);

      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, error: msg };
    }
  }

  close(): void {
    this.db.close();
  }

  get dbPath(): string {
    return this.databasePath;
  }
}
