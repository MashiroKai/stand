// search-autofill-guard.spec.mjs — 搜索框防浏览器自动填充（autofill-guard 批 2026-12-12）
//
// 作者反馈（逐字，2026-12-12 21:33 + 附图）：「搜索框经常莫名奇妙进入这种搜索状态。」
// 附图：桌面「消息」面板顶部搜索框被填成 `kaimashiro@qq.com`（浅蓝底 = 浏览器
// 自动填充着色），下方范围条与「搜索中…」双双入场。
//
// 根因（详见 js/searchFieldGuard.js 头注）：`index.html` 全文无 `<form>`（散落输入 =
// 浏览器的「无主输入」）+ 页面面里存在 `type="password"`（设置面渲染后实测 1 个）
// ⇒ 浏览器把本页当「有账号面」；搜索框当时是 `type='text'` + `autocomplete='off'` +
// 无 name（Chrome/Edge 对凭据候选无视 off）⇒ 被当用户名候选静默填邮箱；填充派发
// input 事件 ⇒ 引擎去抖检索 ⇒ 「搜索中…」。
//
// 本 spec 的判据（改后绿口径；每一条都钉在改动上，不是恒真断言）：
//   A 结构/属性防线：消息搜索框 type=search + autocomplete=new-password +
//     data-form-type=other + data-lpignore + aria-autocomplete=none；壳（.sf-field）
//     自体是 `<form autocomplete="off">` 且**不含** password 输入件；
//     同时记录页面里 `input[type=password]` 数量（合成登录表单机理的现场证据）。
//   B 非交互态填充（复现作者现场）：不聚焦地写值 + 派发 input ⇒ 值回滚、状态行不亮、
//     无结果行、`.has-query` 不翻、会话列表照常在位（=不会「卡在搜索中」）。
//   C 静默填充（连 input 事件都不派发）兜底：窗口重新获焦时 resync 回滚。
//   D 用户驱动照旧：聚焦后中文输入即搜（组字期 input 也放行）+ mark 高亮。
//   E 清空键 / Esc 回列表（应用自改值 = 守卫放行的那条 input 腿）。
//   F 快捷键 Mod+Shift+K 仍能聚焦（keymap 腿不受守卫影响）。
//   G 手机腿：消息/联系人常驻条同判据（同一 buildFieldShell 装配点）。
//
// Self-contained：route-intercepted 静态文件 + mocked REST/WS（夹具与
// desktop-search-field-shots.spec.mjs 同源），零后端、零端口监听。
// Run: node node_modules/@playwright/test/cli.js test tests/search-autofill-guard.spec.mjs
// 证据：手机/桌面各落 PNG + readings.json（目录 = SAG_EVID_DIR 或系统临时目录）。

import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { dockTo } from './_mobile-dock-nav.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const EVID = process.env.SAG_EVID_DIR || join(tmpdir(), 'sag-evid');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const SID = 'sag-search-session';
const QUERY = '部署';
/** 作者附图里被浏览器填进框里的值（复现现场用的载荷）。 */
const FILLED = 'kaimashiro@qq.com';
const SELECTOR = '#fm-msg-search-input';

/** 静态路由 + WS 夹具（与 desktop-search-field-shots.spec.mjs 的 bootApp 同源，
 *  origin 档位错开 8384/8385 避免与在跑的其他 spec 撞）。 */
