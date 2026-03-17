/**
 * CPU 兼容性检测模块
 * 通过尝试加载 LanceDB 来检测 CPU 指令集支持
 */

export interface CpuFeatures {
  supported: boolean;
  reason?: string;
}

export class CpuDetector {
  private _cache: CpuFeatures | null = null;

  detect(): CpuFeatures {
    if (this._cache) return this._cache;

    try {
      // 尝试动态导入 LanceDB
      require('@lancedb/lancedb');
      this._cache = { supported: true };
      return this._cache;
    } catch (err: any) {
      const msg = err?.message || String(err);
      // 检测是否是 CPU 指令集错误
      if (/AVX|avx2|SSE4_2|illegal instruction|Instruction set/i.test(msg)) {
        this._cache = {
          supported: false,
          reason: 'CPU lacks required instruction set (AVX/AVX2)'
        };
        console.warn('[memory-lancedb-pro] LanceDB unavailable:', this._cache.reason);
        return this._cache;
      }
      // 其他错误（如文件不存在），假设支持
      this._cache = { supported: true, reason: msg };
      return this._cache;
    }
  }
}
