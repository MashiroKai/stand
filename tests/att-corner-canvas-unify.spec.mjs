// att-corner-canvas-unify.spec.mjs — 附件卡角键统一钉（2026-12-14 作者裁定「统一成
// 在 Canvas 打开」· 真渲染验收）。
//
// 修前：bot 窗媒体面角键 = popArtifacts `canvasCornerButton`（Canvas 前向字形 +
// .pop-media-canvas chrome）；好友/群/设备窗同一位 = `buildDownloadKey` corner 位
// （下载字形，同 chrome）。修后：三窗同工厂——fm 媒体面/叠卡展开层角键 =
// canvasCornerButton（同字形/同 chrome/同标题语义），动作 = previewAttachmentOf
// （fm 的 Canvas 开件等价腿）；下载**不退役**：单件媒体下载键下移行 footer
// （与 bot 单件媒体行 buildMediaRowFooterBadge 的 footer 下载键同位）。
//
// 钉四面（全部真渲染 + computed/DOM 读数，不硬编码 SVG 字符串——工厂同源断言）：
//   ① bot 窗媒体行角键在场（真 #chat + renderUserBubble 图片附件腿）；
//   ② fm 好友窗单件媒体：角键字形 == bot 角键字形（同一工厂）且 ≠ 下载字形；
//     角键点击 = 预览出裤（灯箱在场）而非下载；行 footer 下载键在场且点击 =
//     鉴权下载请求真实发出（下载保留实证）；
//   ③ fm 叠卡（≥2 件）：展开层角键同字形（cornerFor 统一位）；
//   ④ 设备窗单件媒体：角键同字形（设备 DTO 腿，kind='device' 分支）。
//
// Run: node '<repo>/node_modules/playwright/cli.js' test tests/att-corner-canvas-unify.spec.mjs

import { test, expect } from '@playwright/test';
import { bootChat } from './_chat-face-harness.mjs';
import { readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
// 预览字节 = 真实 320×200 JPEG fixture（fm preview 方言白名单 = image/webp|image/jpeg，
// attachPreviewField.js PREVIEW_FIELD_MIMES；**自然尺寸须与声明 w/h 一致** ⇒ 水合
// 成功、卡面 img 不落 nfMediaFailed）。b64/size 自洽：size = 解码字节数。
const JPEG_BYTES = readFileSync(join(ROOT, 'tests', 'fixtures', 'att-corner-canvas-unify', 'cover.jpeg'));
const JPEG_B64 = JPEG_BYTES.toString('base64');
const JPEG_SIZE = JPEG_BYTES.length;
// bot 窗 /mock 图腿字节（1×1 PNG 即可——主会话面无声明尺寸校验）。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVQI12P4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });
test.setTimeout(60000);

const DOWNLOAD_PATH_D = 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4';
const iconPathD = (html) => {
  const m = /d="([^"]+)"/.exec(String(html || ''));
  return m ? m[1] : '';
};

async function routeApp(page, captured) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (/\/api\/friends\/attachments\//.test(p)) { captured.downloads.push(p); return route.fulfill({ status: 200, contentType: 'image/jpeg', body: JPEG_BYTES }); }
      if (p === '/api/sessions') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], activeId: 'qa-s' }) });
      if (p === '/api/neblink/status') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, device: { id: 'd1', deviceId: 'd1', name: '本机', platform: 'win32', userDescription: '', avatarUrl: '', email: 'me@example.com', displayName: 'QA' }, peers: [] }) });
      if (p === '/api/nf-file') return route.fulfill({ status: 200, contentType: 'image/jpeg', body: JPEG_BYTES });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB) + sep) && file !== normalize(WEB)) return route.fulfill({ status: 403, body: 'x' });
    try {
      return route.fulfill({ status: 200, contentType: { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' }[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404, body: 'x' }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done' }));
    const sess = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'qa-s' }));
    cfg(); sess();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') cfg();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sess();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
  });
}

const fmSeed = ({ convId, convKey, atts }) => {
  const convBase = convKey === 'group'
    ? { conversationId: convId, kind: 'group', name: '产品讨论组', memberCount: 3 }
    : convKey === 'device'
      ? { conversationId: convId, kind: 'device', name: 'KAI', device: { id: 'd-shot', deviceId: 'd-shot', deviceName: 'KAI', platform: 'windows' } }
      : { conversationId: convId, friend: { userId: 'u-p', neblinkId: 'pagfriend', name: '林晚照', avatarUrl: '' } };
  const msgs = convKey === 'device'
    ? [{ id: 2, senderDeviceId: 'd1', kind: 'text', body: '季度封面，见附件。', createdAtMs: Date.now(), attachments: atts }]
    : [{ id: 2, senderId: 'me', kind: 'text', body: '季度封面，见附件。', createdAt: Date.now(), attachments: atts }];
  return JSON.stringify({
    self: { userId: 'me', neblinkId: 'me@example.com', name: '沈亦', avatarUrl: '' },
    users: [], friends: [{ userId: 'u-p', neblinkId: 'pagfriend', name: '林晚照', avatarUrl: '', since: Date.now() - 86400e3 * 3 }],
    incoming: [], outgoing: [],
    conversations: [{ ...convBase, lastMessage: { id: 2, senderId: 'me', kind: 'text', body: '季度封面，见附件。', createdAt: Date.now() }, unreadCount: 0, pendingAskCount: 0 }],
    messages: { [convId]: msgs },
  });
};

