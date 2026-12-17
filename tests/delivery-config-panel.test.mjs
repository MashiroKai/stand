// delivery-config-panel.test.mjs — 交付配置面板（#4801 批 2026-12-14）浏览器规格。
// 直跑：node --test tests/delivery-config-panel.test.mjs（零端口：visual-harness page.route 打桩）。
// 面板 = 项目 pills + 两数字（真实 448 分支 / 255 工作树夹具）+ 模式开关 + 四项配置 + 保存；
// 409 拒绝框只给人话（断言无 HTTP 码 / error code / 文件名）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession, launchBrowser, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

// 真实夹具：D:\stand\stand 主检出的 git 实读数字（2026-12-14：448 branches / 255 worktrees）。
const REAL_NUMBERS = { branches: 448, worktrees: 255, readAt: '2026-12-14T14:40:00.000Z' };
const REAL_CHANGE = JSON.parse(
  readFileSync('D:/stand/stand/.stand/change-queue/changes/chg-adc0a30b.json', 'utf8')
);

const PROJECTS = [
  { name: 'stand', workspace: 'D:\\stand\\stand', description: 'Stand 开源项目（agent 编排平台，Scala 版）——主仓开发/审查/验证/发布/文档' },
  { name: 'TokenWorks', workspace: 'D:\\TokenWorks', description: 'TokenWorks 中科大词元工坊项目工作区' },
  { name: 'BP', workspace: 'D:\\projects\\BP', description: 'Kai 的商业计划书（BP）打磨仓——bp-writer 插件驱动：先出 Word 正文，PPT 延后' },
];

/** 面板内存策略（模拟 DeliveryConfigStore 的 CAS + A→B 校验，同一条人话）。 */
function makePolicy() {
  return {
    version: 3, mode: 'A', developmentLine: 'feat/base', integrationLine: 'feat/base',
    protectedTargets: ['main', 'release*'], gateTier: 'two-tier-format-affected-tests',
    acceptCheck: '', mergeOnComplete: true,
  };
}

const REAL_BRANCHES = ['main', 'feat/base', 'release-1', 'fix/custom-probe'];
const REAL_GATE_CANDIDATES = [
  { source: 'package.json', label: 'check', command: 'npm run check' },
  { source: 'package.json', label: 'lint', command: 'npm run lint' },
  { source: 'Makefile', label: 'check', command: 'make check' },
  { source: 'run-checks.mjs', label: 'js-types', command: 'node scripts/check-js-types.mjs' },
  { source: 'run-checks.mjs', label: 'selector-standard', command: 'node scripts/check-selector-standard.mjs' },
  { source: 'AGENTS.md', label: 'npm run check', command: 'npm run check' },
  { source: 'README.md', label: 'make check', command: 'make check' },
];

/** 动态打桩：GET/PUT delivery-config 走有状态路由（后注册的路由先命中）。
 *  @param {{branches?: string[], currentBranch?: string|null, gateCandidates?: Array<{source:string,label:string,command:string}>, putLog?: any[]}} [extra] */
