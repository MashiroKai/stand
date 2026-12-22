// mobile-panel-polish-5858.spec.mjs — 台账 #5858（手机端群聊与联系人面板五处 + BOT
// 无边框标注自动化检查）的验收钉（真页面 + 真模块图 + 真 CSS 计算值）。
//
// 作者令（2026-12-22，五张 iPhone 实拍 IMG_2845..2849）要点：
//   ① 联系人面板缩进/对齐统一到 stand 面板设计刻度（同一左基准线、行高一致）；
//   ② 群资料页占位功能：不能接真后端的移除（「消息免打扰 · 待服务端」整行删）；
//   ③ BOT（及群主）标注 = 无边框 pill（背景+文字色，禁 border/outline），全站
//     找出带边框实例改掉 + **自动化检查**钉住回归；
//   ④ 标注排版：头像行里「群主」「Bot」标定位/换行/被裁/与头像叠 —— 修正；
//   ⑤ 气泡回归：「一开始进去正常，然后再看就变成绿色气泡了」—— 群 Bot 代发行
//     带 ours 显式标记后重渲染翻绿（resolveOut ①腿优先级盖过②腿 senderBot 短路）。
//
// 判据（二值，真渲染器 + getComputedStyle）：
//   F1 ⑤回归   群 conv + `senderBot` 行，即使带 `ours:true` 显式标记 ⇒ 气泡仍
//             `.theirs`（对方白 = --color-bubble-ai 计算值）；群内**人类** self 行
//             （无 senderBot）不受影响仍我方绿；direct + senderBot 守卫不波及（仍绿）。
//   F2 ③无边框 标注类注册表 `.fm-role-tag` / `.fm-role-tag-pending` / `.fm-msg-bot-tag`
//             / `.fm-gs-mem .fm-gs-bot-flag` / footer Bot 身件 `.duration-badge >
//             .fm-msg-agent-bot`（内含 `.bot-identity-pill` 单点）—— computed
//             border{Top,Right,Bottom,Left}Width 全 0 且 outlineStyle none。
//   F3 ④成员格 `.fm-gs-mem .fm-member-name` maxWidth = 网格列宽 40px；长名（超出
//             40px）不把格撑宽（offsetWidth 恒 40 = 同行不右移）；Bot 标注 pill
//             几何不越出本格（不再叠到相邻 + 圆钮）。
//   F4 ①同刻度 390 手机层：`.fm-nf-entry`（新的朋友/设备/Bot/发起群聊入口）与
//             `.fm-row` 同 min-height（--mrow=44px）、同横向 padding、头像/图标列
//             同一左基准线；`.fm-req-group` 小标题左缘 = 行 padding 同刻度。
//   F5 ②退役   friendGroups.js 源零「muted-pending / pendingServer / muteLabel」
//             残留（node 侧静态读数）。
//
// Run: node tests/mobile-panel-polish-5858.spec.mjs            （退出码 0 = 全绿）
//      node tests/mobile-panel-polish-5858.spec.mjs --json     （机器可读读数）
//      node tests/mobile-panel-polish-5858.spec.mjs --shots <dir>
//        （追加产出 390 宽亮/暗样张：联系人面板 / 群资料成员格 / 群聊气泡，
//          文件名 5858-<face>-<theme>.png）

import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootChat, historyFixture, WEB } from './_chat-face-harness.mjs';

const JSON_OUT = process.argv.includes('--json');
const shotsIdx = process.argv.indexOf('--shots');
const SHOTS_DIR = shotsIdx >= 0 ? process.argv[shotsIdx + 1] : null;
let checks = 0;
let failures = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  if (!cond) failures++;
  if (!JSON_OUT) console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

