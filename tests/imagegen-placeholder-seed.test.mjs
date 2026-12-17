// imagegen-placeholder-seed.test.mjs — GenerateImage 占位框波源种子纯逻辑闸（#5217）。
// 覆盖：波源约束（四边 ≥10% 边距 + 避开中心 12% 半径圆）、确定性（同种子同点）、
// 同一占位元素多次读取稳定（data 属性）、多次生图波源不同、D1 点阵与涟漪脉冲口径。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WAVE_MARGIN, CENTER_CLEAR_RADIUS, PH_PERIOD,
  isGenerateImageLabel, isValidWavePoint, seedFromRandom,
  wavePointFromSeed, ensureWaveSeed, buildDotField,
  rippleWeight, dotVisual,
} from '../src/main/resources/web/js/imagegenPlaceholder.js';

test('isGenerateImageLabel: 只认 GenerateImage 工具（含参数/换行形态）', () => {
  assert.equal(isGenerateImageLabel('GenerateImage'), true);
  assert.equal(isGenerateImageLabel('GenerateImage("a red apple")'), true);
  assert.equal(isGenerateImageLabel('GenerateImage("x")\n{"prompt":"x"}'), true);
  assert.equal(isGenerateImageLabel('ImageGen("x")'), false);
  assert.equal(isGenerateImageLabel('Pop("x")'), false);
  assert.equal(isGenerateImageLabel('Read("x")'), false);
  assert.equal(isGenerateImageLabel(''), false);
  assert.equal(isGenerateImageLabel(null), false);
  assert.equal(isGenerateImageLabel(undefined), false);
});

test('isValidWavePoint: 边距 ≥10% 且不在中心 12% 半径圆内', () => {
  assert.equal(WAVE_MARGIN, 0.10);
  assert.equal(CENTER_CLEAR_RADIUS, 0.12);
  assert.equal(isValidWavePoint(0.10, 0.10), true);
  assert.equal(isValidWavePoint(0.90, 0.90), true);
  assert.equal(isValidWavePoint(0.09, 0.5), false);
  assert.equal(isValidWavePoint(0.91, 0.5), false);
  assert.equal(isValidWavePoint(0.5, 0.09), false);
  assert.equal(isValidWavePoint(0.5, 0.91), false);
  assert.equal(isValidWavePoint(NaN, 0.5), false);
  // 中心圆内（含边界内）
  assert.equal(isValidWavePoint(0.5, 0.5), false);
  assert.equal(isValidWavePoint(0.56, 0.5), false);
  assert.equal(isValidWavePoint(0.5 + 0.11 * Math.SQRT1_2, 0.5 + 0.11 * Math.SQRT1_2), false);
  // 圆外一点（恰好 > 12%）
  assert.equal(isValidWavePoint(0.5 + 0.13, 0.5), true);
});

test('wavePointFromSeed: 大量种子全部满足约束，且同种子确定性复现', () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const p = wavePointFromSeed(seed);
    assert.equal(isValidWavePoint(p.x, p.y), true, `seed=${seed} -> (${p.x},${p.y})`);
    assert.ok(p.x >= 0.10 && p.x <= 0.90);
    assert.ok(p.y >= 0.10 && p.y <= 0.90);
    assert.ok(Math.hypot(p.x - 0.5, p.y - 0.5) >= 0.12);
    const again = wavePointFromSeed(seed);
    assert.deepEqual(again, p);
  }
});

test('ensureWaveSeed: 同一元素多次读取稳定（种子与坐标挂在 data 属性上）', () => {
  /** @type {{ dataset: Record<string, string> }} */
  const el = { dataset: {} };
  const first = ensureWaveSeed(el);
  assert.ok(Number.isInteger(first.seed) && first.seed > 0);
  assert.equal(el.dataset.igSeed, String(first.seed));
  assert.equal(el.dataset.igWaveX, String(first.x));
  assert.equal(el.dataset.igWaveY, String(first.y));
  for (let i = 0; i < 5; i++) {
    const again = ensureWaveSeed(el);
    assert.deepEqual(again, first);
  }
  assert.equal(isValidWavePoint(first.x, first.y), true);
});

test('多次生图（新建占位元素）波源互不相同且全部满足约束', () => {
  const points = [];
  for (let i = 0; i < 12; i++) {
    const el = { dataset: {} };
    const s = ensureWaveSeed(el);
    assert.equal(isValidWavePoint(s.x, s.y), true);
    points.push(`${s.seed}:${s.x},${s.y}`);
  }
  assert.equal(new Set(points).size, 12, '每次生图的种子/波源必须不同');
  const coords = points.map(s => s.split(':')[1]);
  assert.equal(new Set(coords).size, 12, '每次生图的波源坐标必须不同');
});

test('seedFromRandom: 映射为 uint32 随机范围', () => {
  assert.equal(seedFromRandom(() => 0) >= 1, true);
  assert.equal(seedFromRandom(() => 0.999999999), Math.floor(0.999999999 * 0x100000000) >>> 0);
  const seen = new Set();
  for (let i = 0; i < 20; i++) seen.add(seedFromRandom());
  assert.ok(seen.size > 1);
});

test('buildDotField: D1 点阵规模、点径/亮度/坐标范围与候选口径一致', () => {
  const dots = buildDotField(0.37, 0.42);
  assert.ok(dots.length >= 85 && dots.length <= 115, `dots=${dots.length}`);
  for (const d of dots) {
    assert.ok(d.x >= 0 && d.x <= 220);
    assert.ok(d.y >= 0 && d.y <= 220);
    assert.ok(d.r >= 0.65 && d.r <= 2.75, `r=${d.r}`);
    assert.ok(d.o >= 0.42 && d.o <= 1.0, `o=${d.o}`);
    assert.ok(d.peak >= 0 && d.peak < PH_PERIOD, `peak=${d.peak}`);
  }
  // 不同波源改变相位（波峰出现时刻）但不改变点阵几何
  const dots2 = buildDotField(0.7, 0.3);
  assert.equal(dots.length, dots2.length);
  assert.notDeepEqual(dots.map(d => d.peak), dots2.map(d => d.peak));
  assert.deepEqual(dots.map(d => [d.x, d.y]), dots2.map(d => [d.x, d.y]));
});

test('rippleWeight / dotVisual: 波经过时波峰为 o / 1.15，其余时刻回落 .06 / .5', () => {
  const o = 0.8;
  const peak = 0.42;
  const atPeak = dotVisual(rippleWeight(peak, peak), o);
  assert.equal(atPeak.opacity, o);
  assert.equal(atPeak.scale, 1.15);
  const far = dotVisual(rippleWeight(peak + PH_PERIOD / 2, peak), o);
  assert.ok(Math.abs(far.opacity - 0.06) < 1e-3, `opacity=${far.opacity}`);
  assert.ok(Math.abs(far.scale - 0.5) < 1e-3, `scale=${far.scale}`);
  // 周期循环
  const wrap = dotVisual(rippleWeight(peak + PH_PERIOD, peak), o);
  assert.equal(wrap.opacity, atPeak.opacity);
  assert.equal(wrap.scale, atPeak.scale);
});
