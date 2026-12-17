// explorer-ab-batch.spec.mjs — 文件浏览器批 A+B 验收（#4662，2026-12-12）。
//
// 载体：真 index.html + 真前端模块（js/explorer.js、keyRules.js、locales），
// 服务端以 page.route（/api/* → {}）+ routeWebSocket（listDir / writeFile /
// copyPaths / movePath / renamePath 应答与帧记录）替代。与
// tests/explorer-listdir-timeout.spec.mjs 同一种舱（不碰生产 :6138）。
//
// 钉死的行为（作者拍板 2026-12-12）：
//   ① 单选菜单：引用 / 改名 F2 / 剪切 Ctrl+X / 复制 Ctrl+C / 粘贴 Ctrl+V（空剪贴板
//      置灰 + 原因） / 揭示 / 复制路径 / 复制相对路径 /（目录）添加文件到此处 /
//      新建文件 / 新建文件夹 / 删除 Delete；右列键位由 keyRules 单源生成。
//   ② 多选菜单：引用 N 项 / 剪切 / 复制（剪切在前）/ 复制路径 N / 复制相对路径 N /
//      删除 N 个所选项。
//   ③ F2 原地改名：行内输入框、扩展名不进选中区、Enter 发 renamePath。
//   ④ 剪切 → 行 .is-cut；粘贴 → movePath（剪切腿）/ copyPaths（复制腿）。
//   ⑤ 冲突框文案不变：title=替换、msg=目标位置已存在同名项「X」。是否替换？、
//      三钮 取消 / 保留两者 / 替换。
//   ⑥ 超限（>20MB）：.wsp-err 错误条逐条点名，零写入。
//   ⑦ 远端根只读：三枚写操作钮置灰 + 原因 tooltip；右键写操作同样置灰 + 原因。
//
// 运行：npx playwright test tests/explorer-ab-batch.spec.mjs
// 实拍：SHOTS_DIR=<dir> npx playwright test tests/explorer-ab-batch.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..', 'src', 'main', 'resources', 'web');
const SHOTS = process.env.SHOTS_DIR || resolve(HERE, '..', '.stand', 'tmp', 'explorer-ab-mockup', 'evidence');
mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const SID = 'exp-ab-session';

// 假根目录：两个目录 + 三个文件（够覆盖单选/多选/粘贴落点/冲突）。
const TREE = {
  '': [
    { name: 'src', type: 'dir', size: 0, broken: false },
    { name: 'docs', type: 'dir', size: 0, broken: false },
    { name: 'README.md', type: 'file', size: 120, broken: false },
    { name: 'a.txt', type: 'file', size: 3, broken: false },
    { name: 'b.txt', type: 'file', size: 3, broken: false },
  ],
  src: [
    { name: 'main.ts', type: 'file', size: 10, broken: false },
    { name: 'util.ts', type: 'file', size: 10, broken: false },
  ],
  docs: [{ name: 'guide.md', type: 'file', size: 10, broken: false }],
};