// 颜色通道读数（bubble-side-color.spec 同款）：气泡底 = 令牌经 color-mix α0.97 的
// color(srgb …) 形态，与探针读数（rgb 形态）字符串不等 —— 归因比较走通道值（容差 3）。
function parseColor(s) {
  const m = String(s).match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(/[,/\s]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2] };
  }
  const c = String(s).match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
  if (c) {
    return { r: Math.round(Number(c[1]) * 255), g: Math.round(Number(c[2]) * 255), b: Math.round(Number(c[3]) * 255) };
  }
  return null;
}
const near = (a, b, tol = 3) => !!a && !!b
  && Math.abs(a.r - b.r) <= tol && Math.abs(a.g - b.g) <= tol && Math.abs(a.b - b.b) <= tol;

// ── F5 ②占位退役（node 侧静态读数，零浏览器依赖）────────────────────────────
{
  const src = readFileSync(join(WEB, 'js', 'friendGroups.js'), 'utf8');
  const leftovers = ['muted-pending', 'pendingServer', 'fm-gs-pending-hint', 'fm-gs-mute-ctl', "t('profile.muteLabel')"]
    .filter((k) => src.includes(k));
  ok('F5 群资料页「消息免打扰 · 待服务端」占位行零残留', leftovers.length === 0, leftovers.join(', ') || 'clean');
}

