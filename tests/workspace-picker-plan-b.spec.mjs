// workspace-picker-plan-b.spec.mjs — 「选择工作区面板按规范重塑」方案 B 定向验证。
//
// 台账 #4651（作者 2026-12-20 11:46 裁定「做，派单实施」）。方案 B =
//   ① 「新建文件夹」从底栏文字钮升格为左下纯图标 FAB（浮现按钮，.g2-fab 玻璃
//      圆钮材质 + folder-plus 单色线性图标，悬浮在列表左下角上方；Absent-not-
//      hidden：远端只读腿 / 文件选择腿不挂 DOM）；
//   ② 「选中此目录」= 右下宝石蓝主钮（.ui-btn-primary，rgb(var(--sapphire)) 实底
//      + 白字，ui-kit-spec §1.2：禁白底黑字 / 绿主钮 / 私写渐变投影）；
//   ③ 修溢出与 safe-area：手机档底栏 sticky 悬浮 + env(safe-area-inset-bottom)
//      安全区（原 .wsp-actions 选择器指向不存在节点 = safe-area 从未生效），
//      双端零横向溢出；列表滚动末距让位 FAB（panel-spec §3.3）。
//
// 验证方式：静态服务（随机高位端口，never the 8080 host）驱动真实渲染模块
// （workspacePicker.js / ws.js / uiKit.js，无 stub 无打包），入站帧走
// `_dispatchFrameForTest` 真实派发链，出站帧经 state.ws stub 捕获。
// 设计标准锚点：design-language/references/frontend/ui-kit-spec.md §1.2/§1.3、
// panel-spec.md §3.2/§3.3、scripts/check-fab-unify.mjs（z-index ≥ 10 / .g2-fab 挂靠）。
//
// Run: npx playwright test tests/workspace-picker-plan-b.spec.mjs
// 截图证据：env WSP_PLANB_EVIDENCE_DIR（缺省 .nebflow/evidence/workspace-picker-plan-b）。

import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/workspace-picker-plan-b/harness.html';
const EVID = process.env.WSP_PLANB_EVIDENCE_DIR
  || path.join(REPO_ROOT, '.nebflow', 'evidence', 'workspace-picker-plan-b');

let port;
const servers = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function startStaticServer(dir) {
  return spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', dir], {
    stdio: 'ignore',
  });
}

async function waitUntilUp(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`static server never came up at ${url}`);
}

test.beforeAll(async () => {
  mkdirSync(EVID, { recursive: true });
  port = await freePort();
  servers.push(startStaticServer(REPO_ROOT));
  await waitUntilUp(`http://127.0.0.1:${port}${HARNESS_PATH}`);
});

test.afterAll(async () => {
  for (const s of servers) s.kill('SIGTERM');
  servers.length = 0;
});

function harnessUrl(opts = {}) {
  const q = new URLSearchParams();
  if (opts.theme) q.set('theme', opts.theme);
  if (opts.mobile) q.set('mobile', '1');
  const qs = q.toString();
  return `http://127.0.0.1:${port}${HARNESS_PATH}${qs ? '?' + qs : ''}`;
}