async function stubDeliveryConfig(page, policy, extra = {}) {
  const branches = extra.branches ?? REAL_BRANCHES;
  const currentBranch = extra.currentBranch ?? null;
  const gateCandidates = extra.gateCandidates ?? REAL_GATE_CANDIDATES;
  const putLog = extra.putLog ?? [];
  await page.route('**/api/projects/stand/delivery-config', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          config: { ...policy, acceptCheck: policy.acceptCheck || null },
          numbers: REAL_NUMBERS,
          branches,
          currentBranch,
          gateCandidates,
        }),
      });
    }
    const body = JSON.parse(req.postData() || '{}');
    putLog.push(body);
    if (typeof body.expectedVersion !== 'number') {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: '缺少 expectedVersion，无法做防覆盖校验' }) });
    }
    if (body.expectedVersion !== policy.version) {
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '配置刚被其他人更新过，请刷新面板拿到最新版本后再保存' }) });
    }
    const nextMode = String(body.mode ?? policy.mode) === 'B' ? 'B' : 'A';
    if (nextMode === 'B' && policy.mode !== 'B') {
      if (!String(body.integrationLine ?? policy.integrationLine ?? '').trim()) {
        return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '目标线（integrationLine）还没设，B 模式没有可自动合入的目标分支' }) });
      }
      if (!String(body.developmentLine ?? policy.developmentLine ?? '').trim()) {
        return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '基线（developmentLine）还没设，B 模式不知道从哪条线起树' }) });
      }
      if (!String(body.acceptCheck ?? policy.acceptCheck ?? '').trim()) {
        return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '门禁还没配，B 模式的自动合入用不了；先填一条 acceptCheck 门禁命令' }) });
      }
    }
    policy.version += 1;
    policy.mode = nextMode;
    if (body.developmentLine !== undefined) policy.developmentLine = String(body.developmentLine).trim();
    if (body.integrationLine !== undefined) policy.integrationLine = String(body.integrationLine).trim();
    if (body.acceptCheck !== undefined) policy.acceptCheck = String(body.acceptCheck).trim();
    if (Array.isArray(body.protectedTargets)) {
      policy.protectedTargets = Array.from(new Set(
        body.protectedTargets.map((v) => String(v).trim()).filter(Boolean)
      ));
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ saved: true, config: { ...policy, acceptCheck: policy.acceptCheck || null } }),
    });
  });
  return { putLog };
}

