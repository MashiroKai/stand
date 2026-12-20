// time-day-refresh.test.mjs — UI 时间标签跨午夜自动重算批（2026-12-20）红测。
//
// 载体：node 直跑。timeDayRefresh.js **零 import** ⇒ data:URL 真跑（纯函数 + 桩
// window/document/CustomEvent + Date.now 打桩推过午夜，驱动三条触发腿）；时间标签
// 桶语义用 chat-meta-footer 同款「剥 import + 桩」法真跑 timeFormat.js。
// 静态组锚定接线（main.js 武装 + 四面监听 + 调度模块保持零 import 可测纪律）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const ROOT = new URL('../../', import.meta.url);
const MOD_URL = new URL('src/main/resources/web/js/timeDayRefresh.js', ROOT);
const TF_URL = new URL('src/main/resources/web/js/timeFormat.js', ROOT);
const MAIN_URL = new URL('src/main/resources/web/js/main.js', ROOT);

/** data:URL 载入（每次调用追加 uniq 注释 ⇒ 绕开 ESM 同 URL 缓存，模块级闩归零）。 */
let freshCounter = 0;
async function loadFresh(url, { stripImports = false, preamble = '' } = {}) {
  let source = await readFile(url, 'utf8');
  if (stripImports) source = source.replace(/^import [^;]+ from '\.\/[^']+';.*$/gm, '');
  source = preamble + '\n' + source + `\n//fresh-${freshCounter++}`;
  return import('data:text/javascript,' + encodeURIComponent(source));
}

/** 本地 Y/M/D/h/m/s/ms 构造（时区安全：全程本地日历口径）。 */
const L = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(y, mo, d, h, mi, s, ms).getTime();

// ── ① nextLocalMidnightMs ────────────────────────────────────────────────────

test('nextLocalMidnightMs：下午 ⇒ 次日本地 00:00:00.000', async () => {
  const { nextLocalMidnightMs } = await loadFresh(MOD_URL);
  const now = L(2026, 11, 20, 15, 30, 45, 123);
  const next = nextLocalMidnightMs(now);
  const d = new Date(next);
  assert.equal(next, L(2026, 11, 21));
  assert.equal(d.getHours(), 0);
  assert.equal(d.getMinutes(), 0);
  assert.equal(d.getSeconds(), 0);
  assert.equal(d.getMilliseconds(), 0);
  assert.ok(next > now);
});

test('nextLocalMidnightMs：整点午夜命中 ⇒ 严格顺延到明天（禁 0 延迟连发）', async () => {
  const { nextLocalMidnightMs } = await loadFresh(MOD_URL);
  const midnight = L(2026, 11, 21);
  const next = nextLocalMidnightMs(midnight);
  assert.ok(next > midnight, 'must be strictly after now');
  assert.equal(next, L(2026, 11, 22));
});

test('nextLocalMidnightMs：23:59:59.999 ⇒ +1ms 即边界', async () => {
  const { nextLocalMidnightMs } = await loadFresh(MOD_URL);
  const almost = L(2026, 11, 20, 23, 59, 59, 999);
  assert.equal(nextLocalMidnightMs(almost), almost + 1);
});

test('nextLocalMidnightMs：月/年滚动（12-31 ⇒ 01-01）', async () => {
  const { nextLocalMidnightMs } = await loadFresh(MOD_URL);
  assert.equal(nextLocalMidnightMs(L(2026, 11, 31, 10, 0, 0, 0)), L(2027, 0, 1));
  assert.equal(nextLocalMidnightMs(L(2027, 0, 1, 0, 0, 0, 1)), L(2027, 0, 2));
});

// ── ② localDayKey ────────────────────────────────────────────────────────────

test('localDayKey：同日不同时刻同键；跨午夜/跨年换键（本地口径，不过 UTC）', async () => {
  const { localDayKey } = await loadFresh(MOD_URL);
  assert.equal(localDayKey(L(2026, 11, 20, 9, 0)), localDayKey(L(2026, 11, 20, 23, 59)));
  assert.notEqual(localDayKey(L(2026, 11, 20, 23, 59)), localDayKey(L(2026, 11, 21, 0, 0)));
  assert.notEqual(localDayKey(L(2026, 11, 31, 12)), localDayKey(L(2027, 0, 1, 12)));
  assert.equal(localDayKey(L(2026, 11, 20)), '2026-11-20');
});

// ── ③ 调度腿（桩 window/document/CustomEvent + Date.now 打桩）───────────────