async function openPanel(page, opts = {}) {
  await page.goto(harnessUrl(opts), { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate((o) => window.__openPicker(o), opts.picker || {});
  const overlay = page.locator('.wsp-overlay');
  await expect(overlay).toBeVisible();
  return overlay;
}

/** 回一帧 wsBrowseList（真实派发链）。 */
async function respondList(page, pathVal, entries, extra = {}) {
  await page.evaluate(({ m }) => window.__respond(m), {
    m: { type: 'wsBrowseList', path: pathVal, home: '/Users/e2e', entries, ...extra },
  });
}

// ============================================================
// 桌面档 1440×900 — 方案 B ①②（FAB + 宝石蓝主钮）
// ============================================================

test.describe('workspace picker plan B · desktop 1440x900', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('T1 桌面：mkdir=左下纯图标 FAB（浮现列表左下角）、pick=宝石蓝主钮右下', async ({ page }) => {
    const overlay = await openPanel(page, { theme: 'light' });
    const panel = overlay.locator('.wsp-panel');
    await respondList(page, '/Users/e2e', ['alpha-proj', 'beta-lab']);
    await expect(panel.locator('.wsp-row.wsp-dir', { hasText: 'alpha-proj' })).toBeVisible();

    // ① FAB 存在、纯图标（无可见文字）、挂 .g2-fab 基准类 + folder-plus 线性图标
    const fab = panel.locator('.wsp-mkdir-fab');
    await expect(fab).toBeVisible();
    await expect(fab).toHaveClass(/g2-fab/);
    await expect(fab).toHaveClass(/nf-glass/); // 玻璃材质单源（glass.css 共享块）
    await expect(fab).toHaveClass(/wsp-mkdir/); // 既有寻址钩子保留（测试/禁用逻辑）
    const fabText = (await fab.textContent() || '').trim();
    expect(fabText, 'FAB 必须纯图标（无可见文字）').toBe('');
    await expect(fab.locator('svg.lucide-folder-plus')).toHaveCount(1);
    await expect(fab).toHaveAttribute('aria-label', '新建文件夹');
    await expect(fab).toHaveAttribute('title', '新建文件夹');
    // 材质 = .nf-glass 共享块（毛玻璃底 + 细边，非透明裸图标）
    const fabMat = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.wsp-mkdir-fab'));
      return { bg: cs.backgroundColor, border: cs.borderStyle, shadow: cs.boxShadow };
    });
    expect(fabMat.bg).not.toBe('rgba(0, 0, 0, 0)');
    expect(fabMat.border).toBe('solid');
    expect(fabMat.shadow).not.toBe('none');

    // FAB 几何：绝对定位、浮在列表左下角、z-index ≥ 10（check-fab-unify 防压盖）
    const geo = await page.evaluate(() => {
      const fab = document.querySelector('.wsp-mkdir-fab');
      const list = document.querySelector('.wsp-list');
      const cs = getComputedStyle(fab);
      const fb = fab.getBoundingClientRect();
      const lb = list.getBoundingClientRect();
      return {
        position: cs.position, zIndex: parseInt(cs.zIndex, 10),
        fabLeft: fb.left, fabBottom: fb.bottom, fabW: fb.width, fabH: fb.height,
        listLeft: lb.left, listBottom: lb.bottom, listW: lb.width,
      };
    });
    expect(geo.position).toBe('absolute');
    expect(geo.zIndex).toBeGreaterThanOrEqual(10);
    expect(geo.fabW).toBeGreaterThan(30); // 圆钮 40 档（.g2-fab --fab-size）
    expect(Math.abs(geo.fabW - geo.fabH), 'FAB 正方形圆钮').toBeLessThan(1);
    expect(geo.fabLeft).toBeGreaterThanOrEqual(geo.listLeft);
    expect(geo.fabLeft).toBeLessThan(geo.listLeft + geo.listW / 2); // 左半区
    expect(geo.fabBottom).toBeLessThanOrEqual(geo.listBottom + 1); // 底角（浮动其上）
    expect(geo.fabBottom).toBeGreaterThan(geo.listBottom - geo.fabH - 40); // 贴列表底缘

    // ② 主钮：ui-kit 宝石蓝主钮类 + 实底 sapphire + 白字；位于底栏右侧
    const pick = panel.locator('.wsp-pick');
    await expect(pick).toHaveClass(/ui-btn/);
    await expect(pick).toHaveClass(/ui-btn-primary/);
    await expect(pick).toHaveText('选中此目录');
    const pickGeo = await page.evaluate(() => {
      const el = document.querySelector('.wsp-pick');
      const cs = getComputedStyle(el);
      const foot = document.querySelector('.wsp-foot').getBoundingClientRect();
      const b = el.getBoundingClientRect();
      return { bg: cs.backgroundColor, color: cs.color, border: cs.borderStyle,
        btnRight: b.right, footRight: foot.right };
    });
    // --sapphire 亮档通道 = rgb(91,127,191)（sapphire.css 既有值）
    expect(pickGeo.bg).toBe('rgb(91, 127, 191)');
    expect(pickGeo.color).toBe('rgb(255, 255, 255)');
    expect(pickGeo.border).toBe('none'); // ui-kit：主钮禁描边
    expect(Math.abs(pickGeo.btnRight - pickGeo.footRight)).toBeLessThan(2); // 右下

    // 底栏不再有「+ 新建文件夹」文字钮（FAB 接管）
    await expect(panel.locator('.wsp-foot .wsp-mkdir')).toHaveCount(0);

    await page.screenshot({ path: path.join(EVID, 'shot-desktop-light.png') });
  });

  // T2 — FAB 即 mkdir 入口：点 FAB → 行内新建 → 创建并进入（老 T2 流程走 FAB）
  test('T2 FAB 触发行内新建文件夹 → wsBrowse.mkdir → 自动进入', async ({ page }) => {
    const overlay = await openPanel(page);
    const panel = overlay.locator('.wsp-panel');
    await respondList(page, '/Users/e2e', ['fixture-root']);
    await panel.locator('.wsp-row.wsp-dir', { hasText: 'fixture-root' }).click();
    await respondList(page, '/Users/e2e/fixture-root', ['ws-a']);

    await panel.locator('.wsp-mkdir-fab').click();
    const mkdirRow = panel.locator('.wsp-mkdir-row');
    await expect(mkdirRow).toBeVisible();
    await mkdirRow.locator('.wsp-mkdir-input').fill('ws-new');
    await mkdirRow.locator('.wsp-mkdir-ok').click();
    await expect.poll(() => page.evaluate(() => window.__captured.some((m) => m.type === 'wsBrowse.mkdir' && m.name === 'ws-new'))).toBe(true);
    await page.evaluate(() => window.__respond({ type: 'wsBrowseMkdir', ok: true, path: '/Users/e2e/fixture-root/ws-new' }));
    await expect.poll(() => page.evaluate(() => window.__captured.some((m) => m.type === 'wsBrowse.list' && m.path === '/Users/e2e/fixture-root/ws-new'))).toBe(true);
  });

  // T3 — Absent-not-hidden：远端只读腿 FAB 不挂 DOM；脚注在底栏左座位
  test('T3 远端只读：FAB 不挂 DOM（非 hidden）、只读脚注在底栏', async ({ page }) => {
    const overlay = await openPanel(page, { picker: { device: 'dev-r1', deviceName: '远端机' } });
    const panel = overlay.locator('.wsp-panel');
    await respondList(page, '/', ['docs'], { resolvedPath: '/home/remote' });
    await expect(panel.locator('.wsp-row.wsp-dir', { hasText: 'docs' })).toBeVisible();
    await expect(panel.locator('.wsp-mkdir-fab')).toHaveCount(0); // 不挂 DOM（非 hidden）
    await expect(panel.locator('.wsp-foot .pick-note')).toBeVisible();
  });

  // T4 — 文件选择腿：FAB 不挂 DOM；主钮 = 选择此文件（未选禁用）
  test('T4 文件模式：FAB 不挂 DOM、主钮禁用至选中', async ({ page }) => {
    const overlay = await openPanel(page, { picker: { mode: 'file' } });
    const panel = overlay.locator('.wsp-panel');
    await expect(panel.locator('.wsp-mkdir-fab')).toHaveCount(0);
    const pick = panel.locator('.wsp-pick');
    await expect(pick).toBeDisabled();
    await respondList(page, '/Users/e2e', [], { files: ['note.md'] });
    await panel.locator('.wsp-row.wsp-file', { hasText: 'note.md' }).click();
    await expect(pick).toBeEnabled();
  });

  // T6a — 桌面亮/暗截图
  test('T6a 截图证据：桌面 亮/暗', async ({ page }) => {
    for (const theme of ['light', 'dark']) {
      const overlay = await openPanel(page, { theme });
      const panel = overlay.locator('.wsp-panel');
      await respondList(page, '/Users/e2e', ['alpha-proj', 'beta-lab', 'Documents']);
      await expect(panel.locator('.wsp-row.wsp-dir').first()).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(EVID, `shot-desktop-${theme}.png`) });
      await page.evaluate(() => document.querySelector('.wsp-overlay')?.remove());
    }
  });
});