async function openPanel(page) {
  await page.waitForSelector('#activity-bar', { state: 'attached' });
  await page.evaluate(async () => { (await import('/js/projectTab.js')).openProjectsTab(); });
  await page.waitForSelector('#delivery-config-panel', { state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#dcp-num-branches')?.textContent !== '—', null, { timeout: 8000 });
  await settle(page);
}

const { mod } = loadPlaywright();
const { browser } = await launchBrowser(mod); // bundled shell 本机缺失 → KNOWN_CHROME 回退（系统 Edge）
// 🔴 关闭钩子必须用 test.after：test() 用例在**模块求值结束后**才执行——
// 顶层 try/finally 的 browser.close() 会先于用例跑掉（mob-overlap 同款纪律）。
test.after(async () => browser.close());
  test('面板骨架：项目 pills + 两数字 + 模式说明（无口径灰字）', async () => {
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    await stubDeliveryConfig(s.page, makePolicy());
    await s.boot();
    const { page } = s;
    await openPanel(page);

    assert.equal(await page.locator('.dcp-title').textContent(), '交付配置');
    const pills = page.locator('.cq-tabs .cq-tab-btn');
    assert.equal(await pills.count(), 3, 'three project pills');
    assert.equal(await pills.first().textContent(), 'stand');
    assert.equal(await pills.first().getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#dcp-num-branches').textContent(), '448');
    assert.equal(await page.locator('#dcp-num-worktrees').textContent(), '255');
    assert.equal(await page.locator('.cq-kpi-label').count(), 2, 'two KPI cells only');
    assert.equal(await page.locator('#dcp-mode-note').textContent(),
      '开工前先问是否建树/基线，完成后问合并去向；引擎不自动建树、不自动合入。');
    // 删净：数字下方口径灰字 / v1 版本号灰字 / 生效结果行在面板里不存在
    const panelText = await page.locator('#delivery-config-panel').textContent();
    assert.ok(!panelText.includes('口径'), 'no 口径 caption');
    assert.ok(!panelText.includes('版本号'), 'no version caption');
    assert.ok(!panelText.includes('生效结果'), 'no effective-result line');
    await s.close();
  });

  test('模式说明随开关切换；B 未配门禁保存 → 409 拒绝框（人话，无码）', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    await stubDeliveryConfig(s.page, policy);
    await s.boot();
    const { page } = s;
    await openPanel(page);

    await page.locator('[data-dcp-mode="B"]').click();
    assert.equal(await page.locator('#dcp-mode-note').textContent(),
      '派发即绑定托管树，完成入队 FIFO，strict 门禁全绿自动合入并回收。');
    assert.equal(await page.locator('[data-dcp-mode="B"]').getAttribute('aria-selected'), 'true');

    await page.locator('#dcp-save').click();
    await page.waitForSelector('#dcp-reject', { state: 'visible', timeout: 8000 });
    const reject = await page.locator('#dcp-reject').textContent();
    assert.ok(reject.includes('切换被拒绝：A → B'), reject);
    assert.ok(reject.includes('门禁还没配'), reject);
    assert.ok(reject.includes('配置没改，还是 A'), reject);
    // 人话纪律：拒绝框不出现 HTTP 码 / error code / 文件名
    assert.ok(!/HTTP|\b409\b|E\d{3}|\.(scala|json|mjs)\b/i.test(reject), `no codes in reject box: ${reject}`);
    // 服务端配置未动（还是 A）
    assert.equal(policy.mode, 'A');
    assert.equal(policy.version, 3);
    await s.close();
  });

  test('配上门禁保存 B 成功（版本+1 落盘回读）；CAS 过期 → 保存被拒绝', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'dark', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    await stubDeliveryConfig(s.page, policy);
    await s.boot();
    const { page } = s;
    await openPanel(page);

    // 配门禁 + 切 B + 保存 → 成功：回读 version 4 / 模式 B / 门禁保留
    await page.locator('#dcp-gate').fill('make check');
    await page.locator('[data-dcp-mode="B"]').click();
    await page.locator('#dcp-save').click();
    await page.waitForFunction(() => !document.querySelector('#dcp-reject'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.querySelector('#dcp-save')?.textContent === '保存', null, { timeout: 8000 });
    assert.equal(policy.mode, 'B');
    assert.equal(policy.version, 4);
    assert.equal(policy.acceptCheck, 'make check');
    await page.waitForFunction(() => document.querySelector('[data-dcp-mode="B"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 8000 });
    assert.equal(await page.locator('#dcp-gate').inputValue(), 'make check', 'gate retained after re-render');

    // 模拟并发：内存策略已被别人推到 v5，本面板还拿着 v4 → CAS 409
    policy.version = 5;
    await page.locator('#dcp-save').click();
    await page.waitForSelector('#dcp-reject', { state: 'visible', timeout: 8000 });
    const reject = await page.locator('#dcp-reject').textContent();
    assert.ok(reject.includes('保存被拒绝'), reject);
    assert.ok(reject.includes('刷新'), reject);
    assert.ok(reject.includes('配置没改，还是 B'), reject);
    assert.ok(!/HTTP|\b409\b|E\d{3}|\.(scala|json|mjs)\b/i.test(reject), `no codes in reject box: ${reject}`);
    await s.close();
  });

  test('项目多（>5）时顶部切标准单级选择器：不再字云、触发胶囊单行、可切换项目', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      name: i === 0 ? 'stand' : `project-${i}`,
      workspace: `D:\\projects\\project-${i}`,
      description: '',
    }));
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: many } } },
    });
    await s.page.route('**/api/projects/*/delivery-config', async (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ config: { ...policy, acceptCheck: policy.acceptCheck || null }, numbers: REAL_NUMBERS }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: true, config: policy }) });
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    // 分段切换条只适合少量选项（2–5）；项目多时顶栏不再是项目胶囊条
    assert.equal(await page.locator('.cq-topbar .cq-tabs').count(), 0, 'no segmented project pills');
    const trigger = page.locator('.dcp-project-picker .stand-select-trigger');
    assert.equal(await trigger.count(), 1, 'standard single-select trigger');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'stand');
    const geom = await trigger.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const vs = getComputedStyle(el.querySelector('.stand-select-val'));
      return { h: Math.round(r.height), whiteSpace: vs.whiteSpace, overflow: vs.overflow, textOverflow: vs.textOverflow };
    });
    assert.ok(geom.h <= 28, `trigger is one single-line capsule (h=${geom.h})`);
    assert.equal(geom.whiteSpace, 'nowrap');
    assert.equal(geom.overflow, 'hidden');
    assert.equal(geom.textOverflow, 'ellipsis');

    // 标准菜单（可搜索 + 12 项）：选中 project-3 → 触发胶囊显示当前项目
    await trigger.click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    assert.equal(await page.locator('.stand-select-menu .stand-select-item').count(), 12);
    assert.equal(await page.locator('.stand-select-menu .stand-select-search').count(), 1, 'searchable above threshold');
    await page.locator('.stand-select-menu .stand-select-item', { hasText: 'project-3' }).click();
    await page.waitForFunction(() => document.querySelector('.dcp-project-picker .stand-select-val')?.textContent === 'project-3', null, { timeout: 8000 });
    await s.close();
  });

  test('基线/目标改标准单选：列本地分支、当前值不在列表时保留并标注、选分支后 PUT 字段不变', async () => {
    const policy = makePolicy();
    policy.developmentLine = 'feat/legacy';
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: ['main', 'feat/base', 'release-1'], gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    // 两个分支字段都是标准选择器；不再是自由文本输入
    assert.equal(await page.locator('.dcp-branch-picker .stand-select-trigger').count(), 2);
    assert.equal(await page.locator('#dcp-dev-line').count(), 0, 'baseline is no longer a plain text input');
    assert.equal((await page.locator('#dcp-dev-line-trigger .stand-select-val').textContent()).trim(), 'feat/legacy');

    // 展开基线下拉：当前值保留并标注 + 本地分支 3 + 自定义 1 = 5 项
    await page.locator('#dcp-dev-line-trigger').click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    assert.equal(await page.locator('.stand-select-menu .stand-select-item').count(), 5, 'preserved current + 3 branches + custom');
    const preserved = page.locator('.stand-select-menu .stand-select-item[data-value="feat/legacy"]');
    assert.equal(await preserved.count(), 1, 'current value kept as option');
    assert.equal((await preserved.locator('.stand-select-item-desc').textContent()).trim(), '当前值，不在本地分支里');
    assert.equal(await preserved.getAttribute('aria-selected'), 'true');

    // 选一个分支 → 触发胶囊显示新值；保存后 PUT body 字段不变
    await page.locator('.stand-select-menu .stand-select-item', { hasText: 'release-1' }).click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-dev-line-trigger .stand-select-val')?.textContent === 'release-1',
      null, { timeout: 8000 }
    );
    assert.equal(await page.locator('.dcp-cand-picker').count(), 0, 'no candidate picker when no candidates');
    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.deepEqual(Object.keys(putLog[0]).sort(), ['acceptCheck', 'developmentLine', 'expectedVersion', 'integrationLine', 'mode', 'protectedTargets']);
    assert.equal(putLog[0].developmentLine, 'release-1');
    assert.equal(putLog[0].integrationLine, 'feat/base');
    assert.equal(putLog[0].mode, 'A');
    await s.close();
  });

  test('当前分支默认选中：配置未设基线/目标时默认选当前分支并标注，切换后保存生效', async () => {
    const policy = makePolicy();
    policy.developmentLine = '';
    policy.integrationLine = '';
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: ['main', 'feat/base', 'release-1'], currentBranch: 'feat/base', gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    assert.equal(await page.locator('.dcp-branch-picker .stand-select-trigger').count(), 2);
    assert.equal((await page.locator('#dcp-dev-line-trigger .stand-select-val').textContent()).trim(), 'feat/base');
    assert.equal((await page.locator('#dcp-int-line-trigger .stand-select-val').textContent()).trim(), 'feat/base');

    // 展开：当前分支项带「当前分支」标注且默认选中
    await page.locator('#dcp-dev-line-trigger').click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    const currentOpt = page.locator('.stand-select-menu .stand-select-item[data-value="feat/base"]');
    assert.equal(await currentOpt.count(), 1);
    assert.equal(await currentOpt.getAttribute('aria-selected'), 'true');
    assert.equal((await currentOpt.locator('.stand-select-item-desc').textContent()).trim(), '当前分支');

    // 切到 release-1 → 触发胶囊显示新值；保存后 PUT 落盘（未改的目标字段保留默认当前分支）
    await page.locator('.stand-select-menu .stand-select-item[data-value="release-1"]').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-dev-line-trigger .stand-select-val')?.textContent === 'release-1',
      null, { timeout: 8000 }
    );
    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.equal(putLog[0].developmentLine, 'release-1');
    assert.equal(putLog[0].integrationLine, 'feat/base');
    assert.equal(policy.developmentLine, 'release-1');
    assert.equal((await page.locator('#dcp-int-line-trigger .stand-select-val').textContent()).trim(), 'feat/base');
    await s.close();
  });

  test('无本地分支时基线/目标仍是下拉选框（不退回文本输入），选「自定义…」才带输入框', async () => {
    const policy = makePolicy();
    policy.developmentLine = '';
    policy.integrationLine = '';
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: [], currentBranch: null, gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    assert.equal(await page.locator('.dcp-branch-picker .stand-select-trigger').count(), 2, 'still dropdowns without local branches');
    assert.equal(await page.locator('#dcp-dev-line').count(), 0, 'no plain text branch input');
    assert.equal(await page.locator('#dcp-int-line').count(), 0, 'no plain text branch input');
    assert.equal((await page.locator('#dcp-dev-line-trigger .stand-select-val').textContent()).trim(), '选择分支');

    await page.locator('#dcp-dev-line-trigger').click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    assert.equal(await page.locator('.stand-select-menu .stand-select-item').count(), 1, 'only custom option');
    await page.locator('.stand-select-menu .stand-select-item', { hasText: '自定义…' }).click();
    await page.waitForSelector('#dcp-dev-line-custom', { state: 'visible', timeout: 4000 });
    await page.locator('#dcp-dev-line-custom').fill('feat/manual');
    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.equal(putLog[0].developmentLine, 'feat/manual');
    await s.close();
  });

  test('选「自定义…」带出输入框：填列表外分支名保存生效', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: ['main', 'feat/base', 'release-1'], gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    await page.locator('#dcp-dev-line-trigger').click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    assert.equal(await page.locator('.stand-select-menu .stand-select-item').count(), 4, '3 branches + custom');
    await page.locator('.stand-select-menu .stand-select-item', { hasText: '自定义…' }).click();
    await page.waitForSelector('#dcp-dev-line-custom', { state: 'visible', timeout: 4000 });
    assert.equal((await page.locator('#dcp-dev-line-trigger .stand-select-val').textContent()).trim(), '自定义…');
    assert.equal(await page.locator('#dcp-dev-line-custom').inputValue(), 'feat/base', 'custom input seeded with current value');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'dcp-dev-line-custom', 'focus moves to custom input');

    await page.locator('#dcp-dev-line-custom').fill('feat/custom-xyz');
    assert.equal((await page.locator('#dcp-dev-line-trigger .stand-select-val').textContent()).trim(), '自定义…');
    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.equal(putLog[0].developmentLine, 'feat/custom-xyz');
    assert.deepEqual(Object.keys(putLog[0]).sort(), ['acceptCheck', 'developmentLine', 'expectedVersion', 'integrationLine', 'mode', 'protectedTargets']);
    assert.equal(await page.locator('#dcp-dev-line-custom').inputValue(), 'feat/custom-xyz', 'custom value retained after save');
    await s.close();
  });

  test('门禁候选按来源分组：展开 → 钻取 → 选中即填入输入框，仍可手改并保存', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy);
    await s.boot();
    const { page } = s;
    await openPanel(page);

    assert.equal(await page.locator('#dcp-gate').count(), 1, 'gate input kept');
    const trigger = page.locator('.dcp-cand-picker .stand-select-trigger');
    assert.equal(await trigger.count(), 1);
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), '候选');

    await trigger.click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    const groups = page.locator('.stand-select-menu .stand-select-group-item');
    assert.equal(await groups.count(), 5, '5 sources grouped');
    const groupNames = await groups.allTextContents();
    for (const g of ['package.json', 'Makefile', 'run-checks.mjs', 'AGENTS.md', 'README.md']) {
      assert.ok(groupNames.some((x) => x.includes(g)), `group ${g} in ${JSON.stringify(groupNames)}`);
    }

    await groups.filter({ hasText: 'package.json' }).click();
    assert.equal(await page.locator('.stand-select-menu .stand-select-item:not(.stand-select-back)').count(), 2, 'package.json has 2 candidates');
    await page.locator('.stand-select-menu .stand-select-item:not(.stand-select-back)', { hasText: 'lint' }).click();
    assert.equal(await page.locator('#dcp-gate').inputValue(), 'npm run lint');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), '候选', 'picker resets after pick');

    await trigger.click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    await page.locator('.stand-select-menu .stand-select-group-item', { hasText: 'Makefile' }).click();
    await page.locator('.stand-select-menu .stand-select-item:not(.stand-select-back)').first().click();
    assert.equal(await page.locator('#dcp-gate').inputValue(), 'make check');

    // 仍可手改
    await page.locator('#dcp-gate').fill('custom gate --fast');
    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.equal(putLog[0].acceptCheck, 'custom gate --fast');
    assert.deepEqual(Object.keys(putLog[0]).sort(), ['acceptCheck', 'developmentLine', 'expectedVersion', 'integrationLine', 'mode', 'protectedTargets']);
    await s.close();
  });

  test('保护目标改标准多选：保留非分支当前值、增删/清空，保存 PUT 含 protectedTargets 且其余字段不变', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: ['main', 'feat/base', 'release-1', 'fix/custom-probe'], gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    // 旧只读 chips 退役，换成标准多选
    assert.equal(await page.locator('#dcp-protected-chips').count(), 0, 'readonly chips removed');
    const trigger = page.locator('#dcp-protected-trigger');
    assert.equal(await trigger.count(), 1, 'standard multi-select trigger');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'main, release*');
    assert.equal(await trigger.getAttribute('aria-multiselectable'), 'true');

    // 展开候选：本地分支 4 + 当前值保留项 1（release* 不在本地分支里）= 5
    await trigger.click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    assert.equal(await page.locator('.stand-select-menu .stand-select-item').count(), 5);
    assert.equal(await page.locator('.stand-select-menu .stand-select-clear').count(), 1, 'clear action');
    const preserved = page.locator('.stand-select-menu .stand-select-item[data-value="release*"]');
    assert.equal(await preserved.count(), 1, 'current value kept as option');
    assert.equal((await preserved.locator('.stand-select-item-desc').textContent()).trim(), '当前值，不在本地分支里');
    assert.equal(await preserved.getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.stand-select-menu .stand-select-item[data-value="main"]').getAttribute('aria-selected'), 'true');

    // 多选：加选一个分支 → 3 项摘要 A +N
    await page.locator('.stand-select-menu .stand-select-item[data-value="release-1"]').click();
    assert.equal(
      (await trigger.locator('.stand-select-val').textContent()).trim(), 'main +2',
      'three selected items summarize as first +N'
    );
    assert.equal(
      await page.locator('.stand-select-menu .stand-select-item[data-value="release-1"]').getAttribute('aria-selected'),
      'true'
    );
    // 取消勾选 main → 2 项逐名显示
    await page.locator('.stand-select-menu .stand-select-item[data-value="main"]').click();
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'release-1, release*');
    // 清空 → 占位文案 + 未保护说明出现
    await page.locator('.stand-select-menu .stand-select-clear').click();
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), '选择保护目标');
    assert.equal(await page.locator('#dcp-protected-empty-note').isVisible(), true, 'empty note shown when list is empty');
    assert.equal(
      (await page.locator('#dcp-protected-empty-note').textContent()).trim(),
      '未保护任何目标：所有目标都按模式自动合入'
    );
    // 重新选 feat/base 后关闭菜单（未保护说明收起）
    await page.locator('.stand-select-menu .stand-select-item[data-value="feat/base"]').click();
    await page.keyboard.press('Escape');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'feat/base');
    assert.equal(await page.locator('#dcp-protected-empty-note').isVisible(), false, 'empty note hidden once something is selected');

    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.deepEqual(putLog[0].protectedTargets, ['feat/base']);
    assert.deepEqual(Object.keys(putLog[0]).sort(), ['acceptCheck', 'developmentLine', 'expectedVersion', 'integrationLine', 'mode', 'protectedTargets']);
    assert.equal(putLog[0].expectedVersion, 3);
    assert.equal(putLog[0].mode, 'A');
    assert.equal(putLog[0].developmentLine, 'feat/base');
    assert.equal(putLog[0].integrationLine, 'feat/base');
    assert.equal(putLog[0].acceptCheck, '');
    assert.deepEqual(policy.protectedTargets, ['feat/base'], 'saved value retained after re-render');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'feat/base');
    await s.close();
  });

  test('自定义通配加入保护目标：去重、保存 PUT 含 protectedTargets 且回显保留', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'dark', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: ['main', 'feat/base', 'release-1'], gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    const trigger = page.locator('#dcp-protected-trigger');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'main, release*');
    assert.equal(
      await page.locator('#dcp-protected-custom').getAttribute('placeholder'),
      '精确分支名或以 * 结尾的前缀，如 hotfix-*'
    );
    assert.equal(
      (await page.locator('#dcp-protected-format').textContent()).trim(),
      '只支持精确分支名或以 * 结尾的前缀'
    );
    // 加一条自定义通配
    await page.locator('#dcp-protected-custom').fill('hotfix-*');
    await page.locator('#dcp-protected-add').click();
    await page.waitForFunction(() => document.activeElement?.id === 'dcp-protected-custom', null, { timeout: 4000 });
    assert.equal(await page.locator('#dcp-protected-custom').inputValue(), '', 'custom input cleared after add');
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'main +2', '3 items summarized');

    // 再加一次同样的通配：去重不增项
    await page.locator('#dcp-protected-custom').fill('  hotfix-*  ');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'dcp-protected-custom', null, { timeout: 4000 });
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'main +2');

    // 展开菜单：自定义通配作为已选项可见
    await trigger.click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    const custom = page.locator('.stand-select-menu .stand-select-item[data-value="hotfix-*"]');
    assert.equal(await custom.count(), 1);
    assert.equal(await custom.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Escape');

    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.deepEqual(putLog[0].protectedTargets, ['main', 'release*', 'hotfix-*']);
    assert.deepEqual(Object.keys(putLog[0]).sort(), ['acceptCheck', 'developmentLine', 'expectedVersion', 'integrationLine', 'mode', 'protectedTargets']);
    assert.equal(putLog[0].developmentLine, 'feat/base');
    assert.equal(putLog[0].integrationLine, 'feat/base');
    assert.deepEqual(policy.protectedTargets, ['main', 'release*', 'hotfix-*']);
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), 'main +2', 'echo retained after save');
    await s.close();
  });

  test('保护目标清单为空：面板显示未保护说明，保存 PUT protectedTargets 为空数组', async () => {
    const policy = makePolicy();
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: { '/api/projects': { body: { projects: PROJECTS } } },
    });
    const { putLog } = await stubDeliveryConfig(s.page, policy, {
      branches: ['main', 'feat/base', 'release-1'], gateCandidates: [],
    });
    await s.boot();
    const { page } = s;
    await openPanel(page);

    assert.equal(await page.locator('#dcp-protected-empty-note').isVisible(), false, 'not empty initially');
    const trigger = page.locator('#dcp-protected-trigger');
    await trigger.click();
    await page.waitForSelector('.stand-select-menu[role="listbox"]', { state: 'visible', timeout: 4000 });
    await page.locator('.stand-select-menu .stand-select-clear').click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelector('#dcp-protected-empty-note')?.getClientRects().length > 0,
      null, { timeout: 4000 }
    );
    assert.equal(
      (await page.locator('#dcp-protected-empty-note').textContent()).trim(),
      '未保护任何目标：所有目标都按模式自动合入'
    );
    assert.equal((await trigger.locator('.stand-select-val').textContent()).trim(), '选择保护目标');

    await page.locator('#dcp-save').click();
    await page.waitForFunction(
      () => document.querySelector('#dcp-save')?.textContent === '保存' && !document.querySelector('#dcp-reject'),
      null, { timeout: 8000 }
    );
    assert.equal(putLog.length, 1);
    assert.deepEqual(putLog[0].protectedTargets, []);
    assert.deepEqual(Object.keys(putLog[0]).sort(), ['acceptCheck', 'developmentLine', 'expectedVersion', 'integrationLine', 'mode', 'protectedTargets']);
    assert.deepEqual(policy.protectedTargets, []);
    assert.equal(await page.locator('#dcp-protected-empty-note').isVisible(), true, 'echo keeps empty note after save');
    await s.close();
  });

  test('Git 候选/证据视图独立挂载：真实 change 渲染，返回键收场', async () => {
    const s = await createSession(browser, {
      width: 1440, height: 900, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: {
        '/api/projects': { body: { projects: PROJECTS } },
        '/api/projects/stand/changes': { body: { baselineRef: 'refs/heads/feat/base', changes: [REAL_CHANGE] } },
      },
    });
    await s.boot();
    const { page } = s;
    await page.waitForSelector('#activity-bar', { state: 'attached' });
    await page.evaluate(async () => { (await import('/js/projectTab.js')).openProjectsTab(); });
    await page.waitForSelector('#delivery-config-panel', { state: 'visible' });

    await page.evaluate(async () => {
      const pane = document.querySelector('.canvas-tab-pane[data-tab-id="projects"]');
      (await import('/js/gitEvidenceView.js')).openGitEvidenceView(pane, 'stand', { changeId: 'chg-adc0a30b' });
    });
    await page.waitForSelector('.cq-git-host .cq-view', { state: 'visible', timeout: 8000 });
    await page.waitForSelector('.cq-cand-pill.active', { state: 'visible', timeout: 8000 });
    assert.ok((await page.locator('.cq-cand-pill').textContent()).includes('chg-adc0a30b'));
    assert.equal(await page.locator('.cq-ev-tab').count(), 3, 'scenario/test/run evidence tabs');
    // 配置面板在 git 视图打开时被 CSS 隐藏
    const topHostHidden = await page.evaluate(() => {
      const el = document.querySelector('.team-scroll[data-cq-tab="git"] > .cq-top-host');
      return el ? getComputedStyle(el).display === 'none' : false;
    });
    assert.equal(topHostHidden, true, 'config panel hidden while git evidence view open');

    await page.locator('#cq-git-back').click();
    await page.waitForSelector('.cq-git-host', { state: 'detached', timeout: 8000 });
    assert.equal(await page.locator('#delivery-config-panel').isVisible(), true, 'config panel back after closing git view');
    await s.close();
  });
