// tests/unit/create-temp-bubble-icon.unit.mjs — 「发起临时会话」虚线气泡图标单源钉
// （作者令 2026-12-16 10:30：「Canvas Ask ... 图标应该要跟我们创建临时会话的图标长得一样」）
//
// 口径：node:test + node:assert/strict，零浏览器依赖 —— createElementNS 用最小桩。
// 判据：
//   1. createTempBubbleIcon 产出同一枚 24 视框 / stroke-width 2.1 / 三段弧线的 svg；
//      className 可选（Canvas Ask 入口钮挂 ask-fab-ic-chat 作开合态切换钩子）。
//   2. 单源：三段弧线字面量只在 components/createFab.js 出现一份；askFab.js 的 chat
//      档与 botMode.js 的 bubble 档都调用 createTempBubbleIcon（不得复制第二份）。
//   3. botMode.js 的临时会话 / 创建宠物入口（bubble 档）图标与 Canvas Ask 入口同一构造点。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const WEB = fileURLToPath(new URL('../../src/main/resources/web', import.meta.url));
const JS = join(WEB, 'js');

class StubNode {
  constructor(tag) {
    this.tagName = tag;
    this.attrs = new Map();
    this.children = [];
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  appendChild(child) { this.children.push(child); return child; }
}

globalThis.document = {
  createElementNS: (_ns, tag) => new StubNode(tag),
};

const { createTempBubbleIcon } = await import('../../src/main/resources/web/js/components/createFab.js');

const ARCS = [
  'M 6.2 7.2 A 7.5 7.5 0 0 1 17.8 7.2',
  'M 19.3 10.6 A 7.5 7.5 0 0 1 14.2 19.1',
  'M 10.4 19.3 L 4.5 20.5 L 5.7 15.2 A 7.5 7.5 0 0 1 4.7 10.6',
];

const read = (rel) => readFileSync(join(WEB, rel), 'utf8');

test('createTempBubbleIcon: 产出标准虚线气泡（24 视框 / stroke-width 2.1 / 三段弧线）', () => {
  const svg = createTempBubbleIcon();
  assert.equal(svg.tagName, 'svg');
  assert.equal(svg.getAttribute('viewBox'), '0 0 24 24');
  assert.equal(svg.getAttribute('fill'), 'none');
  assert.equal(svg.getAttribute('stroke'), 'currentColor');
  assert.equal(svg.getAttribute('stroke-width'), '2.1');
  assert.equal(svg.getAttribute('stroke-linecap'), 'round');
  assert.equal(svg.getAttribute('stroke-linejoin'), 'round');
  assert.equal(svg.getAttribute('aria-hidden'), 'true');
  assert.equal(svg.getAttribute('class'), null);
  assert.deepEqual(svg.children.map((p) => p.getAttribute('d')), ARCS);
  assert.ok(svg.children.every((p) => p.tagName === 'path'));
});

test('createTempBubbleIcon: className 参数只影响 class 属性（Canvas Ask 开合态钩子）', () => {
  const svg = createTempBubbleIcon('ask-fab-ic-chat');
  assert.equal(svg.getAttribute('class'), 'ask-fab-ic-chat');
  assert.deepEqual(svg.children.map((p) => p.getAttribute('d')), ARCS);
});

test('单源：虚线气泡弧线只在 createFab.js 有一份，askFab / botMode 都走同一构造点', () => {
  const hits = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir)) {
      if (ent === 'vendor') continue;
      const full = join(dir, ent);
      if (statSync(full).isDirectory()) walk(full);
      else if (ent.endsWith('.js') && readFileSync(full, 'utf8').includes(ARCS[0])) hits.push(full);
    }
  };
  walk(JS);
  assert.deepEqual(
    hits.map((f) => f.slice(JS.length + 1).replace(/\\/g, '/')),
    ['components/createFab.js'],
  );

  const askFab = read('js/askFab.js');
  const botMode = read('js/botMode.js');
  assert.match(askFab, /chat:\s*\(\)\s*=>\s*createTempBubbleIcon\('ask-fab-ic-chat'\)/);
  assert.match(botMode, /import \{[^}]*createTempBubbleIcon[^}]*\} from '\.\/components\/createFab\.js'/);
  assert.match(botMode, /iconType === 'bubble'\s*\?\s*createTempBubbleIcon\(\)/);
  assert.doesNotMatch(botMode, /createDashedBubbleSvg/);
});