function stubEnv(nowMs) {
  const winHandlers = {};
  const docHandlers = {};
  const timers = [];
  const dispatched = [];
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; }
  };
  globalThis.window = {
    addEventListener: (type, fn) => { (winHandlers[type] = winHandlers[type] || []).push(fn); },
    dispatchEvent: (e) => { dispatched.push(e); return true; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  };
  globalThis.document = {
    hidden: false,
    addEventListener: (type, fn) => { (docHandlers[type] = docHandlers[type] || []).push(fn); },
  };
  const realNow = Date.now;
  Date.now = () => nowMs;
  return {
    winHandlers, docHandlers, timers, dispatched,
    setNow: (v) => { nowMs = v; Date.now = () => nowMs; },
    restore() {
      Date.now = realNow;
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.CustomEvent;
    },
  };
}

test('调度：武装 = 恰一枚一次性 timer，延迟 = 距下一个本地午夜；重复武装幂等', async () => {
  const { startTimeDayRefresh, nextLocalMidnightMs } = await loadFresh(MOD_URL);
  const T0 = L(2026, 11, 20, 15, 0, 0, 0);
  const env = stubEnv(T0);
  try {
    startTimeDayRefresh();
    startTimeDayRefresh(); // 闩：第二次武装不得再挂 timer / 监听
    assert.equal(env.timers.length, 1);
    assert.equal(env.timers[0].ms, nextLocalMidnightMs(T0) - T0);
    assert.ok(Object.keys(env.winHandlers).includes('fm-wake'));
    assert.ok(Object.keys(env.docHandlers).includes('visibilitychange'));
    assert.equal(env.dispatched.length, 0);
  } finally { env.restore(); }
});

test('调度：timer 早触发（日键未变）⇒ 零派发 + 重臂仍指午夜；过午夜 ⇒ 派发一次 + 次日重臂', async () => {
  const { startTimeDayRefresh, nextLocalMidnightMs } = await loadFresh(MOD_URL);
  const T0 = L(2026, 11, 20, 23, 59, 58, 0);
  const MIDNIGHT = L(2026, 11, 21);
  const env = stubEnv(T0);
  try {
    startTimeDayRefresh();
    env.timers[0].fn(); // 早触发：时钟仍在 23:59:58
    assert.equal(env.dispatched.length, 0, 'early fire must not dispatch');
    assert.equal(env.timers.length, 2, 're-armed exactly once');
    assert.equal(env.timers[1].ms, nextLocalMidnightMs(T0) - T0, 're-arm still aims at the next midnight');
    env.setNow(MIDNIGHT + 5);
    env.timers[1].fn(); // 越过午夜
    assert.equal(env.dispatched.length, 1);
    assert.equal(env.dispatched[0].type, 'nf:local-day-changed');
    assert.equal(env.dispatched[0].detail.reason, 'midnight');
    assert.equal(env.timers.length, 3);
    assert.equal(env.timers[2].ms, nextLocalMidnightMs(MIDNIGHT + 5) - (MIDNIGHT + 5));
  } finally { env.restore(); }
});

test('调度：visibilitychange 回前台 + fm-wake 回网按日键闸补刷；同日/双源重复触发幂等', async () => {
  const { startTimeDayRefresh } = await loadFresh(MOD_URL);
  const T0 = L(2026, 11, 20, 22, 0, 0, 0);
  const NEXT = L(2026, 11, 21, 8, 0, 0, 0);
  const env = stubEnv(T0);
  try {
    startTimeDayRefresh();
    // 同日（未跨日）触发：日键闸吸收，零派发
    env.docHandlers.visibilitychange[0]();
    env.winHandlers['fm-wake'][0]();
    assert.equal(env.dispatched.length, 0);
    // 隐藏态（睡眠中）+ 日期已翻：可见性闸挡住，不派发
    env.setNow(NEXT);
    globalThis.document.hidden = true;
    env.docHandlers.visibilitychange[0]();
    assert.equal(env.dispatched.length, 0);
    // 回到可见（睡眠/休眠把 timer 推迟也覆盖）：visible 腿派发一次
    globalThis.document.hidden = false;
    env.docHandlers.visibilitychange[0]();
    assert.equal(env.dispatched.length, 1);
    assert.equal(env.dispatched[0].detail.reason, 'visible');
    // 同日 fm-wake 双源同拍：已刷新 ⇒ 幂等吸收
    env.winHandlers['fm-wake'][0]();
    assert.equal(env.dispatched.length, 1);
    // 次日 wake 腿同样会派发
    env.setNow(NEXT + 86400000);
    env.winHandlers['fm-wake'][0]();
    assert.equal(env.dispatched.length, 2);
    assert.equal(env.dispatched[1].detail.reason, 'wake');
  } finally { env.restore(); }
});

