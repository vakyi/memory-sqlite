/**
 * CPU 兼容性检测测试
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import jitiFactory from 'jiti';

const jiti = jitiFactory(import.meta.url, { interopDefault: true });
const { CpuDetector } = jiti('../src/cpu-detect.ts');

test('CpuDetector should detect CPU features', () => {
  const detector = new CpuDetector();
  const features = detector.detect();
  assert.ok('supported' in features);
  assert.strictEqual(typeof features.supported, 'boolean');
});

test('CpuDetector should cache detection results', () => {
  const detector = new CpuDetector();
  const result1 = detector.detect();
  const result2 = detector.detect();
  assert.strictEqual(result1, result2);
});

test('CpuDetector should return supported=true or supported=false with reason', () => {
  const detector = new CpuDetector();
  const features = detector.detect();

  if (features.supported) {
    // 如果支持，可能没有 reason，或者 reason 是其他错误信息
    assert.ok(true);
  } else {
    // 如果不支持，必须有 reason
    assert.ok(features.reason);
    assert.strictEqual(typeof features.reason, 'string');
    console.log('CPU not supported:', features.reason);
  }
});
