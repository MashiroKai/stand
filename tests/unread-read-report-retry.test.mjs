// 未读修复回归（作者 2026-12-23 22:11「读过的还是显示没读」）：
// ① 已读上报失败（网关 502 / relay 断）不再被 `.catch(() => {})` 吞掉——停泊 + 每拍
//    refreshConversations 重发，直到成功（修前一次 502 = 服务端基线不清 = 30s 轮询
//    角标原地复活，作者 21:32-22:12 同一会话重读 10 次的现场）。
// ② 已读游标取「窗口末条 ∨ 服务端行末条」的较大者（修前缓存窗落后时把游标报在旧
//    水位，服务端把新于它的消息永远计未读）。
// ③ REST 合并腿补上「窗开着 ⇒ 到即已读」不变量（修前只活在两条帧路径上）。
// 判据与内核全部**切片自源码**（本仓 test 范式，禁第二实现）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const base = new URL('../src/main/resources/web/js/', import.meta.url);
const src = await readFile(new URL('messages.js', base), 'utf8');

function slice(startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, `源码应含 ${startMarker}`);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, `源码应以 ${endMarker} 收尾`);
  return src.slice(a, b + endMarker.length);
}

// ── ① reportConversationRead / flushPendingReadReports：停泊-重发语义 ─────────
// 注意：pendingReadReports 是 const（vm 顶层 const 不落 sandbox 属性）⇒ 三个切片
// 必须**同一次** runInNewContext 求值（函数闭包共享同一绑定），并用 `this.__pending`
// 桥出断言面。
function loadReportHelpers({ failSet = null, failNext = null } = {}) {
  const code = [
    slice('const PENDING_READ_REPORTS_MAX', 'const pendingReadReports = new Map();'),
    slice('function sendReadReport(', '\n}\n'),
    slice('function reportConversationRead(', '\n}\n'),
    slice('function flushPendingReadReports(', '\n}\n'),
    'this.__pending = pendingReadReports;',
  ].join('\n');
  const calls = [];
  const ctx = {
    conversations: [],
    api: {
      markConversationRead: (convId, id) => {
        calls.push([convId, id]);
        const fail = failSet ? failSet.has(`${convId}:${id}`) : (failNext ? failNext() : false);
        return fail ? Promise.reject(new Error('502 upstream')) : Promise.resolve();
      },
    },
  };
  vm.runInNewContext(code, ctx);
  return { ctx, calls, pending: () => ctx.__pending };
}

/** vm  realm 里生的 Map/数组与宿主原型不同（strict deepEqual 按原型判等）⇒
 *  断言前把停泊 Map 的 entries 重建为宿主数组。 */
function entriesOf(m) {
  return Array.from(m, ([k, v]) => [k, v]);
}

test('reportConversationRead: 失败停泊，成功撤泊，同键水位只增不减', async () => {
  const { ctx, calls, pending } = loadReportHelpers({ failSet: new Set(['c1:5', 'c1:7']) });
  ctx.reportConversationRead('c1', 5); // 失败腿
  await Promise.resolve(); await Promise.resolve(); // 微任务排空
  assert.deepEqual(entriesOf(pending()), [['c1', 5]], '失败 ⇒ 停泊');
  ctx.reportConversationRead('c1', 5); // 同水位：已有 ≥ 停泊项在队 ⇒ 不重复发
  assert.equal(calls.length, 1, '同水位停泊在队 ⇒ 不重复发');
  ctx.reportConversationRead('c1', 7); // 更大水位覆盖停泊
  assert.deepEqual(pending().get('c1'), 7, '停泊水位升级');
  ctx.reportConversationRead('c2', 3); // 成功腿
  await Promise.resolve(); await Promise.resolve();
  assert.equal(pending().has('c2'), false, '成功 ⇒ 撤泊');
  assert.deepEqual(pending().get('c1'), 7, 'c2 的成功不得误撤 c1 的更大水位停泊');
});

test('reportConversationRead: 成功腿不撤「在飞期间新升级」的更大水位', async () => {
  let fail = true;
  const { ctx, pending } = loadReportHelpers({ failNext: () => fail });
  ctx.reportConversationRead('c1', 5);
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(pending().get('c1'), 5);
  fail = false;
  ctx.reportConversationRead('c1', 9); // 9 在飞；此前 5 的成功回调随后到达
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(pending().has('c1'), false, '9 成功 ⇒ 撤泊');
});

test('flushPendingReadReports: 停泊项逐个重发，游标升级到会话行末条', async () => {
  const failSet = new Set(['c1:5', 'c1:9']);
  const { ctx, calls, pending } = loadReportHelpers({ failSet });
  ctx.reportConversationRead('c1', 5);
  await Promise.resolve(); await Promise.resolve();
  calls.length = 0;
  ctx.conversations = [{ conversationId: 'c1', lastMessage: { id: 9 } }];
  ctx.flushPendingReadReports();
  assert.deepEqual(calls, [['c1', 9]], '重发时游标升级到行末条');
  assert.deepEqual(entriesOf(pending()), [['c1', 9]], '仍失败 ⇒ 保持停泊（升级后水位）');
  failSet.clear(); // 下一拍不再失败 ⇒ 重发成功 ⇒ 撤泊
  ctx.flushPendingReadReports();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(pending().size, 0, '重发成功 ⇒ 停泊清空');
});