/** 大厅：真页面 + 假 WS。返回 Node 侧可读的帧记录（sent）与应答开关（ctl）。 */
async function bootApp(page, { remoteDevice = null } = {}) {
  const ctl = { copiedReply: null };
  /** @type {any[]} */
  const sent = [];
  /** @type {any[]} */
  const revealPosts = [];

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
  });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      // 揭示能力：本机支持（菜单项不降级），探测恒 ok。
      if (p === '/api/reveal-path') {
        if (route.request().method() === 'POST') {
          try { revealPosts.push(JSON.parse(route.request().postData() || '{}')); }
          catch { revealPosts.push({}); }
        }
        const body = JSON.stringify({ supported: true, platform: 'windows', target: 'explorer', ok: true });
        return route.fulfill({ status: 200, contentType: 'application/json', body });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({
        status: 200,
        contentType: MIME[extname(file)] || 'application/octet-stream',
        body: readFileSync(file),
      });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{}', configured: true, onboarding: 'done',
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }],
      folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      sent.push(msg);
      const entriesFor = (p) => TREE[p] || [];
      switch (msg.type) {
        case 'getConfig': sendConfig(); break;
        case 'getSessions': case 'listSessions': sendSessions(); break;
        case 'getHistory':
          ws.send(JSON.stringify({
            type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0,
          }));
          break;
        case 'listDir':
          ws.send(JSON.stringify({
            type: 'dirListing', path: msg.path, resolvedPath: `/w/demo${msg.path ? `/${msg.path}` : ''}`,
            entries: entriesFor(msg.path),
          }));
          break;
        case 'writeFile':
          // 外部导入的逐叶写盘回执（路径键关联）。
          ws.send(JSON.stringify({ type: 'fileSaved', path: msg.path }));
          break;
        case 'copyPaths': {
          const reply = ctl.copiedReply;
          if (!reply) break;
          ws.send(JSON.stringify({
            type: 'pathsCopied',
            copied: reply.copied || [],
            failed: reply.failed || [],
          }));
          break;
        }
        case 'renamePath':
          ws.send(JSON.stringify({
            type: 'pathMoved', op: 'rename', oldPath: msg.path, newPath: 'renamed',
          }));
          break;
        // readFile / watch* / delete / create：本 spec 不涉，静默忽略。
        default: break;
      }
    });
  });

  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (sid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === sid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });

  // 根目录树落定。
  await expect(page.locator('#explorer-tree .explorer-item[data-path="README.md"]')).toBeVisible({ timeout: 8000 });

  if (remoteDevice) {
    await page.evaluate(async (dev) => {
      const m = await import('/js/explorer.js');
      m.openExplorerAt('/w/remote', dev);
    }, remoteDevice);
    await expect(page.locator('#explorer-add-file-btn')).toBeDisabled({ timeout: 8000 });
  }

  // toast 抓取（保留真 toast 渲染，供实拍用）。
  await page.evaluate(() => {
    /** @type {any} */ (window).__toastLog = [];
    const orig = (/** @type {any} */ (window)).__showToast;
    (/** @type {any} */ (window)).__showToast = (message, tone) => {
      (/** @type {any} */ (window)).__toastLog.push({ message, tone });
      if (typeof orig === 'function') orig(message, tone);
    };
  });

  return { sent, ctl, revealPosts, toasts: () => page.evaluate(() => /** @type {any} */ (window).__toastLog) };
}

/** 菜单条目文案（不含 .ctm-reason 原因副行）与右列键位。 */
async function menuShape(page) {
  return page.evaluate(() => {
    const menu = document.querySelector('.explorer-context-menu');
    if (!menu) return null;
    const items = [...menu.querySelectorAll('button[data-action]')].map((b) => {
      const label = b.querySelector('.fm-menu-label');
      const reason = b.querySelector('.ctm-reason');
      const meta = b.querySelector('.fm-menu-meta');
      const text = label ? label.textContent : b.textContent;
      return {
        action: /** @type {HTMLElement} */ (b).dataset.action,
        label: reason ? text.replace(reason.textContent, '').trim() : String(text).trim(),
        reason: reason ? reason.textContent : '',
        key: meta ? meta.textContent : '',
        disabled: /** @type {HTMLButtonElement} */ (b).disabled,
      };
    });
    return {
      items,
      separators: menu.querySelectorAll('hr').length,
      rows: menu.querySelectorAll('.fm-menu-row').length,
    };
  });
}

const row = (page, path) => page.locator(`#explorer-tree .explorer-item[data-path="${path}"]`);

/** 选中（Ctrl+click = 只选不开）。 */
async function selectRow(page, path) {
  await row(page, path).click({ modifiers: ['Control'] });
}

