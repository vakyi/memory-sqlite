/**
 * CPU 兼容性检测模块
 * 通过尝试加载 LanceDB 来检测 CPU 指令集支持
 */

import { createRequire } from "node:module";

export interface CpuFeatures {
  supported: boolean;
  reason?: string;
}

const requireFromHere = createRequire(import.meta.url);

export class CpuDetector {
  private _cache: CpuFeatures | null = null;

  detect(): CpuFeatures {
    if (this._cache) return this._cache;

    try {
      requireFromHere("@lancedb/lancedb");
      this._cache = { supported: true };
      return this._cache;
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (/AVX|avx2|SSE4_2|illegal instruction|Instruction set/i.test(msg)) {
        this._cache = {
          supported: false,
          reason: "CPU lacks required instruction set (AVX/AVX2)",
        };
      } else {
        this._cache = {
          supported: false,
          reason: msg,
        };
      }

      if (this._cache.reason) {
        console.warn(
          "[memory-lancedb-pro] LanceDB unavailable:",
          this._cache.reason,
        );
      }
      return this._cache;
    }
  }
}