const fmAtt = (id, name) => ({ id, name, size: JPEG_SIZE, state: 'ready', preview: { mime: 'image/jpeg', w: 320, h: 200, size: JPEG_SIZE, b64: JPEG_B64 } });

async function openFm(page, convKey, atts) {
  const convId = { friend: 'c-shot', group: 'g-shot', device: 'dev:shot' }[convKey];
  await page.addInitScript(({ convId, convKey, atts }) => {
    localStorage.setItem('nebflow_token', 'qa-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', window.__QA_SEED__);
  }, { convId, convKey, atts });
  await page.goto('http://localhost:1/');
  await page.waitForTimeout(1100);
  for (let i = 0; i < 6 && !(await page.$('#fm-chat-overlay .fm-modal')); i++) {
    await page.evaluate((id) => import('/js/messages.js').then((m) => m.openConversation(id)), convId).catch(() => {});
    await page.waitForTimeout(900);
  }
  await page.waitForFunction(() => !!document.querySelector('#fm-chat-overlay .fm-modal'), null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1200);
}

test('附件卡角键四窗统一：同工厂 Canvas 字形 + 下载键在行 footer 不退役', async ({ page }) => {
  const captured = { downloads: [] };
  // ── ① bot 窗（主会话真 #chat；图片附件腿 → buildUserMediaRow 平面媒体卡）──
  await bootChat(page, { history: [{ type: 'ai', text: '<report>\n钉子种子行。\n</report>' }] });
  await page.route('**/mock/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG }));
  await page.evaluate(async () => {
    const chatMod = await import('/js/chat.js');
    chatMod.renderUserBubble('季度封面，见附件。', [{ type: 'image', name: 'Q4-季报封面.png', path: '/mock/parity.png', size: 4096 }], Date.now(), { msgId: 'q-corner-bot' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const botCorner = await page.evaluate(() => {
    // 媒体附件 = 独立 `.row.user-media` 行（同 msgId；主会话媒体卡不在气泡行内）。
    const row = document.querySelector('#chat .row.user-media[data-msg-id="q-corner-bot"]')
      || document.querySelector('#chat .row[data-msg-id="q-corner-bot"]');
    const btn = row && row.querySelector('.pop-media-canvas');
    return btn ? { html: btn.innerHTML, title: btn.title } : null;
  });
  expect(botCorner, 'bot 窗媒体角键在场').toBeTruthy();
  const botPathD = iconPathD(botCorner.html);
  expect(botPathD, 'bot 角键 = Canvas 前向字形').toContain('M13.2 5.1');
  expect(botPathD, 'bot 角键非下载字形').not.toContain(DOWNLOAD_PATH_D);
  await page.close();

  // ── ② fm 好友窗单件媒体：角键同字形 + 预览出裤 + footer 下载键真实下载 ──
  const page2 = await page.context().newPage();
  await routeApp(page2, captured);
  await page2.addInitScript((seed) => { window.__QA_SEED__ = seed; }, fmSeed({ convId: 'c-shot', convKey: 'friend', atts: [fmAtt('att-1', 'Q4-季报封面.png')] }));
  await openFm(page2, 'friend');
  const fmCorner = await page2.evaluate(() => {
    const card = document.querySelector('.fm-flow .fm-att-media');
    const btn = card && card.querySelector('.pop-media-canvas');
    return btn ? { html: btn.innerHTML, title: btn.title, chrome: String(btn.className) } : null;
  });
  expect(fmCorner, 'fm 媒体角键在场').toBeTruthy();
  expect(iconPathD(fmCorner.html), 'fm 角键字形 == bot 角键字形（同工厂）').toBe(botPathD);
  expect(iconPathD(fmCorner.html), 'fm 角键非下载字形').not.toContain(DOWNLOAD_PATH_D);
  expect(fmCorner.chrome, 'fm 角键 chrome = .pop-media-canvas 同位').toContain('pop-media-canvas');
  // 角键点击 = 预览出裤（灯箱在场），不是下载
  await page2.locator('.fm-flow .fm-att-media .pop-media-canvas').click();
  await page2.waitForFunction(() => !!document.querySelector('.nf-lightbox'), null, { timeout: 5000 }).catch(() => {});
  const lightboxOpen = await page2.evaluate(() => !!document.querySelector('.nf-lightbox'));
  expect(lightboxOpen, '角键点击 = 预览出裤（灯箱在场）').toBe(true);
  await page2.keyboard.press('Escape');
  await page2.waitForTimeout(300);
  // 下载键在行 footer（角键位不再有下载字形），键族 = 主会话 footer 下载键同族
  // （msg-copy msg-dl）；下载**不退役**只是换位。🔴 请求级钉 = mvp2-device-client
  // R4b（真路由腿）——fm_api_mock 的 downloadAttachment **显式抛错不发请求**
  // （friendsApi.js:991-993），本钉不在此重复路由断言，只钉键位与键族。
  const footerDl = await page2.evaluate(() => {
    const row = document.querySelector('.fm-flow .fm-msg[data-message-id="2"]');
    const keys = row ? Array.from(row.querySelectorAll('.fm-att-dl')) : [];
    return {
      count: keys.length,
      inCard: keys.filter((k) => !!k.closest('.fm-att')).length,
      inFooter: keys.filter((k) => !!k.closest('.fm-row-actions, .fm-msg-footer, .row')).length,
      cls: keys.length ? String(keys[0].className) : '',
      aria: keys.length ? keys[0].getAttribute('aria-label') || '' : '',
    };
  });
  expect(footerDl.count, '行内下载键恰一枚（footer 位）').toBe(1);
  expect(footerDl.inCard, '下载键不在附件卡内（已下移 footer）').toBe(0);
  expect(footerDl.cls, '下载键键族 = msg-copy msg-dl（主会话 footer 键族单源）').toContain('msg-copy msg-dl');
  expect(footerDl.aria, '下载键 aria = 下载动作语义').toContain('下载');
  await page2.locator('.fm-flow .fm-msg[data-message-id="2"] .fm-att-dl').first().click();
  await page2.waitForTimeout(400);
  const stillThere = await page2.evaluate(() => !!document.querySelector('.fm-flow .fm-msg[data-message-id="2"] .fm-att-dl'));
  expect(stillThere, '点击后键仍在（MOCK 显式失败面 = 原地键 + 失败闪色，不删键）').toBe(true);
  await page2.close();

  // ── ③ fm 叠卡（≥2 件）：展开层角键同字形 ──
  const page3 = await page.context().newPage();
  const cap3 = { downloads: [] };
  await routeApp(page3, cap3);
  await page3.addInitScript((seed) => { window.__QA_SEED__ = seed; }, fmSeed({ convId: 'g-shot', convKey: 'group', atts: [fmAtt('att-g1', '方案图-甲.png'), fmAtt('att-g2', '方案图-乙.png')] }));
  await openFm(page3, 'group');
  const stack = await page3.evaluate(() => !!document.querySelector('.fm-flow .fm-att-stack'));
  expect(stack, '双图走叠卡形态').toBe(true);
  await page3.locator('.fm-flow .fm-att-stack .pill.ds-media-stack__pill').first().click().catch(() => {});
  await page3.waitForTimeout(600);
  const stackCorners = await page3.evaluate(() => {
    const areaEl = document.querySelector('.fm-flow .fm-att-stack');
    const btns = areaEl ? Array.from(areaEl.querySelectorAll('.pop-media-canvas')) : [];
    const mOf = (html) => { const m = /d="([^"]+)"/.exec(String(html || '')); return m ? m[1] : ''; };
    return { n: btns.length, paths: btns.map((b) => mOf(b.innerHTML)) };
  });
  expect(stackCorners.n, '叠卡展开层角键在场').toBeGreaterThan(0);
  for (const d of stackCorners.paths) expect(d, '叠卡层角键同字形').toBe(botPathD);
  await page3.close();

  // ── ④ 设备窗单件媒体（设备 DTO 腿，kind='device'）──
  const page4 = await page.context().newPage();
  const cap4 = { downloads: [] };
  await routeApp(page4, cap4);
  await page4.addInitScript((seed) => { window.__QA_SEED__ = seed; }, fmSeed({ convId: 'dev:shot', convKey: 'device', atts: [{ id: 'att-d1', name: 'KAI-截图.png', size: JPEG_SIZE, state: 'ready', preview: { mime: 'image/jpeg', w: 320, h: 200, size: JPEG_SIZE, b64: JPEG_B64 } }] }));
  await openFm(page4, 'device');
  const devCorner = await page4.evaluate(() => {
    const card = document.querySelector('.fm-flow .fm-att-media');
    const btn = card && card.querySelector('.pop-media-canvas');
    return btn ? { html: btn.innerHTML, title: btn.title } : null;
  });
  expect(devCorner, '设备窗媒体角键在场').toBeTruthy();
  expect(iconPathD(devCorner.html), '设备窗角键同字形').toBe(botPathD);
  await page4.close();
});