test.describe('文件浏览器批 A+B', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('① 单选菜单：分组顺序 + 右列键位 + 空剪贴板原因', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await bootApp(page);

    await row(page, 'README.md').click({ button: 'right' });
    await expect(page.locator('.explorer-context-menu')).toBeVisible();
    const shape = await menuShape(page);
    expect(shape).not.toBeNull();

    expect(shape.items.map((i) => i.action)).toEqual([
      'reference', 'rename', 'cut', 'copy', 'paste',
      'reveal', 'copy-path', 'copy-rel-path',
      'new-file', 'new-folder', 'delete',
    ]);
    const byAction = Object.fromEntries(shape.items.map((i) => [i.action, i]));
    expect(byAction.rename.label).toBe('重命名');
    expect(byAction.rename.key).toBe('F2');
    expect(byAction.cut.key).toBe('Ctrl+X');
    expect(byAction.copy.key).toBe('Ctrl+C');
    expect(byAction.paste.key).toBe('Ctrl+V');
    expect(byAction.delete.key).toBe('Delete');
    // 剪贴板为空 ⇒ 粘贴可见但禁用，原因写在副行（不静默）。
    expect(byAction.paste.disabled).toBe(true);
    expect(byAction.paste.reason).toBe('剪贴板为空');
    // 富条目：每一条都走 .fm-menu-row（作者令：复用同一套）。
    expect(shape.rows).toBe(shape.items.length);
    expect(shape.separators).toBeGreaterThanOrEqual(3);

    await page.screenshot({ path: join(SHOTS, 'a01-menu-single-light.png') });
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('② 多选菜单：引用 N 项 / 剪切在复制前 / 删除 N 个所选项', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await bootApp(page);

    await selectRow(page, 'a.txt');
    await selectRow(page, 'b.txt');
    await expect(page.locator('#explorer-tree .explorer-item.selected')).toHaveCount(2);

    await row(page, 'a.txt').click({ button: 'right' });
    const shape = await menuShape(page);
    expect(shape.items.map((i) => i.action)).toEqual([
      'reference', 'cut', 'copy', 'copy-path', 'copy-rel-path', 'delete-selected',
    ]);
    const byAction = Object.fromEntries(shape.items.map((i) => [i.action, i]));
    expect(byAction.reference.label).toBe('引用 2 项');
    expect(byAction['copy-path'].label).toBe('复制路径（2 项）');
    expect(byAction['copy-rel-path'].label).toBe('复制相对路径（2 项）');
    expect(byAction['delete-selected'].label).toBe('删除 2 个所选项');
    // 单一拽：剪切（Mod+X）排在复制（Mod+C）之前。
    const order = shape.items.map((i) => i.action);
    expect(order.indexOf('cut')).toBeLessThan(order.indexOf('copy'));

    await page.screenshot({ path: join(SHOTS, 'a02-menu-multi-light.png') });
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('③ F2 原地改名：行内输入框 + 扩展名不动 + renamePath 帧', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const { sent } = await bootApp(page);

    await selectRow(page, 'a.txt');
    await row(page, 'a.txt').focus();
    await page.keyboard.press('F2');

    const input = page.locator('#explorer-tree .explorer-name-input');
    await expect(input).toBeVisible();
    // 扩展名不进选中区（选中区 = 躯干 'a'）。
    expect(await input.inputValue()).toBe('a');
    expect(await input.evaluate((el) => {
      const i = /** @type {HTMLInputElement} */ (el);
      return [i.selectionStart, i.selectionEnd];
    })).toEqual([0, 1]);

    await page.screenshot({ path: join(SHOTS, 'a03-rename-inplace-light.png') });

    await input.fill('renamed');
    await input.press('Enter');
    await expect.poll(() => sent.filter((m) => m.type === 'renamePath').length).toBe(1);
    const frame = sent.find((m) => m.type === 'renamePath');
    expect(frame.path).toBe('a.txt');
    expect(frame.newName).toBe('renamed.txt'); // 扩展名自动接回
    await expect(page.locator('#explorer-tree .explorer-name-input')).toHaveCount(0);
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('④ 剪切 .is-cut → 粘贴发 movePath；复制 → 粘贴发 copyPaths', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const { sent, ctl, toasts } = await bootApp(page);

    // 剪切腿。
    await selectRow(page, 'a.txt');
    await row(page, 'a.txt').focus();
    await page.keyboard.press('Control+X');
    await expect(row(page, 'a.txt')).toHaveClass(/is-cut/);
    // 剪切态的可见口径就是「半透明」：钉住计算值，防止哪天被别族 opacity 覆盖。
    expect(await row(page, 'a.txt').evaluate((el) => getComputedStyle(el).opacity)).toBe('0.55');
    expect((await toasts()).some((x) => x.message === '已剪切 1 项')).toBe(true);

    await page.screenshot({ path: join(SHOTS, 'a04-cut-is-cut-light.png') });

    await row(page, 'docs').click(); // 目录行 = 展开 + currentDir 落点
    await row(page, 'docs').focus();
    await page.keyboard.press('Control+V');
    await expect.poll(() => sent.filter((m) => m.type === 'movePath').length).toBe(1);
    const mv = sent.find((m) => m.type === 'movePath');
    expect(mv.path).toBe('a.txt');
    expect(mv.targetDir).toBe('docs');

    // 复制腿。
    ctl.copiedReply = { copied: [{ oldPath: 'src/main.ts', newPath: 'docs/main copy.ts' }], failed: [] };
    await row(page, 'src').click(); // 展开（一次 = 展开；再点会收起 → 行不可见）
    const srcFile = row(page, 'src/main.ts');
    await expect(srcFile).toBeVisible({ timeout: 8000 });
    await srcFile.click({ modifiers: ['Control'] });
    // 展开 src 的那次点击把目录本身也选进了选中集（点选语义：无修饰键 = 单选 +
    // 收展）⇒ Ctrl 再点一次把它摘掉，保证本条粘贴的载荷是单文件。
    await row(page, 'src').click({ modifiers: ['Control'] });
    await srcFile.focus();
    await page.keyboard.press('Control+C');
    expect((await toasts()).some((x) => x.message === '已复制 1 项')).toBe(true);

    await row(page, 'docs').focus();
    await page.keyboard.press('Control+V');
    await expect.poll(() => sent.filter((m) => m.type === 'copyPaths').length).toBe(1);
    const cp = sent.find((m) => m.type === 'copyPaths');
    expect(cp.paths).toEqual(['src/main.ts']);
    expect(cp.targetDir).toBe('docs');
    // 服务端回执 → 成功文案带落点。
    await expect.poll(async () => (await toasts()).some((x) => x.tone === 'success'
      && x.message === '已粘贴 1 项到 docs/')).toBe(true);
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('⑤ 添加文件冲突框：文案与三钮保持现状（取消 / 保留两者 / 替换）', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const { sent } = await bootApp(page);

    await page.setInputFiles('#explorer-add-file-input', {
      name: 'README.md', mimeType: 'text/markdown', buffer: Buffer.from('# hi\n'),
    });

    const box = page.locator('#conflict-box');
    await expect(box).toBeVisible({ timeout: 8000 });
    await expect(page.locator('#conflict-title')).toHaveText('替换');
    await expect(page.locator('#conflict-msg')).toHaveText('目标位置已存在同名项「README.md」。是否替换？');
    await expect(page.locator('#conflict-cancel')).toHaveText('取消');
    await expect(page.locator('#conflict-keep-both')).toHaveText('保留两者');
    await expect(page.locator('#conflict-replace')).toHaveText('替换');

    await page.screenshot({ path: join(SHOTS, 'a05-import-conflict-light.png') });

    // 保留两者 ⇒ 自动改名写入（绝不覆盖）。
    await page.locator('#conflict-keep-both').click();
    await expect(box).toBeHidden();
    await expect.poll(() => sent.filter((m) => m.type === 'writeFile').length).toBe(1);
    expect(sent.find((m) => m.type === 'writeFile').path).toBe('README copy.md');
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('⑥ 超限：>20MB 错误条逐条点名，零写入', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const { sent } = await bootApp(page);

    await page.setInputFiles('#explorer-add-file-input', {
      name: 'big.bin', mimeType: 'application/octet-stream',
      buffer: Buffer.alloc(21 * 1024 * 1024, 1),
    });

    const band = page.locator('#explorer-import-error');
    await expect(band).toBeVisible({ timeout: 8000 });
    await expect(band).toContainText('big.bin：超过 20 MB 上限（21.0 MB），未添加。');
    await expect(page.locator('#conflict-box')).toBeHidden();
    expect(sent.filter((m) => m.type === 'writeFile')).toHaveLength(0);

    await page.screenshot({ path: join(SHOTS, 'a06-import-too-large-light.png') });
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('⑧ 冲突弹窗 API 不可用 ⇒ 兜底走「取消」（跳过该条、绝不静默覆盖）', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const { sent, toasts } = await bootApp(page);

    // 拆掉对话框 API（模拟 modal.js 未初始化 / 弹窗宿主缺失的降级现场）。
    await page.evaluate(() => { delete (/** @type {any} */ (window)).__showConflict; });

    // 一条同名（README.md 已存在）+ 一条新名（fresh.txt）：兜底是 cancel ⇒
    // 同名的这条被**跳过**（无 writeFile、无覆盖），其余项照常导入。
    await page.setInputFiles('#explorer-add-file-input', [
      { name: 'README.md', mimeType: 'text/markdown', buffer: Buffer.from('# dropped\n') },
      { name: 'fresh.txt', mimeType: 'text/plain', buffer: Buffer.from('new\n') },
    ]);

    await expect.poll(() => sent.filter((m) => m.type === 'writeFile').length).toBe(1);
    const writes = sent.filter((m) => m.type === 'writeFile').map((m) => m.path);
    expect(writes).toEqual(['fresh.txt']); // 同名项未被写入 = 未被覆盖
    await expect(page.locator('#conflict-box')).toBeHidden();
    await expect.poll(async () => (await toasts()).some((x) => x.message === '已导入 1 项')).toBe(true);
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('⑦ 远端根只读：写操作钮与右键写项一律置灰 + 原因', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await bootApp(page, { remoteDevice: 'peer-1' });

    for (const id of ['#explorer-new-file-btn', '#explorer-new-folder-btn', '#explorer-add-file-btn']) {
      const btn = page.locator(id);
      await expect(btn).toBeDisabled();
      await expect(btn).toHaveAttribute('title', '远端目录只读，写操作不可用。');
    }

    await row(page, 'README.md').click({ button: 'right' });
    const shape = await menuShape(page);
    const byAction = Object.fromEntries(shape.items.map((i) => [i.action, i]));
    for (const action of ['rename', 'cut', 'paste', 'new-file', 'new-folder', 'delete']) {
      expect(byAction[action].disabled, action).toBe(true);
      expect(byAction[action].reason, action).toBe('远端目录只读，写操作不可用。');
    }
    // 只读：复制 / 复制路径 / 揭示 照常可用。
    for (const action of ['copy', 'copy-path', 'copy-rel-path', 'reveal']) {
      expect(byAction[action].disabled, action).toBe(false);
    }

    await page.screenshot({ path: join(SHOTS, 'a07-remote-readonly-light.png') });

    // 暗色同屏（token 面一起看）。
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(SHOTS, 'a08-remote-readonly-dark.png') });
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('⑨ 默认根（explorerRoot=null）：揭示探测/动作发服务端规范绝对路径，不是裸文件名（#5205）', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const app = await bootApp(page);

    await row(page, 'README.md').click({ button: 'right' });
    const revealBtn = page.locator('.explorer-context-menu button[data-action="reveal"]');
    await expect(revealBtn).toBeVisible();
    // 能力/存在性探测回来后才可点（同一份绝对路径）。
    await expect.poll(async () => (await revealBtn.isEnabled())).toBe(true);
    await revealBtn.click();

    // 菜单打开时 refineRevealItem 的 dryRun 探测 + 点击时 performReveal 的探测/动作，
    // 每一条 POST 的 path 都必须是根列 resolvedPath(/w/demo) + 相对路径。
    await expect.poll(() => app.revealPosts.some((b) => !b.dryRun)).toBe(true);
    await expect.poll(() => app.revealPosts.some((b) => b.dryRun === true)).toBe(true);
    const paths = app.revealPosts.map((b) => b.path);
    expect(paths.every((p) => p === '/w/demo/README.md'), JSON.stringify(paths)).toBe(true);
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('⑩ 远端根揭示：带 device + 该设备上的完整绝对路径', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const app = await bootApp(page, { remoteDevice: 'peer-1' });

    await row(page, 'README.md').click({ button: 'right' });
    const revealBtn = page.locator('.explorer-context-menu button[data-action="reveal"]');
    await expect(revealBtn).toBeVisible();
    await expect.poll(async () => (await revealBtn.isEnabled())).toBe(true);
    await revealBtn.click();

    await expect.poll(() => app.revealPosts.some((b) => !b.dryRun)).toBe(true);
    await expect.poll(() => app.revealPosts.some((b) => b.dryRun === true)).toBe(true);
    const paths = app.revealPosts.map((b) => b.path);
    expect(paths.every((p) => p === '/w/remote/README.md'), JSON.stringify(paths)).toBe(true);
    expect(app.revealPosts.every((b) => b.device === 'peer-1')).toBe(true);
    expect(errors, errors.join(' | ')).toEqual([]);
  });
});