async function bootApp(page) {
  const engine = page.context().browser()?.browserType().name() || 'chromium';
  const ORIGIN = engine === 'webkit' ? 'http://localhost:8385/' : 'http://localhost:8384/';
  await page.addInitScript(() => {
    const NOW = Date.now();
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    localStorage.setItem('fm_api_mock', '1');
    const friends = [
      { userId: 'u-p', neblinkId: 'pagfriend', name: '分页君', avatarUrl: '', since: NOW - 86400e3 },
      { userId: 'u-k', neblinkId: 'kaifriend', name: '阿凯', avatarUrl: '', since: NOW - 172800e3 },
    ];
    const conversations = [
      {
        conversationId: 'c-p', friend: { userId: 'u-p', neblinkId: 'pagfriend', name: '分页君', avatarUrl: '' },
        lastMessage: { id: 220, senderId: 'u-p', kind: 'text', body: '部署计划已经就绪', createdAt: NOW - 60e3 },
        unreadCount: 0,
      },
      {
        conversationId: 'c-k', friend: { userId: 'u-k', neblinkId: 'kaifriend', name: '阿凯', avatarUrl: '' },
        lastMessage: { id: 330, senderId: 'me', kind: 'text', body: '部署清单在这里', createdAt: NOW - 120e3 },
        unreadCount: 0,
      },
    ];
    localStorage.setItem('fm_api_mock_seed', JSON.stringify({
      self: { userId: 'me', neblinkId: 'me@example.com', name: '我自己', avatarUrl: '' },
      users: [{ userId: 'u-new', username: 'xintongxue', email: 'xin@example.com', displayName: '新同学', avatar: '' }],
      friends,
      incoming: [],
      outgoing: [],
      conversations,
      messages: {
        'c-p': [{ id: 220, senderId: 'u-p', kind: 'text', body: '部署计划已经就绪', createdAt: NOW - 60e3 }],
        'c-k': [{ id: 330, senderId: 'me', kind: 'text', body: '部署清单在这里', createdAt: NOW - 120e3 }],
        'g-1': [{ id: 440, senderId: 'u-p', kind: 'text', body: '部署场地已经订好', createdAt: NOW - 1800e3 }],
      },
      groups: [{
        groupId: 'g-1', title: '周末球局', role: 'owner', memberCount: 2,
        lastMessage: { id: 440, senderId: 'u-p', kind: 'text', body: '部署场地已经订好', createdAt: NOW - 1800e3 },
        unreadCount: 0, lastMessageId: 440, createdAt: NOW - 86400e3 * 7,
      }],
      groupInvites: [],
      groupMembers: {
        'g-1': [
          { userId: 'me', username: null, display_name: '我自己', avatar: null, role: 'owner', joinedAt: 0 },
          { userId: 'u-p', username: null, display_name: '分页君', avatar: null, role: 'member', joinedAt: 0 },
        ],
      },
    }));
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/agents/Nebula/agent.json') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    if (p.startsWith('/api/')) {
      if (p === '/api/projects') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: [] }) });
      }
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      }
      if (p === '/api/neblink/status') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, device: { id: 'd1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: '', email: 'me@example.com', displayName: '我自己' }, peers: [] }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done',
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }],
      folders: [], activeId: SID,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
  });
  await page.goto(ORIGIN);
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });
  await page.waitForTimeout(400);
}

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return errors;
}

function bumpReadings(key, data) {
  mkdirSync(EVID, { recursive: true });
  const file = join(EVID, 'readings.json');
  let all = {};
  try { all = JSON.parse(readFileSync(file, 'utf8')); } catch { /* 首写 */ }
  all[key] = data;
  writeFileSync(file, JSON.stringify(all, null, 2));
}

async function shot(page, name) {
  mkdirSync(EVID, { recursive: true });
  await page.screenshot({ path: join(EVID, name) });
}

