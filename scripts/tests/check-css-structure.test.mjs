import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../check-css-structure.mjs', import.meta.url));

function scanCssFile(css, name = 'fixture.css') {
  const root = mkdtempSync(join(tmpdir(), 'css-structure-'));
  try {
    mkdirSync(join(root, 'css'));
    writeFileSync(join(root, 'css', name), css, 'utf8');
    const result = spawnSync(process.execPath, [checker, `--root=${root}`], { encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('S4 拦住 chat.css 写法（--ds-*/--status-* 提前闭合注释）', () => {
  const r = scanCssFile(`/* 行状态位
   既有 --ds-*/--status-* 令牌（零新增色值字面量）。
   无障碍说明。 */
.bg-row-status { display: inline-flex; }
`);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\[S4\]/);
});

test('S4 拦住 friends.css 写法（ds-space-*/ds-fs-*）', () => {
  const r = scanCssFile(`/* 群聊 Bot
   尺寸/间距档沿用 ds-space-*/ds-fs-* 单源（check-msgstyle-single-source 门禁）。
   ══════════════════ */
.fm-msg-sender-bot { display: inline-flex; }
`);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\[S4\]/);
});

test('S4 拦住 mobileLayer.css 写法（--mfs-*/--mtap）', () => {
  const r = scanCssFile(`/* AskUser 卡附件区
   令牌全走 --mfs-*/--mtap 桥（--ds-* 手机字号层），零新色值。 */
body.mobile-layer .option-box .att-file.ask-att-file { min-height: var(--mtap); }
`);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\[S4\]/);
});

test('S4 拦住 design-system.css 原写法（var(--btn-*/--ds-*)）', () => {
  const r = scanCssFile(`@media (hover: hover) {
  /* 状态
     主题 = 全部 var(--btn-*/--ds-*) 双主题令牌，零裸色值。 */
  .ds-btn { display: inline-flex; }
}
`);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\[S4\]/);
});

test('S4 追加拦住 taskList.css 写法（注释内 .task-check*/）', () => {
  const r = scanCssFile(`/* 旧任务行 CSS（.task-item/.task-check*/.task-label/.task-desc/
   .task-meta） */
@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
`);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\[S4\]/);
});

test('input.css:2050 行尾闭合（*/ 在行尾）按判据不报 S4（非行内提前闭合）', () => {
  const r = scanCssFile(`/* 换装批：暗档覆写整体退役 —— 材质已换代 --g2-fab-*/
/* --g2-ink-* token，双档由 stand-tokens.css 自解析。 */
.att-file { background: #282b33; }
`);
  assert.equal(r.status, 0, r.output);
  assert.doesNotMatch(r.output, /S4/);
});
