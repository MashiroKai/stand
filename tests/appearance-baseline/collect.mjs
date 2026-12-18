import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadPlaywright, launchBrowser, createSession, settle } from '../../scripts/lib/visual-harness.mjs';

const [panelPath, output, lightShot, darkShot] = process.argv.slice(2);
if (!darkShot) throw new Error('用法: collect.mjs <面板.json> <基线.json> <亮图> <暗图>');
const panel = JSON.parse(readFileSync(panelPath, 'utf8'));
// Deterministic HTML document fixture for the canvas-floating baseline panel.
const HTML_FIXTURE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,sans-serif;background:var(--color-bg,#f7f9fc);color:var(--color-text,#161b22)}
.wrap{padding:0 18px}
h1{font-size:24px;margin:14px 0 4px}
.sub{color:var(--color-text-muted,#5b6472);font-size:13px;margin-bottom:14px}
li{padding:15px 12px;margin-bottom:6px;border-radius:10px;font-size:20px;line-height:1.4;list-style:none}
.foot{padding:18px 12px 30px;font-size:14px;color:var(--color-text-muted,#5b6472)}
</style></head><body><div class="wrap"><h1>CLYC USB 示例工程</h1><p class="sub">clyc-usb-example · readme.html</p><ol>${Array.from({ length: 24 }, (_, i) => `<li>章节 ${i + 1} — 滚动验证内容</li>`).join('')}</ol><div class="foot">END OF DOCUMENT</div></div></body></html>`;
if (!Array.isArray(panel.openSteps) || !panel.openSteps.length) throw new Error(`${panel.panel}: 缺少 openSteps，无法到达面板`);
const { mod } = loadPlaywright();
const { browser, version } = await launchBrowser(mod);
try {
  const variants = {};
  for (const [theme, screenshot] of [['light', lightShot], ['dark', darkShot]]) {
    const { width, height } = panel.viewportGroups[0];
    const session = await createSession(browser, { width, height, colorScheme: theme, clock: 1793940000000, apiStubs: { '/api/nf-authcheck': { status: 204 }, '/api/plugins': { body: { plugins: [], rejected: [] } }, '/api/neblink/status': { body: { loggedIn: true, device: { name: 'fixture' }, peers: [] } } } });
    try {
      if (panel.fixtures?.includes('friends')) await session.page.addInitScript(() => {
        localStorage.setItem('fm_api_mock', '1');
        localStorage.setItem('fm_api_mock_seed', JSON.stringify({ self: { userId: 'me', neblinkId: 'me@example.com', name: 'Me', avatarUrl: '' }, users: [], friends: Array.from({ length: 30 }, (_, i) => ({ userId: `u-${i}`, neblinkId: `friend-${i}`, name: `联系人${i}`, avatarUrl: '', since: Date.now() - 86400000 })), incoming: [], outgoing: [], conversations: [], messages: {} }));
      });
      await session.boot({ config: { llm: { providers: {} }, features: { friends: true } } });
      const page = session.page;
      if (panel.openSteps.some((s) => s.action === 'htmlFixture')) {
        await page.route('**/api/nf-file**', (route) => {
          const u = decodeURIComponent(route.request().url());
          if (u.includes('.md')) return route.fulfill({ status: 200, contentType: 'text/markdown; charset=utf-8', body: '# 测试文档\n\n正文段落。\n' });
          return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML_FIXTURE });
        });
      }
      for (const step of panel.openSteps) {
        try {
          if (step.action === 'click') await page.locator(step.selector).first().click({ timeout: 5000 });
          else if (step.action === 'wait') await page.locator(step.selector).first().waitFor({ state: 'visible', timeout: 5000 });
          else if (step.action === 'fill') await page.locator(step.selector).first().fill(step.value, { timeout: 5000 });
          else if (step.action === 'agentsFixture') await page.evaluate(async () => {
            const state = (await import('/js/state.js')).default;
            state.sessionBgAgents['visual-root'] = { 'delegate-fixture-1': { name: 'delegate-fixture-1', kind: 'Delegate', sessionId: 'delegate-fixture-1', status: 'Processing', startedAt: Date.now() - 120000, parentSessionId: 'visual-root', task: '测试任务' } };
            state.updateBgAgentIndicator();
          });
          else if (step.action === 'pushMobilePage') await page.evaluate(async (p) => {
            (await import('/js/mobile/navController.js')).pushPage(p);
          }, step.page);
          else if (step.action === 'canvasFixture') await page.evaluate(async () => { (await import('/js/canvas.js')).openTab('doc-1', '测试文档', { type: 'generic' }); });
          else if (step.action === 'htmlFixture') await page.evaluate((item) => {
            window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: { ...item, pinned: true } }));
          }, {
            id: 'file:/tmp/appearance-html.html',
            title: 'readme.html',
            itemType: 'html',
            content: HTML_FIXTURE,
            absPath: '/tmp/appearance-html.html',
          });
          else throw new Error(`未知操作 ${step.action}`);
        } catch (error) { throw new Error(`${panel.panel} ${theme} openStep ${JSON.stringify(step)}: ${error.message}`); }
      }
      await settle(page, 300);
      if (process.env.APPEARANCE_INVENTORY && theme === 'light') {
        const nodes = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(el => {
          const r = el.getBoundingClientRect(), s = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && s.visibility === 'visible' && s.display !== 'none';
        }).map(el => ({ tag: el.tagName.toLowerCase(), id: el.id, class: typeof el.className === 'string' ? el.className : '', text: (el.textContent || '').trim().slice(0, 50) })));
        writeFileSync(`${process.env.APPEARANCE_INVENTORY}/${panel.panel}.json`, JSON.stringify(nodes, null, 2));
      }
      const elements = {};
      for (const item of panel.elements) {
        const loc = page.locator(item.selector).first();
        try { await loc.waitFor({ state: 'visible', timeout: 5000 }); }
        catch (error) { throw new Error(`${panel.panel} ${theme} 元素 ${item.id} (${item.selector}) 不可见: ${error.message}`); }
        elements[item.id] = await loc.evaluate((el, spec) => {
          const style = getComputedStyle(el), styles = {};
          for (const key of spec.properties) styles[key] = style[key];
          const r = el.getBoundingClientRect();
          return { selector: spec.selector, styles, ...(spec.box ? { box: { x: r.x, y: r.y, width: r.width, height: r.height } } : {}) };
        }, item);
      }
      await page.screenshot({ path: screenshot, animations: 'disabled', caret: 'hide', scale: 'css' });
      variants[theme] = { viewport: { width, height, dpr: 1 }, elements };
      if (session.errors.length) throw new Error(`页面错误: ${session.errors.join('; ')}`);
    } finally { await session.close(); }
  }
  const baseline = { approved: false, approvedBy: null, approvedAt: null, sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), panel: panel.panel, viewportNA: panel.viewportNA, browser: version, variants };
  writeFileSync(output, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`${panel.panel}: 两档采集成功`);
} finally { await browser.close(); }
