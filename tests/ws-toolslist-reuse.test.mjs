// 加速审计批 2026-12-22（#5850 同场专项）：工具清单跨连接 60s 复用窗的源契约。
// 房内既有风格 = ws-first-screen-dedup.test.mjs 的 source-contract（node --test 下
// 直接对源文本断言；ws.js 依赖 DOM 图谱，不在此处真实 import）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const js = (f) =>
  readFileSync(join(here, '..', 'src', 'main', 'resources', 'web', 'js', f), 'utf8');

test('ws.js: toolsList 60s reuse window exists and gates the onopen connect leg', () => {
  const ws = js('ws.js');
  assert.match(ws, /const TOOLS_LIST_REUSE_MS = 60000;/);
  // onopen 连接腿不再无条件重发 getToolsList —— 走复用窗闸
  assert.match(ws, /maybeRequestToolsListOnConnect\(\);/);
  // 裸 getToolsList 发送恰两处：复用窗闸的未命中腿 + 插件变更的强制重取出口
  const sends = ws.match(/sendWs\(\{\s*type:\s*'getToolsList'\s*\}\)/g) || [];
  assert.equal(sends.length, 2, `expected exactly 2 getToolsList sends (gate miss leg + refreshToolsList), got ${sends.length}`);
  // 新鲜戳出口（main.js toolsList 单一写者回调）与强制重取出口都在
  assert.match(ws, /export function markToolsListFresh\(\)/);
  assert.match(ws, /export function refreshToolsList\(\)/);
  // 闸的放行条件必须同时要求：非空数组 + 60s 窗内 —— 首连/空表/窗外必取
  const gate = ws.match(/function maybeRequestToolsListOnConnect\(\) \{[\s\S]*?\n\}/);
  assert.ok(gate, 'gate function body found');
  assert.match(gate[0], /Array\.isArray\(state\.availableTools\)/);
  assert.match(gate[0], /state\.availableTools\.length > 0/);
  assert.match(gate[0], /Date\.now\(\) - lastToolsListFreshAt\) < TOOLS_LIST_REUSE_MS/);
});

test('main.js: toolsList handler stays the single writer and stamps freshness on response landing', () => {
  const main = js('main.js');
  const handler = main.match(/onMessage\('toolsList', \(msg\) => \{[\s\S]*?\n\}\);/);
  assert.ok(handler, 'toolsList handler found');
  assert.match(handler[0], /state\.availableTools = msg\.tools;/);
  assert.match(handler[0], /markToolsListFresh\(\);/);
  // 单一写者契约：全文件恰一处从帧写 state.availableTools（perf-481 A4 的收口不回退）
  const writes = main.match(/state\.availableTools = msg\.tools;/g) || [];
  assert.equal(writes.length, 1, `expected exactly 1 toolsList writer, got ${writes.length}`);
  assert.match(main, /import \{[^}]*markToolsListFresh[^}]*\} from '\.\/ws\.js';/);
});

test('plugins.js: every tool-set mutation forces an immediate refresh', () => {
  const plugins = js('plugins.js');
  assert.match(plugins, /import \{ refreshToolsList \} from '\.\/ws\.js';/);
  // 调用点 = 市场安装 / 卸载 / 源更新（4 空格族 ×3）+ 安装链接腿 + 派发启停 = 5
  const calls = plugins.match(/refreshToolsList\(\);/g) || [];
  assert.ok(calls.length >= 5, `expected >=5 refresh call sites, got ${calls.length}`);
  // 变更成功点的缓存失效与工具清单重取相邻（装/卸/更新四腿同族）
  const paired = plugins.match(/invalidatePluginsCache\(\{ updates: true \}\);\n\s*refreshToolsList\(\);/g) || [];
  assert.ok(paired.length >= 4, `expected >=4 paired invalidate+refresh legs, got ${paired.length}`);
});