test('调度：无高频轮询 —— 触发腿之外的唯一 timer 永远指向下一个本地午夜', async () => {
  const { startTimeDayRefresh, nextLocalMidnightMs } = await loadFresh(MOD_URL);
  let now = L(2026, 11, 20, 10, 0, 0, 0);
  const env = stubEnv(now);
  try {
    startTimeDayRefresh();
    for (let i = 0; i < 6; i++) { // 连续六个午夜：每拍只重臂一枚 ~24h timer，不派生第二枚
      now += 86400000;
      env.setNow(now);
      env.timers[env.timers.length - 1].fn();
      assert.equal(env.dispatched.length, i + 1);
      const last = env.timers[env.timers.length - 1];
      assert.ok(Math.abs(last.ms - (nextLocalMidnightMs(now) - now)) <= 1, `timer ${i} aims at next midnight`);
    }
  } finally { env.restore(); }
});

// ── ④ 时间标签桶语义（同 epoch、now 推过午夜 ⇒ 桶必须换）────────────────────

async function loadTimeFormat() {
  const preamble = [
    "const localStorage = { getItem: () => null, setItem: () => {} };",
    "const window = { addEventListener: () => {} };",
    "const key = (s) => 'nf:' + s;",
    "const t = (k) => k;", // 桶键直出 ⇒ 断言可判读
    "const getLocale = () => 'zh-CN';",
    "const LOCAL_DAY_CHANGED = 'nf:local-day-changed';",
  ].join('\n');
  return loadFresh(TF_URL, { stripImports: true, preamble });
}

test('footer/日期行桶：同一 epoch，now 从 23:59 推到 00:01 ⇒ 今天档翻成昨天档', async () => {
  const { formatFooterDay, formatFooterTime } = await loadTimeFormat();
  const msg = L(2026, 11, 20, 23, 58, 0, 0);
  const before = new Date(L(2026, 11, 20, 23, 59, 0, 0));
  const after = new Date(L(2026, 11, 21, 0, 1, 0, 0));
  // 日期行：今天 = 无日期行（''）；跨午夜后 = 昨天档（syncDayLines 会新落一行）
  assert.equal(formatFooterDay(msg, before), '');
  assert.equal(formatFooterDay(msg, after), 'time.yesterday');
  // footer：今天 = 纯时钟档；跨午夜后 = 分层昨天档
  assert.equal(formatFooterTime(msg, before), '23:58');
  assert.equal(formatFooterTime(msg, after), 'time.footerYesterday');
});

test('footer/日期行桶：跨周（星期X → 日期档）翻转仍成立', async () => {
  const { formatFooterDay } = await loadTimeFormat();
  // 2026-12-14（周一）；now=12-16（周三，同一本地周）⇒ 星期档；now=12-21（下周一）⇒ 日期档
  const msg = L(2026, 11, 14, 10, 0, 0, 0);
  assert.equal(formatFooterDay(msg, new Date(L(2026, 11, 16, 12))), 'time.dayWeekday');
  const nextWeek = formatFooterDay(msg, new Date(L(2026, 11, 21, 12)));
  assert.ok(nextWeek.length > 0 && nextWeek !== 'time.dayWeekday' && nextWeek !== 'time.yesterday',
    `same-week message must leave the weekday bucket next week, got ${nextWeek}`);
});

// ── ⑤ 静态接线组 ─────────────────────────────────────────────────────────────

test('静态：main.js 武装调度；四面监听 LOCAL_DAY_CHANGED；调度模块保持零 import', async () => {
  const main = await readFile(MAIN_URL, 'utf8');
  assert.match(main, /import \{ startTimeDayRefresh \} from '\.\/timeDayRefresh\.js';/);
  assert.match(main, /startTimeDayRefresh\(\);/);
  for (const face of ['timeFormat.js', 'sidebar.js', 'messages.js', 'askDialog.js']) {
    const src = await readFile(new URL('src/main/resources/web/js/' + face, ROOT), 'utf8');
    assert.match(src, /addEventListener\(LOCAL_DAY_CHANGED/, `${face} must consume the day-change event`);
  }
  const sched = await readFile(MOD_URL, 'utf8');
  assert.doesNotMatch(sched, /^import /m, 'scheduler must stay zero-import (node-testable)');
  assert.match(sched, /export const LOCAL_DAY_CHANGED/);
});