// ============================================================
// 手机档 390×844（body.mobile-layer 铺满面）— 方案 B ③（溢出 / safe-area）
// ============================================================

test.describe('workspace picker plan B · mobile 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  // T5 — 手机档：零横向溢出 + sticky 底栏 + safe-area + FAB 悬在底栏上方
  // 长列表（滚动态）与短目录（满屏态）双形态都验。
  test('T5 手机档：零横向溢出、sticky 底栏 safe-area、FAB 悬在底栏上方', async ({ page }) => {
    for (const shape of ['long', 'short']) {
      const overlay = await openPanel(page, { theme: 'dark', mobile: '1' });
      const panel = overlay.locator('.wsp-panel');
      await respondList(page, '/Users/e2e', shape === 'long'
        ? Array.from({ length: 30 }, (_, i) => `dir-${String(i).padStart(2, '0')}`)
        : ['alpha-proj', 'beta-lab']);
      await expect(panel.locator('.wsp-row.wsp-dir').first()).toBeVisible();
      await page.waitForTimeout(200);

      const m = await page.evaluate(() => {
        const doc = document.documentElement;
        const panel = document.querySelector('.wsp-panel');
        const foot = document.querySelector('.wsp-foot');
        const fab = document.querySelector('.wsp-mkdir-fab');
        const fcs = getComputedStyle(foot);
        return {
          docOverflow: doc.scrollWidth - doc.clientWidth,
          panelOverflow: panel.scrollWidth - panel.clientWidth,
          footPosition: fcs.position,
          footPadBottom: fcs.paddingBottom,
          footRect: foot.getBoundingClientRect().toJSON(),
          fabRect: fab.getBoundingClientRect().toJSON(),
          viewportH: innerHeight,
        };
      });
      expect(m.docOverflow, '文档零横向溢出').toBeLessThanOrEqual(0);
      expect(m.panelOverflow, '面板零横向溢出').toBeLessThanOrEqual(0);
      expect(m.footPosition).toBe('sticky');
      // safe-area 生效：padding-bottom ≥ 基础 12px（env(safe-area-inset-bottom) 模拟 = 0）
      expect(parseFloat(m.footPadBottom)).toBeGreaterThanOrEqual(12);
      // 底栏贴视口底（满屏 Sheet；短目录态经列表撑满同样贴底）
      expect(m.footRect.bottom, `${shape} 态底栏贴底`).toBeGreaterThanOrEqual(m.viewportH - 2);
      // FAB 悬在底栏上缘之上（不压底栏按钮）
      expect(m.fabRect.bottom, `${shape} 态 FAB 不压底栏`).toBeLessThanOrEqual(m.footRect.top + 2);
      if (shape === 'long') {
        await page.screenshot({ path: path.join(EVID, 'shot-mobile-dark.png') });
      }
      await page.evaluate(() => document.querySelector('.wsp-overlay')?.remove());
    }
  });

  // T6b — 手机亮/暗截图
  test('T6b 截图证据：手机 亮/暗', async ({ page }) => {
    for (const theme of ['light', 'dark']) {
      const overlay = await openPanel(page, { theme, mobile: '1' });
      const panel = overlay.locator('.wsp-panel');
      await respondList(page, '/Users/e2e', ['alpha-proj', 'beta-lab', 'Documents']);
      await expect(panel.locator('.wsp-row.wsp-dir').first()).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(EVID, `shot-mobile-${theme}.png`) });
      await page.evaluate(() => document.querySelector('.wsp-overlay')?.remove());
    }
  });
});
