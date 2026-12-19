// 判定腿失败卡（F 项）before/after 截图装置（自包含：本地静态服务真实 js/css，
// 零后端、零 sbt、随机端口、不碰宿主实例）。
// 修前 = 基线 49792a288 的 llmFailureCard.js（把 layer=decision 回落成「主代理」，
//        无判定腿/耗时/合并次数，无「重试 / 人工处理后继续」动作）；
// 修后 = 本分支（判定腿：模型调用失败 + 判定腿/模型/耗时/合并次数 + 重试 /
//        人工处理后继续 / 换模型）。
// 运行：node tests/decision-leg-failure-card-shots.mjs
// 输出：<OUT_DIR>/before.png、<OUT_DIR>/after.png（默认 delivery/decision-legs-20261219）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WEB = path.join(ROOT, 'src', 'main', 'resources', 'web');
const BASE_REF = process.env.BASE_REF || '49792a288c67b2fc0afbdd34b86b70f7b82e9b93';
const OUT_DIR = process.env.OUT_DIR || path.join(ROOT, 'delivery', 'decision-legs-20261219');

const CSS = ['base.css', 'stand-tokens.css', 'design-system.css', 'chat.css', 'llmFailureCard.css'];
const page = (modulePath) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${CSS.map((c) => `<link rel="stylesheet" href="/css/${c}">`).join('\n')}
</head><body style="background:#f4f5f7;margin:0;padding:24px">
<div id="chat" style="width:640px;display:flex;flex-direction:column;gap:12px"></div>
<script type="module">
import * as F from '${modulePath}';
window.__deps = {
  saveModel: async (role, ref) => { window.__lastSwitch = [role, ref]; },
  modelRefs: () => ['UTSC/glm-5.3-flash', 'Irical/DeepSeek-V4.1-Flash-1017'],
  retryLeg: () => { window.__lastAction = 'retry'; },
  ackLeg: () => { window.__lastAction = 'ack'; },
  onDismiss: () => {},
};
window.mount = (msg) => {
  const c = F.renderLlmFailureCard(msg, window.__deps);
  document.getElementById('chat').appendChild(c);
  return c.dataset.cardKey;
};
window.__ready = true;
</script></body></html>`;

// 与后端 LlmFailureCard.decisionFrame（model_failure）同形的最小帧。
const MSG = {
  type: 'llmFailure',
  sessionId: 'sess-demo',
  layer: 'decision',
  decisionLeg: 'kill_gate',
  decisionLegLabel: '卡死判定',
  modelRef: 'UTSC/glm-5.3-flash',
  noAttempt: false,
  agents: ['卡死判定'],
  summary: '模型回文不可用：空回文（empty reply）——判定腿未返回可解析判定，已转人工处理',
  failureClass: 'llm-transient',
  windowDesc: '',
  waitable: true,
  switchable: true,
  retryable: true,
  ackable: true,
  roundKey: 'seg:sess-demo:task-42',
  reasonKind: 'model_failure',
  reasonLabel: '模型调用失败',
  elapsedMs: 5120,
  occurrences: 3,
  contextKey: 'seg:sess-demo:task-42',
};

const MIME = { '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') {
    const mode = url.searchParams.get('mode') === 'before' ? 'before' : 'after';
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(page(mode === 'before' ? '/js/llmFailureCard.before.js' : '/js/llmFailureCard.js'));
  }
  if (url.pathname === '/js/llmFailureCard.before.js') {
    const src = execFileSync('git', ['show', `${BASE_REF}:src/main/resources/web/js/llmFailureCard.js`], { cwd: ROOT });
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end(src);
  }
  const file = path.join(WEB, path.normalize(url.pathname).replace(/^([/\\])+/, ''));
  if (!file.startsWith(WEB) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const fails = [];
const ok = (cond, msg) => { if (cond) console.log('  ✔ ' + msg); else { console.log('  ✘ ' + msg); fails.push(msg); } };

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
fs.mkdirSync(OUT_DIR, { recursive: true });
const { mod } = loadPlaywright();
const pw = mod.playwright || mod;
const browser = process.env.CHROMIUM_EXEC
  ? await pw.chromium.launch({ executablePath: process.env.CHROMIUM_EXEC, headless: true })
  : (await launchBrowser(pw)).browser;
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 1 });
  const shot = async (mode, file) => {
    const p = await ctx.newPage();
    await p.goto(`${base}/?mode=${mode}`);
    await p.waitForFunction(() => window.__ready === true);
    const key = await p.evaluate((m) => window.mount(m), MSG);
    await p.locator(`.llm-failure-card[data-card-key="${key}"]`).waitFor();
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(OUT_DIR, file) });
    return p;
  };

  console.log('[before] 基线 49792a288 渲染同一判定腿失败帧');
  const pb = await shot('before', 'before.png');
  const bKey = await pb.evaluate((m) => document.querySelector('.llm-failure-card')?.dataset.cardKey, MSG);
  ok(bKey === 'root|UTSC/glm-5.3-flash', `基线聚合键按旧规则回落「主代理」（实际 ${bKey}）`);
  ok((await pb.locator('.llm-failure-retry').count()) === 0, '基线无「重试」动作');
  ok((await pb.locator('.llm-failure-ack').count()) === 0, '基线无「人工处理后继续」动作');
  ok((await pb.locator('.llm-failure-decision-info').count()) === 0, '基线无判定腿信息行');
  await pb.close();

  console.log('[after] 本分支渲染同一判定腿失败帧');
  const pa = await shot('after', 'after.png');
  const aKey = await pa.evaluate((m) => document.querySelector('.llm-failure-card')?.dataset.cardKey, MSG);
  ok(aKey === 'decision|kill_gate', `判定腿聚合键按腿（实际 ${aKey}）`);
  const info = await pa.locator('.llm-failure-decision-info').textContent();
  ok(info.includes('判定腿：卡死判定') && info.includes('UTSC/glm-5.3-flash') && info.includes('5120ms') && info.includes('已合并 3 次'), `信息行完整（${info}）`);
  ok((await pa.locator('.llm-failure-card .option-q').textContent()).includes('卡死判定：模型调用失败'), '标题写明判定腿与失败原因');
  ok(await pa.locator('.llm-failure-retry').isVisible(), '有「重试」动作');
  ok(await pa.locator('.llm-failure-ack').isVisible(), '有「人工处理后继续」动作');
  ok(await pa.locator('.llm-failure-pick').isVisible(), '有模型下拉（换模型）');
  await pa.locator('.llm-failure-retry').click();
  ok((await pa.evaluate(() => window.__lastAction)) === 'retry', '点重试 → deps.retryLeg');
  await pa.locator('.llm-failure-ack').click();
  ok((await pa.evaluate(() => window.__lastAction)) === 'ack', '点人工处理后继续 → deps.ackLeg');
  await pa.close();
} catch (e) {
  fails.push(String(e && e.stack || e));
  console.log('  ✘ 异常：' + (e && e.message));
} finally {
  await browser.close();
  server.close();
}
if (fails.length) { console.log(`FAIL ${fails.length}`); process.exit(1); }
console.log('PASS decision-leg-failure-card-shots -> ' + OUT_DIR);