test('flushPendingReadReports: 空停泊零动作；行缺席不误升级（原水位重发）', () => {
  const { ctx, calls } = loadReportHelpers({});
  ctx.flushPendingReadReports();
  assert.deepEqual(calls, [], '无停泊 ⇒ 零请求');
  ctx.__pending.set('c9', 3);
  ctx.flushPendingReadReports(); // c9 不在行册：target 停留 3，仍重发
  assert.deepEqual(calls, [['c9', 3]]);
});

// ── ② markConvRead：游标 = max(窗口末条, 行末条) ─────────────────────────────
function markConvReadFixture({ winId, rowId }) {
  const code = slice('function markConvRead(conv) {', '\n}\n');
  const reads = [];
  const conv = {
    conversationId: 'c1',
    unreadCount: 4,
    lastMessage: rowId == null ? undefined : { id: rowId },
  };
  const ctx = {
    convItemKey: (kind, id) => `${kind}:${id}`,
    isManualUnread: () => false,
    clearManualUnread: () => {},
    chatMsgs: winId == null ? [] : [{ id: winId }],
    clearServerManualUnread: () => {},
    updateBadge: () => {},
    renderList: () => {},
  };
  ctx.reportConversationRead = (convId, id) => { reads.push([convId, id]); return true; };
  vm.runInNewContext(code, ctx);
  ctx.markConvRead(conv);
  return { reads, conv };
}

test('markConvRead: 缓存窗落后于服务端行 ⇒ 上报行末条（旧水位根因回归）', () => {
  const { reads, conv } = markConvReadFixture({ winId: 100, rowId: 120 });
  assert.deepEqual(reads, [['c1', 120]], '游标必须到达服务端真水位，不得停在被落后的窗');
  assert.equal(conv.unreadCount, 0);
});

test('markConvRead: 窗口领先（乐观行）⇒ 上报窗末条；行缺席回落窗口', () => {
  const a = markConvReadFixture({ winId: 130, rowId: 120 });
  assert.deepEqual(a.reads, [['c1', 130]]);
  const b = markConvReadFixture({ winId: 130, rowId: null });
  assert.deepEqual(b.reads, [['c1', 130]]);
});

// ── ③ 单写口 + 开窗自愈（源码结构判据 + 自愈语义切片求值）─────────────────────
test('已读上报单写口：好友/群/设备域调用点全部收口 reportConversationRead', () => {
  // 唯一允许的直呼 = 发送腿（sendReadReport）体内一次（JSDoc 字面用全角括号，不入计数）。
  const callSites = [...src.matchAll(/api\.markConversationRead\(/g)].map((m) => m.index);
  assert.equal(callSites.length, 1, `api.markConversationRead 只能在发送腿内直呼一次，现 ${callSites.length} 处`);
  const sendStart = src.indexOf('function sendReadReport(');
  const sendEnd = src.indexOf('\n}\n', sendStart);
  assert.ok(callSites[0] > sendStart && callSites[0] < sendEnd, '直呼必须位于发送腿（sendReadReport）体内');
  // 旧 fire-and-forget 形态必须绝迹（修前 4 处）。
  assert.doesNotMatch(src, /markConversationRead\([^)]*\)\s*\.\s*catch\(/, '禁 fire-and-forget 已读上报');
});

test('REST 合并腿补「窗开着 ⇒ 到即已读」：refreshConversations 收口开窗自愈', () => {
  const refresh = slice('async function refreshConversations(', '// ── 会话列表：本地层首帧 + 内容签名闸');
  assert.match(refresh, /const openRow = conversations\.find\(\(c\) => c && String\(c\.conversationId\) === String\(openConvId\)\);/);
  assert.match(refresh, /markConvRead\(openRow\)/, '开着的会话行带回 unread>0 ⇒ 走 markConvRead 单点');
  assert.match(refresh, /openRow\.kind !== 'device'/, '设备行不进自愈腿（id 空间不同，服务端 S1 红线）');
  assert.match(refresh, /!isManualUnread\(/, '手动未读位 = 显式意图，自愈不顶掉');
  assert.match(refresh, /flushPendingReadReports\(\);/, '每拍收尾重发停泊的已读上报');
  // 自愈语义（切片求值）：开着 + 非 device + 无手动位 + unread>0 ⇒ 重报；关着/设备 ⇒ 不动。
  const healStart = src.indexOf('if (openConvId) {', src.indexOf('async function refreshConversations('));
  const healEnd = src.indexOf('markConvRead(openRow);\n      }', healStart);
  assert.ok(healStart >= 0 && healEnd > healStart, '自愈块应存在于 refreshConversations 内');
  const heal = src.slice(healStart, healEnd + 'markConvRead(openRow);\n      }'.length);
  const fired = [];
  const ctx = {
    openConvId: 'c-open',
    conversations: [
      { conversationId: 'c-open', kind: 'group', unreadCount: 3 },
      { conversationId: 'c-closed', kind: 'dm', unreadCount: 5 },
      { conversationId: 'c-dev', kind: 'device', unreadCount: 2 },
    ],
    convItemKey: (k, id) => `${k}:${id}`,
    isManualUnread: (key) => key === 'conv:c-manual',
    markConvRead: (c) => fired.push(c.conversationId),
  };
  ctx.conversations.push({ conversationId: 'c-manual', kind: 'dm', unreadCount: 4 });
  vm.runInNewContext(heal, ctx);
  assert.deepEqual(fired, ['c-open'], '只有开着的非设备会话自愈（关着/设备/手动位不得被 REST 合并误清）');
});
