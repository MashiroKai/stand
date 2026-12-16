// media-thumb-width.test.mjs — 媒体压缩批 P0（2026-12-16）缩略宽度/GIF 规则单测。
//
// 可执行闸（纯函数、零浏览器、零端口；由 `node --test scripts/tests/` 执行）：
//   W1 previewWidth 视口口径夹取 [240,1600]
//   W2 按盒子取宽 clamp(ceil(boxW*dpr), 96, 1600) + data-nf-thumb-w 优先
//   W3 ?w= 只对位图扩展名发（视频/音频/SVG/文档 → 0 = 原图）
//   W4 GIF ≤2MiB 直出动图（不缩）；>2MiB 才首帧静态缩略；大小未知时保守直出
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THUMB_W_MIN, THUMB_W_MAX, GIF_INLINE_MAX_BYTES,
  isBitmapName, isGifName, clampThumbWidth, previewWidth,
  thumbWidthForBox, resolveThumbWidth, thumbWidthForPath,
} from '../../src/main/resources/web/js/mediaThumbWidth.js';

test('W1: previewWidth clamps viewport*dpr to [240, 1600]', () => {
  const prev = globalThis.window;
  try {
    globalThis.window = { innerWidth: 100, devicePixelRatio: 1 };
    assert.equal(previewWidth(), 240);
    globalThis.window = { innerWidth: 390, devicePixelRatio: 3 };
    assert.equal(previewWidth(), 1170);
    globalThis.window = { innerWidth: 3840, devicePixelRatio: 1 };
    assert.equal(previewWidth(), 1600);
  } finally {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  }
});

test('W2: box width = clamp(ceil(box*dpr), 96, 1600); data-nf-thumb-w wins', async () => {
  const prev = globalThis.window;
  try {
    globalThis.window = { innerWidth: 1280, devicePixelRatio: 2 };
    const box = (w, ds = {}) => ({ dataset: ds, getBoundingClientRect: () => ({ width: w }) });
    assert.equal(thumbWidthForBox(box(28)), 96, '28px 附件格 @2x = 56 → 下限 96');
    assert.equal(thumbWidthForBox(box(220)), 440, '气泡 220px @2x = 440');
    assert.equal(thumbWidthForBox(box(900)), 1600, '超宽夹到 1600');
    assert.equal(thumbWidthForBox(box(0)), 0, '未布局 ⇒ 0');
    assert.equal(thumbWidthForBox(box(500, { nfThumbW: '96' })), 96, '显式 data-nf-thumb-w 优先');
    assert.equal(THUMB_W_MIN, 96);
    assert.equal(THUMB_W_MAX, 1600);
    assert.equal(clampThumbWidth('abc'), 0);
    const el = box(28);
    assert.equal(await resolveThumbWidth(el, 1000), 96);
  } finally {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  }
});

test('W3: ?w= only for bitmap extensions (video/audio/svg/doc → 0 = original)', () => {
  assert.equal(isBitmapName('/a/b/photo.JPG'), true);
  assert.equal(isBitmapName('pic.webp'), true);
  assert.equal(isBitmapName('anim.gif?x=1'), true);
  assert.equal(isBitmapName('clip.mp4'), false);
  assert.equal(isBitmapName('voice.m4a'), false);
  assert.equal(isBitmapName('diagram.svg'), false);
  assert.equal(isBitmapName('doc.pdf'), false);
  assert.equal(thumbWidthForPath('/a/photo.jpg', 0, 440), 440);
  assert.equal(thumbWidthForPath('/a/clip.mp4', 0, 440), 0);
  assert.equal(thumbWidthForPath('/a/voice.mp3', 0, 440), 0);
  assert.equal(thumbWidthForPath('/a/icon.svg', 0, 440), 0);
  assert.equal(thumbWidthForPath('', 0, 440), 0);
});

test('W4: GIF ≤2MiB stays animated (no ?w=); >2MiB gets static first-frame thumb', () => {
  assert.equal(GIF_INLINE_MAX_BYTES, 2 * 1024 * 1024);
  assert.equal(isGifName('a/b.GIF'), true);
  assert.equal(isGifName('a/b.png'), false);
  assert.equal(thumbWidthForPath('fun.gif', 1024 * 1024, 440), 0, '≤2MiB 直出动图');
  assert.equal(thumbWidthForPath('fun.gif', 2 * 1024 * 1024, 440), 0, '恰好 2MiB 仍直出');
  assert.equal(thumbWidthForPath('fun.gif', 2 * 1024 * 1024 + 1, 440), 440, '>2MiB 取首帧静态缩略');
  assert.equal(thumbWidthForPath('fun.gif', 0, 440), 0, '大小未知保守直出（不冻动画）');
});
