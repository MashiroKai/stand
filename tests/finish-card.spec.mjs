// finish-card.spec.mjs — `Finish` 结果卡的 node 规格（retire-report-block PR A，A12）。
// 直跑：node --test tests/finish-card.spec.mjs（不占 sbt，无浏览器、无 jsdom）。
//
// 覆盖：① 载荷归一（两态 status、五字段、坏形状降级）；② 卡面 HTML（状态丸、markdown
// 摘要、artifact 芯片、verification/issues 折叠）；③ 流式占位；④ 工具名判定（Finish /
// Finish(done) / 别家名字）；⑤ 深色变量：卡面只用 --ds-* token（无硬编码色值）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const mod = await import(new URL('../src/main/resources/web/js/finishCard.js', import.meta.url));
const {
  FINISH_CARD_CLASS,
  FINISH_PENDING_CLASS,
  isFinishToolLabel,
  normalizeFinishPayload,
  artifactLabel,
  finishCardHtml,
  finishPendingHtml,
} = mod;

const cssPath = fileURLToPath(new URL('../src/main/resources/web/css/chat.css', import.meta.url));
const css = readFileSync(cssPath, 'utf8');

test('A12 归一：五字段齐备、status 两态、artifact 逐项成芯片模型', () => {
  const p = normalizeFinishPayload({
    status: 'waiting',
    summary: 'Waiting for approval.',
    artifacts: [{ path: 'C:\\work\\report.md', kind: 'report', note: 'the PR report' }, '/abs/a.png'],
    verification: 'sbt compile EXIT=0',
    issues: ['PR-B pending', '   '],
  });
  assert.equal(p.status, 'waiting');
  assert.equal(p.summary, 'Waiting for approval.');
  assert.deepEqual(p.artifacts, [
    { path: 'C:\\work\\report.md', kind: 'report', note: 'the PR report' },
    { path: '/abs/a.png', kind: '', note: '' },
  ]);
  assert.equal(p.verification, 'sbt compile EXIT=0');
  assert.deepEqual(p.issues, ['PR-B pending'], 'blank issues dropped');
});

test('A12 归一：坏形状降级为 null / 默认 done，绝不抛错（展示面不是闸）', () => {
  assert.equal(normalizeFinishPayload(null), null);
  assert.equal(normalizeFinishPayload('not json'), null);
  assert.equal(normalizeFinishPayload({ status: 'bogus', summary: 'x' }).status, 'done', 'unknown status falls back to done');
  assert.deepEqual(normalizeFinishPayload({}).artifacts, []);
  const parsed = normalizeFinishPayload(JSON.stringify({ status: 'done', summary: 'from a string' }));
  assert.equal(parsed.summary, 'from a string', 'JSON string arguments are accepted');
});

test('A12 卡面：状态丸 + 标题 + markdown 摘要（注入的渲染器决定正文）', () => {
  const html = finishCardHtml(
    normalizeFinishPayload({ status: 'done', summary: '**Shipped.**' }),
    { renderMarkdown: (t) => `<p>${t}</p>` },
  );
  assert.match(html, new RegExp(`class="${FINISH_CARD_CLASS}" data-nf-finish-status="done"`));
  assert.match(html, /__pill __pill--done|__pill--done/, 'status pill carries the status class');
  assert.match(html, /<p>\*\*Shipped\.\*\*<\/p>/, 'summary goes through the injected renderer');
  assert.match(html, /__title\">Finish</, 'the card is titled Finish');
});

test('A12 卡面：无渲染器时摘要按转义文本 + 换行展开（纯字符串面不丢内容）', () => {
  const html = finishCardHtml(normalizeFinishPayload({ status: 'done', summary: 'a < b\nc' }));
  assert.match(html, /a &lt; b<br>c/);
  assert.doesNotMatch(html, /<b>/, 'no raw HTML leaks through');
});

test('A12 卡面：artifact 芯片带绝对路径与文件名，note 进 title', () => {
  const html = finishCardHtml(
    normalizeFinishPayload({
      status: 'done',
      summary: 's',
      artifacts: [{ path: '/abs/dir/report.md', kind: 'report', note: 'the PR report' }],
    }),
  );
  assert.match(html, /data-nf-artifact="\/abs\/dir\/report\.md"/);
  assert.match(html, /__chip-kind">report</);
  assert.match(html, /__chip-name">report\.md</);
  assert.match(html, /title="\/abs\/dir\/report\.md — the PR report"/);
  assert.equal(artifactLabel('C:\\work\\a.png'), 'a.png', 'Windows separator handled');
});

test('A12 卡面：verification / issues 收进一个折叠块；两者都空则不给折叠器', () => {
  const withDetail = finishCardHtml(
    normalizeFinishPayload({ status: 'done', summary: 's', verification: 'EXIT=0', issues: ['one'] }),
  );
  assert.match(withDetail, /<details class="nf-finish-card__details">/);
  assert.match(withDetail, /EXIT=0/);
  assert.match(withDetail, /<li>one<\/li>/);
  const bare = finishCardHtml(normalizeFinishPayload({ status: 'done', summary: 's' }));
  assert.doesNotMatch(bare, /<details/, 'no empty collapsible');
});

test('A12 流式占位：pending 类 + submitting 文案（参数还在流里时的面）', () => {
  const html = finishPendingHtml();
  assert.match(html, new RegExp(FINISH_PENDING_CLASS));
  assert.match(html, /submitting result…/);
  assert.match(html, /__pill">submitting</);
});

test('A12 工具名判定：Finish / Finish(done) 命中，别家名字与空值不命中', () => {
  assert.equal(isFinishToolLabel('Finish'), true);
  assert.equal(isFinishToolLabel('Finish(done)'), true);
  assert.equal(isFinishToolLabel('Finish — done'), true);
  assert.equal(isFinishToolLabel('Bash'), false);
  assert.equal(isFinishToolLabel('Finisher'), false, 'prefix-only names must not match');
  assert.equal(isFinishToolLabel(''), false);
  assert.equal(isFinishToolLabel(null), false);
});

test('A12 深色面色：卡面样式零硬编码色值，只用 --ds-* token', () => {
  const block = css.slice(css.indexOf(`.${FINISH_CARD_CLASS} {`));
  const end = block.indexOf('\n\n.nf-bgwait');
  const rules = block.slice(0, end > 0 ? end : block.length);
  assert.ok(rules.length > 200, 'the card CSS block exists');
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b/, 'no hex colours — dark mode rides the tokens');
  assert.doesNotMatch(rules, /rgba?\(/, 'no rgb()/rgba() literals');
  assert.match(rules, /var\(--ds-/, 'design-system variables only');
});