/** 非交互态写入 + 派发 input（= 浏览器自动填充的可观测形态）。 */
function fillWithoutFocus(page, selector, value) {
  return page.evaluate(([sel, val]) => {
    const input = /** @type {HTMLInputElement} */ (document.querySelector(sel));
    input.value = val;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, [selector, value]);
}

/** 静默写入（连 input 事件都不派发；部分浏览器版本就是这样填的）。 */
function fillSilently(page, selector, value) {
  return page.evaluate(([sel, val]) => {
    /** @type {HTMLInputElement} */ (document.querySelector(sel)).value = val;
  }, [selector, value]);
}

// ── A–F：桌面「消息」面板（1280×800）────────────────────────────────────────
test.describe(() => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('sag: desktop message search field — autofill blocked, interaction intact', async ({ page }) => {
    const errors = watchErrors(page);
    await bootApp(page);
    await page.locator('#messages-btn').click();
    await expect(page.locator('#panel-messages.active')).toBeVisible();

    const wrap = page.locator('#panel-messages .fm-msg-search');
    const input = wrap.locator(SELECTOR);
    const status = wrap.locator('.mh-search-status');
    const rows = wrap.locator('.mh-sr-row');
    const convList = page.locator('#panel-messages #fm-conversations');

    // ── A 结构/属性防线 ────────────────────────────────────────────────
    await expect(input).toHaveCount(1);
    expect(await input.getAttribute('type'), 'type=search（个人资料类自动填充候选集不含 search）').toBe('search');
    expect(await input.getAttribute('autocomplete'), 'autocomplete=new-password（凭据填充唯一退出码）').toBe('new-password');
    expect(await input.getAttribute('data-form-type'), 'Dashlane 忽略标记').toBe('other');
    expect(await input.getAttribute('data-lpignore'), 'LastPass 忽略标记').toBe('true');
    expect(await input.getAttribute('data-1p-ignore'), '1Password 忽略标记').toBe('true');
    expect(await input.getAttribute('data-bwignore'), 'Bitwarden 忽略标记').toBe('true');
    expect(await input.getAttribute('aria-autocomplete'), '无弹层候选 ⇒ aria-autocomplete=none（读屏读数如实）').toBe('none');
    expect(await input.getAttribute('name'), '不再持有可被启发式认作账号的 name').toBeNull();

    const structure = await page.evaluate(() => {
      const shell = document.querySelector('#panel-messages .fm-msg-search .sf-field');
      const form = shell?.closest('form');
      return {
        shellTag: shell ? shell.tagName : null,
        shellIsForm: !!shell && shell.tagName === 'FORM',
        shellAutocomplete: shell ? shell.getAttribute('autocomplete') : null,
        passwordsInsideShell: shell ? shell.querySelectorAll('input[type="password"]').length : -1,
        pagePasswordFields: document.querySelectorAll('input[type="password"]').length,
        pageForms: document.querySelectorAll('form').length,
      };
    });
    expect(structure.shellTag, '壳 .sf-field 自体就是 form（结构隔离）').toBe('FORM');
    expect(structure.shellIsForm, '壳 .sf-field 自体就是 form（结构隔离）').toBe(true);
    expect(structure.shellAutocomplete, 'form 级 autocomplete=off').toBe('off');
    expect(structure.passwordsInsideShell, '隔离 form 内零 password ⇒ 不是登录表单').toBe(0);
    // 现场证据（不是断言）：页面里确实存在 password 输入件 —— 这就是「合成登录表单」机理
    // 的来源；本批把搜索框隔离出去后它不再被牵连。
    console.log(`[sag-evidence] page input[type=password]=${structure.pagePasswordFields} form=${structure.pageForms}`);
    bumpReadings('desktop-structure', structure);

    // 输入件清点（机制证据）：搜索框是页面里**第几个**输入件、它当时有没有 name/
    // autocomplete 线索 —— 浏览器启发式挑「用户名候选」正是按这两条走的。
    const inventory = await page.evaluate(() => {
      const all = [...document.querySelectorAll('input')];
      return {
        total: all.length,
        passwords: all.filter((el) => el.type === 'password').length,
        searchIndex: all.indexOf(document.querySelector('#fm-msg-search-input')),
        head: all.slice(0, 12).map((el) => ({
          type: el.getAttribute('type'), id: el.id, name: el.getAttribute('name'),
          autocomplete: el.getAttribute('autocomplete'), placeholder: el.getAttribute('placeholder'),
        })),
      };
    });
    console.log(`[sag-evidence] inputs=${inventory.total} passwords=${inventory.passwords} searchIndex=${inventory.searchIndex}`);
    console.log(`[sag-evidence] ${JSON.stringify(inventory.head)}`);
    bumpReadings('desktop-input-inventory', inventory);

    // 机制证据：设置面渲染后页面里出现 type="password" 输入件（浏览器判「本页有账号面」
    // 的现实依据之一；它此前与搜索框同处一个零 <form> 页面的合成表单里）。
    await page.locator('#settings-btn').click();
    await page.waitForTimeout(800);
    const afterSettings = await page.evaluate(() => ({
      passwords: document.querySelectorAll('input[type="password"]').length,
      forms: document.querySelectorAll('form').length,
    }));
    console.log(`[sag-evidence] after settings render: passwords=${afterSettings.passwords} forms=${afterSettings.forms}`);
    bumpReadings('desktop-after-settings', afterSettings);
    await page.locator('#settings-modal-close').click();
    // #messages-btn 是开/关切换键：面板还在位就别再点（点了会把面板合上）。
    if (!(await page.locator('#panel-messages').evaluate((el) => el.classList.contains('active')))) {
      await page.locator('#messages-btn').click();
    }
    await expect(page.locator('#panel-messages.active')).toBeVisible();

    await shot(page, 'desktop-idle.png');

    // ── B 非交互态填充被拦（复现作者现场）────────────────────────────────
    await expect(status, '初始无状态行').toBeHidden();
    await fillWithoutFocus(page, SELECTOR, FILLED);
    await expect(input, '填充值被判无效并回滚').toHaveValue('');
    await page.waitForTimeout(500); // 越过 300ms 去抖窗：若有泄漏，此刻必然已进搜索态
    await expect(status, '不进「搜索中…」').toBeHidden();
    await expect(rows, '无结果行上屏').toHaveCount(0);
    expect(await wrap.getAttribute('class'), '查询态版面不翻（.has-query 不出现）').not.toContain('has-query');
    await expect(convList, '会话列表照常在位（不卡在搜索态）').toBeVisible();
    await shot(page, 'desktop-autofill-blocked.png');

    // ── C 静默填充（无 input 事件）兜底：窗口重新获焦即回滚 ────────────────
    await fillSilently(page, SELECTOR, FILLED);
    await expect(input, '静默写入确实进过框（证明走的是兜底而不是属性拦截）').toHaveValue(FILLED);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(input, 'resync 兜底回滚').toHaveValue('');

    // ── D 用户驱动照旧：中文输入即搜 + mark 高亮 ─────────────────────────
    await input.click();
    await page.keyboard.insertText(QUERY);
    await expect(rows.first(), '中文 query 照常命中').toBeVisible({ timeout: 10000 });
    await expect(wrap.locator('.mh-sr-snippet mark').first()).toHaveText(QUERY);
    await expect(convList, '有查询 = 列表让位').toBeHidden();

    // 组字期 input（compositionstart 后）必须放行：不能被误判成自动填充。
    await page.evaluate((sel) => {
      const el = /** @type {HTMLInputElement} */ (document.querySelector(sel));
      el.focus();
      el.value = 'bu';
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, SELECTOR);
    await expect(input, '组字中的输入不被守卫回滚（中文 IME 不受影响）').toHaveValue('bu');
    await shot(page, 'desktop-typing.png');

    // ── E 清空键 / Esc 回列表（应用自改值 = 守卫放行腿）──────────────────
    await input.fill(QUERY);
    await expect(rows.first()).toBeVisible({ timeout: 10000 });
    await wrap.locator('.sf-field-clear').click();
    await expect(input, '清空键清词').toHaveValue('');
    await expect(rows).toHaveCount(0);
    await expect(convList, '清空即回列表').toBeVisible();

    await input.fill(QUERY);
    await expect(rows.first()).toBeVisible({ timeout: 10000 });
    await page.keyboard.press('Escape');
    await expect(input, 'Esc 清场').toHaveValue('');
    await expect(convList).toBeVisible();

    // ── F 快捷键仍能聚焦（keymap 腿不受守卫影响）──────────────────────────
    await page.locator('#panel-messages .panel-header').click();
    await page.keyboard.press('ControlOrMeta+Shift+k');
    await expect(input, 'Mod+Shift+K 聚焦').toBeFocused();

    expect(errors, `console/pageerror 干净：${errors.join(' | ')}`).toEqual([]);
  });
});

// ── G：手机腿（375×812）—— 同一 buildFieldShell 装配点，同判据 ──────────────
test.describe(() => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, colorScheme: 'dark' });

  test('sag: mobile message/contacts bars — same guard, same behaviour', async ({ page }) => {
    const errors = watchErrors(page);
    await bootApp(page);
    await dockTo(page, 'messages');

    const bar = page.locator('.mobile-page[data-page="messages"] .mh-search-bar');
    await expect(bar).toBeVisible();
    const barInput = bar.locator('.mh-search-input');
    const barStatus = page.locator('.mobile-page[data-page="messages"] .mh-search-status');

    // 结构/属性同判据（手机软键盘不靠 readonly 锁 ⇒ 组字/键盘零影响）。
    expect(await barInput.getAttribute('type')).toBe('search');
    expect(await barInput.getAttribute('autocomplete')).toBe('new-password');
    expect((await bar.evaluate((el) => el.tagName)), '手机条自体 = form').toBe('FORM');
    expect(await barInput.getAttribute('readonly'), '不用 readonly 锁（iOS 软键盘不受影响）').toBeNull();

    await fillWithoutFocus(page, '.mobile-page[data-page="messages"] .mh-search-input', FILLED);
    await expect(barInput, '手机条同样回滚').toHaveValue('');
    await page.waitForTimeout(450);
    await expect(barStatus, '手机条不进搜索态').toBeHidden();
    await shot(page, 'mobile-messages-blocked.png');

    // 用户输入照旧：中文输入即搜。
    await barInput.click();
    await page.keyboard.insertText(QUERY);
    await expect(page.locator('.mobile-page[data-page="messages"] .mh-sr-row').first())
      .toBeVisible({ timeout: 10000 });
    await shot(page, 'mobile-messages-results.png');
    await bar.locator('.mh-search-clear').click();
    await expect(barInput).toHaveValue('');

    // 联系人常驻条：同一构建器，同一判据。
    await dockTo(page, 'contacts');
    const cbar = page.locator('.mobile-page[data-page="contacts"] .mh-search-bar');
    await expect(cbar).toBeVisible();
    const cinput = cbar.locator('.mh-search-input');
    expect(await cinput.getAttribute('autocomplete')).toBe('new-password');
    expect(await cbar.evaluate((el) => el.tagName)).toBe('FORM');
    await fillWithoutFocus(page, '.mobile-page[data-page="contacts"] .mh-search-input', FILLED);
    await expect(cinput, '联系人条同样回滚').toHaveValue('');
    await shot(page, 'mobile-contacts-blocked.png');

    expect(errors, `console/pageerror 干净：${errors.join(' | ')}`).toEqual([]);
  });
});