// ── 页内夹具：F1 气泡 / F2 标注注册表 / F3 成员格 / F4 联系人同刻度 ──────────
async function buildFixtures(page) {
  return page.evaluate(async () => {
    const out = { errors: [], f1: null, f2: null, f3: null, f4: null };
    const cs = (el) => getComputedStyle(el);
    const bordersOf = (el) => {
      const s = cs(el);
      return {
        top: s.borderTopWidth, right: s.borderRightWidth,
        bottom: s.borderBottomWidth, left: s.borderLeftWidth,
        outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth,
      };
    };
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { left: +r.left.toFixed(2), right: +r.right.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) };
    };

    // ── F1 ⑤气泡回归（真渲染器 messages.js bubbleEl）───────────────────────
    try {
      const msg = await import('/js/messages.js');
      const host = document.createElement('div');
      host.id = 'fixture-5858-bubbles';
      document.body.appendChild(host);
      const group = { id: 'g-5858', kind: 'group', title: '群聊甲', members: [{ userId: 'friend-1', name: '群友乙' }] };
      const direct = { id: 'c-5858', kind: 'direct', friend: { userId: 'friend-1', name: '好友甲' } };
      // 回归原象：群 Bot 代发行 + **ours=true 显式标记**（事件腿/认领腿旧形态污染）
      const botRow = { id: 'b1', body: '夹具·群 Bot 代发（带 ours 污染标记）', senderId: 'me', ours: true, createdAt: Date.now(), senderBot: { id: 'bot-fixture', name: 'Auto', owner: { userId: 'me' } } };
      const humanRow = { id: 'h1', body: '夹具·群内人类本人所发', senderId: 'me', ours: true, createdAt: Date.now() };
      const directBotRow = { id: 'db1', body: '夹具·直聊 Agent 代发（守卫不波及）', senderId: 'me', ours: true, createdAt: Date.now(), senderBot: { id: 'bot-fixture', name: 'Auto', owner: { userId: 'me' } } };
      const faces = [
        ['group-bot-ours', group, botRow], ['group-human-ours', group, humanRow], ['direct-bot-ours', direct, directBotRow],
      ];
      const dump = [];
      for (const [face, conv, m] of faces) {
        const wrap = msg.bubbleEl(m, conv);
        wrap.dataset.fixtureFace = face;
        host.appendChild(wrap); // 🔴 先入 DOM 再取计算值（detached 节点 backgroundColor 读空串）
        const bubble = wrap.querySelector('.bubble');
        dump.push({ face, side: bubble.classList.contains('theirs') ? 'theirs' : 'ours', bg: cs(bubble).backgroundColor });
      }
      out.f1 = dump;
    } catch (e) { out.errors.push('F1: ' + e.message); }

    // ── F2 ③标注无边框注册表（真 CSS + 真组件）────────────────────────────
    try {
      const host = document.createElement('div');
      host.id = 'fixture-5858-tags';
      document.body.appendChild(host);
      const mk = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };
      // 真组件：footer Bot 身份件（messages.js fmFooterSpec 同一出口 entityAvatar.renderBotEntityPill）
      const ent = await import('/js/components/entityAvatar.js');
      const badgeHost = document.createElement('span');
      badgeHost.className = 'duration-badge';
      const agentBot = ent.renderBotEntityPill({ id: 'bot-fixture', name: 'Auto' }, { size: 16, variant: 'compact', className: 'fm-msg-agent-bot' });
      badgeHost.appendChild(agentBot);
      host.appendChild(badgeHost);
      // 真组件：Bot 身份 pill 单点（botIdentityPill.createBotIdentityPill）
      const bip = await import('/js/components/botIdentityPill.js');
      const realPill = bip.createBotIdentityPill({ id: 'bot-fixture', name: 'Auto' });
      host.appendChild(realPill);
      // 注册表：成员格标注（群主/管理员/待批准/Bot 旗）必须挂在 .fm-gs-mem 内（真实槽位）
      const cell = document.createElement('span');
      cell.className = 'fm-gs-mem';
      cell.appendChild(mk('fm-role-tag', '群主'));
      cell.appendChild(mk('fm-role-tag-pending', '待批准'));
      cell.appendChild(mk('fm-role-tag fm-gs-bot-flag', 'Bot'));
      host.appendChild(cell);
      const chatTagHost = document.createElement('div');
      chatTagHost.appendChild(mk('fm-msg-bot-tag', 'Bot'));
      host.appendChild(chatTagHost);
      out.f2 = {
        agentBot: bordersOf(agentBot),
        identityPill: bordersOf(agentBot.querySelector('.bot-identity-pill') || realPill),
        roleTag: bordersOf(cell.children[0]),
        roleTagPending: bordersOf(cell.children[1]),
        botFlag: bordersOf(cell.children[2]),
        msgBotTag: bordersOf(chatTagHost.children[0]),
      };
    } catch (e) { out.errors.push('F2: ' + e.message); }

    // ── F3 ④成员格几何（真实网格 + 长名夹具）──────────────────────────────
    try {
      const host = document.createElement('div');
      host.id = 'fixture-5858-grid';
      host.style.width = '390px';
      document.body.appendChild(host);
      const grid = document.createElement('div');
      grid.className = 'fm-gs-grid';
      host.appendChild(grid);
      const cellOf = (name, roleTag, botFlag) => {
        const cell = document.createElement(botFlag ? 'span' : 'button');
        cell.type = botFlag ? undefined : 'button';
        cell.className = 'fm-gs-mem' + (botFlag ? ' fm-gs-mem-bot' : '');
        const av = document.createElement('span');
        av.className = 'fm-gs-mem-avwrap';
        av.style.width = '40px'; av.style.height = '40px'; av.style.borderRadius = '50%';
        av.style.background = 'var(--avatar-bg)';
        cell.appendChild(av);
        const nm = document.createElement('span');
        nm.className = 'fm-member-name';
        nm.textContent = name;
        cell.appendChild(nm);
        if (roleTag) cell.appendChild(mkTag('fm-role-tag', roleTag));
        if (botFlag) cell.appendChild(mkTag('fm-role-tag fm-gs-bot-flag', 'Bot'));
        return cell;
      };
      const mkTag = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };
      const ownerCell = cellOf('Mashiro·测试超长名字不撑格', '群主', false);
      const botCell = cellOf('Auto·事件驱动型任务全链路测试助手', null, true);
      grid.appendChild(ownerCell);
      grid.appendChild(botCell);
      const ownerName = ownerCell.querySelector('.fm-member-name');
      const ownerTag = ownerCell.querySelector('.fm-role-tag');
      const botFlag = botCell.querySelector('.fm-gs-bot-flag');
      out.f3 = {
        ownerCell: rectOf(ownerCell),
        botCell: rectOf(botCell),
        nameMaxWidth: cs(ownerName).maxWidth,
        tagMaxWidth: cs(ownerTag).maxWidth,
        ownerTagRect: rectOf(ownerTag),
        botFlagRect: rectOf(botFlag),
        botFlagBorders: bordersOf(botFlag),
      };
    } catch (e) { out.errors.push('F3: ' + e.message); }

    // ── F4 ①联系人面板同刻度（390 手机层真规则）──────────────────────────
    try {
      const host = document.createElement('div');
      host.id = 'fixture-5858-contacts';
      host.style.width = '390px';
      document.body.appendChild(host);
      const row = document.createElement('div');
      row.className = 'fm-row';
      const rowAv = document.createElement('div');
      rowAv.className = 'fm-avatar fm-avatar-36';
      row.appendChild(rowAv);
      row.appendChild(Object.assign(document.createElement('div'), { className: 'fm-row-meta', innerHTML: '<div class="fm-row-name">夹具好友</div>' }));
      const entry = document.createElement('div');
      entry.className = 'fm-nf-entry';
      const entryIcon = document.createElement('span');
      entryIcon.className = 'fm-nf-icon';
      entry.appendChild(entryIcon);
      entry.appendChild(Object.assign(document.createElement('span'), { className: 'fm-nf-label', textContent: '新的朋友' }));
      const heading = document.createElement('div');
      heading.className = 'fm-req-group fm-friends-heading';
      heading.textContent = '好友 (10)';
      host.appendChild(entry);
      host.appendChild(row);
      host.appendChild(heading);
      out.f4 = {
        mobileLayer: document.body.classList.contains('mobile-layer'),
        rowMinHeight: cs(row).minHeight,
        entryMinHeight: cs(entry).minHeight,
        rowPadLeft: cs(row).paddingLeft,
        entryPadLeft: cs(entry).paddingLeft,
        rowAvatarLeft: rectOf(rowAv).left,
        entryIconLeft: rectOf(entryIcon).left,
        headingMarginLeft: cs(heading).marginLeft,
      };
    } catch (e) { out.errors.push('F4: ' + e.message); }

    return out;
  });
}

// ── 样张夹具（--shots 模式：390 宽亮/暗，可读面板形态）───────────────────────
async function buildShots(page) {
  await page.evaluate(async () => {
    const msg = await import('/js/messages.js');
    const host = document.createElement('div');
    host.id = 'fixture-5858-shots';
    host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;padding:12px 0;background:var(--color-bg,#f5f6f8);';
    document.body.appendChild(host);
    const h = (text) => {
      const s = document.createElement('div');
      s.style.cssText = 'font-size:12px;color:var(--color-text-muted,#888);margin:10px 12px 4px;';
      s.textContent = text;
      return s;
    };
    // ① 联系人面板段
    host.appendChild(h('① 联系人面板（同刻度：入口行 = 列表行 = 44px / 左基准线一致）'));
    const contacts = document.createElement('div');
    contacts.id = 'shot-contacts';
    const entryOf = (icon, label, extra) => {
      const e = document.createElement('div');
      e.className = 'fm-nf-entry';
      const i = document.createElement('span');
      i.className = 'fm-nf-icon';
      i.innerHTML = `<i data-lucide="${icon}"></i>`;
      e.appendChild(i);
      e.appendChild(Object.assign(document.createElement('span'), { className: 'fm-nf-label', textContent: label }));
      if (extra) e.appendChild(Object.assign(document.createElement('span'), { className: 'fm-row-badge', textContent: extra }));
      const ch = document.createElement('span');
      ch.className = 'fm-nf-chevron';
      ch.innerHTML = '<i data-lucide="chevron-down"></i>';
      e.appendChild(ch);
      return e;
    };
    contacts.appendChild(entryOf('user-plus', '新的朋友', '2'));
    contacts.appendChild(entryOf('monitor-smartphone', '设备 (5)'));
    contacts.appendChild(entryOf('bot', 'Bot (10)'));
    for (const [name, sub, selected] of [['Lean', '0 个插件', true], ['Auto', '3 个插件', false], ['Runner', '1 个插件', false]]) {
      const r = document.createElement('div');
      r.className = 'fm-row fm-friend-row fm-bot-row';
      if (selected) r.setAttribute('aria-selected', 'true');
      r.innerHTML = `<div class="fm-avatar fm-avatar-36">${name[0]}</div>`
        + `<div class="fm-row-meta"><div class="fm-bot-title-row"><div class="fm-row-name">${name}</div></div><div class="fm-row-sub">${sub}</div></div>`;
      contacts.appendChild(r);
    }
    const entryG = entryOf('users', '发起群聊');
    contacts.appendChild(entryG);
    const heading = document.createElement('div');
    heading.className = 'fm-req-group fm-friends-heading';
    heading.textContent = '好友 (10)';
    contacts.appendChild(heading);
    for (const name of ['群友乙', '群友丙', '群友丁']) {
      const r = document.createElement('div');
      r.className = 'fm-row fm-friend-row';
      r.innerHTML = `<div class="fm-avatar fm-avatar-36">${name[0]}</div><div class="fm-row-meta"><div class="fm-row-name">${name}</div></div>`;
      contacts.appendChild(r);
    }
    host.appendChild(contacts);
    // ③④ 群资料成员格段
    host.appendChild(h('③④ 群资料·成员格（群主/Bot 标注 = 无边框 pill，名字列宽 = 列宽）'));
    const membersCard = document.createElement('div');
    membersCard.className = 'fm-gs-members';
    membersCard.style.cssText = 'margin:0 12px;border-radius:12px;background:var(--color-surface,#fff);padding:8px;';
    const grid = document.createElement('div');
    grid.className = 'fm-gs-grid';
    const cellOf = (name, tags, isBot) => {
      const cell = document.createElement(isBot ? 'span' : 'button');
      if (!isBot) cell.type = 'button';
      cell.className = 'fm-gs-mem' + (isBot ? ' fm-gs-mem-bot' : '');
      const av = document.createElement('span');
      av.className = 'fm-gs-mem-avwrap';
      av.style.cssText = 'width:40px;height:40px;border-radius:50%;background:var(--avatar-bg,#d8d9dd);display:inline-flex;align-items:center;justify-content:center;font-size:15px;';
      av.textContent = name[0];
      cell.appendChild(av);
      cell.appendChild(Object.assign(document.createElement('span'), { className: 'fm-member-name', textContent: name }));
      for (const t of tags) cell.appendChild(Object.assign(document.createElement('span'), { className: t, textContent: t.includes('bot-flag') ? 'Bot' : (t.includes('pending') ? '待批准' : '群主') }));
      return cell;
    };
    grid.appendChild(cellOf('Mashiro', ['fm-role-tag'], false));
    grid.appendChild(cellOf('群友乙', [], false));
    grid.appendChild(cellOf('Auto', ['fm-role-tag fm-gs-bot-flag'], true));
    grid.appendChild(cellOf('Watchdog', ['fm-role-tag fm-gs-bot-flag'], true));
    membersCard.appendChild(grid);
    host.appendChild(membersCard);
    // ⑤ 群聊气泡段（Bot 代发白 / 人类绿 / footer Bot 身份件无边框）
    host.appendChild(h('⑤ 群聊气泡（Bot 代发 = 对方白；人类本人 = 我方绿；footer Bot 身份件无边框）'));
    const bubbles = document.createElement('div');
    bubbles.id = 'shot-bubbles';
    bubbles.style.cssText = 'margin:0 12px;display:flex;flex-direction:column;gap:10px;';
    const group = { id: 'g-shot', kind: 'group', title: 'nebflow!!!', members: [{ userId: 'friend-1', name: '群友乙' }] };
    const rows = [
      { id: 's1', body: '这是 Agent 代发的回复，应为对方视角白色气泡（带 ours 污染标记也不翻绿）。', senderId: 'me', ours: true, createdAt: Date.now() - 60000, senderBot: { id: 'bot-fixture', name: 'Auto', owner: { userId: 'me' } } },
      { id: 's2', body: '这是我本人发的消息，我方绿色。', senderId: 'me', ours: true, createdAt: Date.now() - 30000 },
      { id: 's3', body: '这是群友发来的消息，白色。', senderId: 'friend-1', createdAt: Date.now() },
    ];
    for (const m of rows) bubbles.appendChild(msg.bubbleEl(m, group));
    host.appendChild(bubbles);
    try {
      const mod = await import('/js/vendor/lucide.min.js').catch(() => null);
      void mod;
    } catch { /* 图标加载失败不影响样张 */ }
    if (window.lucide?.createIcons) window.lucide.createIcons();
  });
  await page.waitForTimeout(400);
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
const browser = await chromium.launch();
{
  // 断言腿：390 手机层（matchMedia max-width:768px ⇒ body.mobile-layer 自动激活）
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  await bootChat(page, { history: historyFixture(2) });
  await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 })
    .catch(() => {});
  const f = await buildFixtures(page);
  for (const e of f.errors) ok('夹具渲染', false, e);

  // F1 ⑤气泡回归
  if (f.f1) {
    const find = (face) => f.f1.find((d) => d.face === face);
    const theirsCss = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--color-bubble-ai').trim();
      document.body.appendChild(probe);
      const v = getComputedStyle(probe).color;
      probe.remove();
      return v;
    });
    const oursCss = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--color-bubble-user').trim();
      document.body.appendChild(probe);
      const v = getComputedStyle(probe).color;
      probe.remove();
      return v;
    });
    const b1 = find('group-bot-ours');
    ok('F1a 群 Bot 代发行 + ours=true 污染标记 ⇒ 仍对方白（⑤回归钉）',
      !!b1 && b1.side === 'theirs' && near(parseColor(b1.bg), parseColor(theirsCss)),
      b1 ? `side=${b1.side} bg=${b1.bg} 期望 ${theirsCss}` : '未渲染');
    const b2 = find('group-human-ours');
    ok('F1b 群内人类本人（无 senderBot）⇒ 仍我方绿（不误伤）',
      !!b2 && b2.side === 'ours' && near(parseColor(b2.bg), parseColor(oursCss)),
      b2 ? `side=${b2.side} bg=${b2.bg} 期望 ${oursCss}` : '未渲染');
    const b3 = find('direct-bot-ours');
    ok('F1c 直聊 Agent 代发（守卫只限群）⇒ 仍我方绿（不误伤）',
      !!b3 && b3.side === 'ours' && near(parseColor(b3.bg), parseColor(oursCss)),
      b3 ? `side=${b3.side} bg=${b3.bg} 期望 ${oursCss}` : '未渲染');
  }

  // F2 ③标注无边框
  if (f.f2) {
    const borderless = (b) => ['top', 'right', 'bottom', 'left'].every((k) => b[k] === '0px')
      && (b.outlineStyle === 'none' || b.outlineWidth === '0px');
    for (const [name, b] of Object.entries(f.f2)) {
      ok(`F2 ${name} computed border 全 0 且 outline none（③）`, borderless(b), JSON.stringify(b));
    }
  }

  // F3 ④成员格几何
  if (f.f3) {
    ok('F3a 名字列 maxWidth = 网格列宽 40px（④）', f.f3.nameMaxWidth === '40px', `实测 ${f.f3.nameMaxWidth}`);
    ok('F3b 标注列 maxWidth = 40px（防溢出）', f.f3.tagMaxWidth === '40px', `实测 ${f.f3.tagMaxWidth}`);
    ok('F3c 长名成员格 offsetWidth 恒 40（不撑宽 = 同行不右移）',
      f.f3.ownerCell.width <= 40.5, `实测 ${f.f3.ownerCell.width}`);
    ok('F3d Bot 格 offsetWidth 恒 40', f.f3.botCell.width <= 40.5, `实测 ${f.f3.botCell.width}`);
    ok('F3e Bot 标注 pill 不越出本格（不再叠到相邻 + 圆钮）',
      f.f3.botFlagRect.left >= f.f3.botCell.left - 0.5 && f.f3.botFlagRect.right <= f.f3.botCell.right + 0.5,
      `pill ${JSON.stringify(f.f3.botFlagRect)} vs cell ${JSON.stringify(f.f3.botCell)}`);
    ok('F3f 群主标注 pill 不越出本格',
      f.f3.ownerTagRect.left >= f.f3.ownerCell.left - 0.5 && f.f3.ownerTagRect.right <= f.f3.ownerCell.right + 0.5,
      `pill ${JSON.stringify(f.f3.ownerTagRect)} vs cell ${JSON.stringify(f.f3.ownerCell)}`);
  }

  // F4 ①联系人同刻度
  if (f.f4) {
    ok('F4-0 手机层已激活（390px）', f.f4.mobileLayer === true, String(f.f4.mobileLayer));
    ok('F4a .fm-row min-height = 44px（--mrow）', f.f4.rowMinHeight === '44px', `实测 ${f.f4.rowMinHeight}`);
    ok('F4b .fm-nf-entry min-height = 44px（①行高一致）', f.f4.entryMinHeight === '44px', `实测 ${f.f4.entryMinHeight}`);
    ok('F4c 入口行与列表行同横向 padding', f.f4.rowPadLeft === f.f4.entryPadLeft,
      `row=${f.f4.rowPadLeft} entry=${f.f4.entryPadLeft}`);
    ok('F4d 图标列与头像列同一左基准线', Math.abs(f.f4.rowAvatarLeft - f.f4.entryIconLeft) <= 0.5,
      `avatar=${f.f4.rowAvatarLeft} icon=${f.f4.entryIconLeft}`);
    ok('F4e 分组小标题左缘 = 行 padding 同刻度', f.f4.headingMarginLeft === f.f4.rowPadLeft,
      `heading=${f.f4.headingMarginLeft} rowPad=${f.f4.rowPadLeft}`);
  }

  ok('零 pageerror', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' / '));

  // 样张腿（同页 390 亮/暗各一套）
  if (SHOTS_DIR) {
    await buildShots(page);
    const host = page.locator('#fixture-5858-shots');
    await host.screenshot({ path: join(SHOTS_DIR, '5858-panel-light.png') });
    ok('样张 5858-panel-light.png 已产出', true, join(SHOTS_DIR, '5858-panel-light.png'));
    await ctx.close();

    const ctxD = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    const pageD = await ctxD.newPage();
    await bootChat(pageD, { history: historyFixture(2) });
    await pageD.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 })
      .catch(() => {});
    await buildShots(pageD);
    await pageD.locator('#fixture-5858-shots').screenshot({ path: join(SHOTS_DIR, '5858-panel-dark.png') });
    ok('样张 5858-panel-dark.png 已产出', true, join(SHOTS_DIR, '5858-panel-dark.png'));
    await ctxD.close();
  } else {
    await ctx.close();
  }
}
await browser.close();

if (JSON_OUT) console.log(JSON.stringify({ checks, failures }, null, 2));
else console.log(`\nmobile-panel-polish-5858: ${checks} checks, ${failures} failures.`);
process.exit(failures === 0 ? 0 : 1);
